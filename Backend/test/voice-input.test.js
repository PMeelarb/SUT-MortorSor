const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { MAX_AUDIO_BYTES, AUDIO_TYPES, createTranscriber, createTranscribeHandler } = require('../src/services/speechToText');

test('speech keeps English, rereads a misheard language as Thai, and drops silence', async () => {
    const calls = [];
    let results;
    const transcribe = createTranscriber(async request => { calls.push(request); return results.shift(); });
    results = [{ language: 'English', text: ' What is GPAX? ' }];
    assert.equal(await transcribe(Buffer.from('a'), 'audio/webm'), 'What is GPAX?');
    assert.equal(calls[0].filename, 'voice.webm');
    assert.equal(calls[0].language, undefined);
    results = [{ language: 'Lao', text: 'ລາວ' }, { language: 'Thai', text: 'ปี 3 เทอม 2' }];
    assert.equal(await transcribe(Buffer.from('a'), 'audio/mp4'), 'ปี 3 เทอม 2');
    assert.deepEqual(calls.slice(1).map(call => call.language), [undefined, 'th']);
    results = [{ language: 'Thai', segments: [{ text: 'ขอบคุณครับ', no_speech_prob: 0.9, avg_logprob: -1.2 }] }];
    assert.equal(await transcribe(Buffer.from('a'), 'audio/ogg'), '');
});

test('voice API needs sign-in and valid audio before the model is called', async t => {
    let calls = 0;
    let failure;
    const readProfile = async value => ({ ...(/ok|new/.test(value) ? { userId: value } : {}), status: { 'Bearer ok': 'verified', 'Bearer new': 'profile_not_found', 'Bearer down': 'database_unavailable' }[value] || 'sign_in_required' });
    const app = express();
    app.post('/voice', express.raw({ type: Object.keys(AUDIO_TYPES), limit: MAX_AUDIO_BYTES }), createTranscribeHandler(readProfile, async () => {
        calls++;
        if (failure) throw failure;
        return 'ข้อความ';
    }));
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const post = (token, body, type = 'audio/webm;codecs=opus') => fetch(`http://127.0.0.1:${server.address().port}/voice`, {
        method: 'POST', body, headers: { 'Content-Type': type, Authorization: `Bearer ${token}` }
    });
    assert.equal((await post('none', 'x')).status, 401);
    assert.equal((await post('down', 'x')).status, 503);
    assert.equal((await post('ok', 'x', 'text/plain')).status, 415);
    assert.equal((await post('ok', '')).status, 400);
    assert.equal(calls, 0);
    for (const token of ['ok', 'new']) assert.deepEqual(await (await post(token, 'x')).json(), { status: 'success', text: 'ข้อความ' });
    failure = Object.assign(new Error('secret detail'), { status: 429 });
    assert.equal((await post('ok', 'x')).status, 429);
    failure = new Error('secret detail');
    const broken = await post('ok', 'x');
    assert.equal(broken.status, 502);
    assert.doesNotMatch(await broken.text(), /secret detail/);
});

function voicePage({ recogniser = true } = {}) {
    const nodes = new Map();
    const node = () => ({
        style: {}, dataset: {}, on: {}, value: '', textContent: '', focus() {}, setSelectionRange() {}, getContext: () => null,
        addEventListener(type, callback) { this.on[type] = callback; }
    });
    const listeners = {};
    const sent = [];
    const tracks = [];
    const live = [];
    class Recorder {
        static isTypeSupported(type) { return type.startsWith('audio/webm'); }
        constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; this.on = {}; }
        addEventListener(type, callback) { this.on[type] = callback; }
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; this.on.dataavailable({ data: { size: 1 } }); this.on.stop(); }
    }
    class Recogniser {
        constructor() { this.starts = 0; live.push(this); }
        start() { this.starts++; }
        abort() { this.aborted = true; this.onend(); }
        hear(text) { this.onresult({ results: [[{ transcript: text }]] }); }
    }
    class Audio {
        createAnalyser() { return {}; }
        createMediaStreamSource() { return { connect() {} }; }
        close() { page.audioClosed = true; }
    }
    const page = {
        document: { getElementById: id => nodes.get(id) || nodes.set(id, node()).get(id), addEventListener: (type, fn) => { listeners[type] = fn; } },
        navigator: { userAgent: 'Chrome', mediaDevices: { getUserMedia: async () => { const track = { stopped: false, stop() { this.stopped = true; } }; tracks.push(track); return { getTracks: () => [track] }; } } },
        MediaRecorder: Recorder, AudioContext: Audio, Blob: class {}, AbortController, setTimeout: () => 1, clearTimeout() {}, performance,
        matchMedia: () => ({ matches: false }), requestAnimationFrame: () => 1, cancelAnimationFrame() {},
        showAppNotice() {}, requestAITranscription: async () => ({ text: 'ปี 3 เทอม 2' }),
        ...(recogniser ? { webkitSpeechRecognition: Recogniser } : {})
    };
    page.window = page;
    page.sendAIMessage = () => { sent.push(page.box.value); page.box.value = ''; page.onAIMessageSent(); };
    const get = page.document.getElementById;
    page.box = get('ai-msg-input');
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../Frontend/js/voice.js'), 'utf8'), page);
    const enter = extra => page.box.on.keydown({ key: 'Enter', preventDefault() {}, ...extra });
    const escape = () => listeners.keydown({ key: 'Escape', target: page.box, preventDefault() {} });
    return { page, get, box: page.box, state: () => get('ai-composer').dataset.voice, tracks, sent, live, enter, escape };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('speech appears live in the chat box, is corrected after speaking, and only the edited text is sent', async () => {
    const { page, get, box, state, tracks, sent, live, enter } = voicePage();
    box.value = 'ช่วยดู';
    page.toggleVoiceRecognition();
    await settle();
    assert.equal(state(), 'recording');
    assert.equal(box.readOnly, true);
    assert.equal(get('voice-wave').hidden, false);
    live[0].hear('ปีสาม');
    assert.equal(box.value, 'ช่วยดู ปีสาม');
    live[0].onend(); // The browser pauses recognition; words heard so far stay.
    assert.equal(live[0].starts, 2);
    live[0].hear('เทอมสอง');
    assert.equal(box.value, 'ช่วยดู ปีสาม เทอมสอง');
    enter(); // Finishes speaking; it must not send.
    await settle();
    assert.equal(state(), 'review');
    assert.equal(box.value, 'ช่วยดู ปี 3 เทอม 2');
    live[0].hear('มาช้า');
    assert.equal(box.value, 'ช่วยดู ปี 3 เทอม 2');
    assert.equal(box.readOnly, false);
    assert.equal(get('voice-wave').hidden, true);
    assert.equal(tracks[0].stopped && live[0].aborted && page.audioClosed, true);
    assert.equal(sent.length, 0);
    box.value = 'ช่วยดู ปี 2 เทอม 1';
    enter({ shiftKey: true });
    enter({ isComposing: true });
    assert.equal(sent.length, 0);
    enter();
    assert.deepEqual(sent, ['ช่วยดู ปี 2 เทอม 1']);
    assert.equal(state(), 'idle');
});

test('cancel works while opening, recording, transcribing and editing without sending or losing typed text', async () => {
    for (const stage of ['starting', 'recording', 'transcribing', 'review']) {
        const { page, box, state, tracks, sent, live, escape } = voicePage();
        let finish;
        let signal;
        let uploads = 0;
        page.requestAITranscription = (audio, value) => { uploads++; signal = value; return new Promise(resolve => { finish = resolve; }); };
        box.value = 'พิมพ์ค้างไว้';
        page.toggleVoiceRecognition();
        if (stage !== 'starting') { await settle(); live[0].hear('คำพูด'); }
        if (['transcribing', 'review'].includes(stage)) page.toggleVoiceRecognition();
        if (stage === 'review') { finish({ text: 'x' }); await settle(); }
        assert.equal(state(), stage);
        escape();
        finish?.({ text: 'มาช้า' });
        await settle();
        assert.equal(state(), 'idle', stage);
        assert.equal(box.value, 'พิมพ์ค้างไว้');
        assert.equal(box.readOnly, false);
        assert.equal(tracks[0].stopped, true);
        assert.equal(sent.length, 0);
        assert.equal(uploads, ['transcribing', 'review'].includes(stage) ? 1 : 0);
        if (stage === 'transcribing') assert.equal(signal.aborted, true);
    }
});

test('a refused microphone, silence and a failed transcript explain the problem without losing words', async () => {
    const { page, get, box, state, live } = voicePage();
    const open = page.navigator.mediaDevices.getUserMedia;
    box.value = 'เดิม';
    page.navigator.mediaDevices.getUserMedia = async () => { throw Object.assign(new Error(), { name: 'NotAllowedError' }); };
    page.toggleVoiceRecognition();
    await settle();
    assert.equal(state(), 'failed');
    assert.match(get('voice-status').textContent, /อนุญาต/);
    box.value = 'พิมพ์เพิ่ม';
    page.cancelVoiceInput();
    assert.equal(box.value, 'พิมพ์เพิ่ม');
    page.navigator.mediaDevices.getUserMedia = open;
    page.requestAITranscription = async () => ({ text: '' });
    page.toggleVoiceRecognition();
    await settle();
    page.toggleVoiceRecognition();
    await settle();
    assert.equal(state(), 'failed');
    assert.equal(box.value, 'พิมพ์เพิ่ม');
    assert.match(get('voice-status').textContent, /ไม่ได้ยินเสียงพูด/);
    page.requestAITranscription = async () => { throw new Error('ระบบเสียงล่ม'); };
    page.toggleVoiceRecognition();
    await settle();
    live.at(-1).hear('ร่างคำพูด');
    page.toggleVoiceRecognition();
    await settle();
    assert.equal(state(), 'review');
    assert.equal(box.value, 'พิมพ์เพิ่ม ร่างคำพูด');
    assert.match(get('voice-status').textContent, /ระบบเสียงล่ม.*ฉบับร่าง/);
});

test('speaking works without the browser recogniser', async () => {
    const { page, box, state } = voicePage({ recogniser: false });
    page.toggleVoiceRecognition();
    await settle();
    page.toggleVoiceRecognition();
    await settle();
    assert.equal(state(), 'review');
    assert.equal(box.value, 'ปี 3 เทอม 2');
});
