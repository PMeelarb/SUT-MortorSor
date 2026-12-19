// ==========================================
// 🎤 พูดแทนพิมพ์ในช่องแชต: คลื่นเสียง + ข้อความขึ้นสด → แก้ไขได้ → ส่ง
// ==========================================
// The browser's recogniser gives a live preview where it exists; the Backend's transcript then replaces it.
// Nothing is sent to the AI until the student presses send, and cancelling brings back the text from before speaking.
(() => {
    // Safety stop for a forgotten microphone; at this bitrate it stays far below the upload limit.
    const MAX_RECORDING_MS = 5 * 60 * 1000;
    const AUDIO_BITS_PER_SECOND = 32000;
    const MAX_TEXT = 2000;
    const IDLE_HINT = 'ถามเรื่องการเรียน…';
    const get = id => document.getElementById(id);
    const input = get('ai-msg-input');
    const join = (...parts) => parts.map(part => part.trim()).filter(Boolean).join(' ').slice(0, MAX_TEXT);
    let state = 'idle'; // idle | starting | recording | transcribing | review | failed
    let session = 0; // A cancelled session's late results are ignored.
    let typed = ''; // What was in the box before speaking.
    let spoken = ''; // Live preview from the browser.
    let recorder = null;
    let stream = null;
    let preview = null;
    let wave = null;
    let limit = null;
    let request = null;

    const isBusy = () => ['starting', 'recording', 'transcribing'].includes(state);

    function show(next, message = '') {
        state = next;
        get('ai-composer').dataset.voice = next;
        get('voice-status').textContent = message;
        get('voice-wave').hidden = !isBusy();
        get('voice-cancel').hidden = next === 'idle';
        get('voice-finish').hidden = next !== 'recording';
        get('btn-mic-ai').hidden = isBusy();
        get('btn-ai-send').hidden = isBusy();
        input.readOnly = isBusy();
        input.placeholder = { starting: 'กำลังเปิดไมโครโฟน…', recording: 'กำลังฟัง พูดได้เลย…', transcribing: 'กำลังแปลงเสียงเป็นข้อความ…' }[next] || IDLE_HINT;
    }

    function fitInput() {
        if (window.CSS?.supports?.('field-sizing', 'content')) return;
        input.style.height = 'auto';
        input.style.height = `${input.scrollHeight}px`;
    }

    function write(text) {
        input.value = text;
        fitInput();
        input.scrollTop = input.scrollHeight;
    }

    function releaseMicrophone() {
        clearTimeout(limit);
        preview?.abort();
        preview = null;
        stream?.getTracks().forEach(track => track.stop());
        stream = null;
        recorder = null;
    }

    function stopWave() {
        wave?.stop();
        wave = null;
    }

    // แท่งคลื่นไหลจากขวาไปซ้าย ความสูงมาจากความดังจริงของไมค์
    function startWave(source) {
        const canvas = get('voice-wave');
        const pen = canvas.getContext('2d');
        const STEP = 5;
        const BAR = 3;
        const SAMPLE_MS = 55;
        const audio = new AudioContext();
        const analyser = audio.createAnalyser();
        analyser.fftSize = 1024;
        audio.createMediaStreamSource(source).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const levels = [];
        let peak = 0;
        let sampledAt = performance.now();
        let frame = requestAnimationFrame(function draw(now) {
            frame = requestAnimationFrame(draw);
            const listening = state === 'recording';
            if (listening) {
                analyser.getFloatTimeDomainData(samples);
                const loudness = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
                peak = Math.max(peak, Math.min(1, Math.sqrt(loudness * 6)));
            }
            const { clientWidth: width, clientHeight: height } = canvas;
            const ratio = window.devicePixelRatio || 1;
            if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
                canvas.width = Math.round(width * ratio);
                canvas.height = Math.round(height * ratio);
            }
            const count = Math.ceil(width / STEP) + 1;
            if (now - sampledAt >= SAMPLE_MS) {
                levels.push(peak);
                if (levels.length > count) levels.splice(0, levels.length - count);
                peak = 0;
                sampledAt = now;
            }
            const slide = still ? 0 : Math.min(1, (now - sampledAt) / SAMPLE_MS) * STEP;
            pen.setTransform(ratio, 0, 0, ratio, 0, 0);
            pen.clearRect(0, 0, width, height);
            pen.fillStyle = getComputedStyle(canvas).color;
            for (let index = 0; index < count; index++) {
                const ripple = still ? 0 : (Math.sin(now / 260 - index * 0.35) + 1) / 2;
                const level = listening ? Math.max(levels[levels.length - 1 - index] || 0, ripple * 0.1) : 0.12 + ripple * 0.4;
                const size = Math.max(BAR, level * height);
                pen.beginPath();
                pen.roundRect(width - BAR - index * STEP - (listening ? slide : 0), (height - size) / 2, BAR, size, BAR / 2);
                pen.fill();
            }
        });
        return { stop() { cancelAnimationFrame(frame); audio.close(); } };
    }

    // Phones cannot share the microphone between the recorder and the recogniser, so they only get the final text.
    function startPreview(current) {
        const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!Recognition || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) return null;
        const live = new Recognition();
        let settled = '';
        let heard = '';
        let stopped = false;
        live.lang = 'th-TH';
        live.continuous = true;
        live.interimResults = true;
        live.onresult = event => {
            if (current !== session || !['recording', 'transcribing'].includes(state)) return;
            heard = Array.from(event.results, result => result[0].transcript).join('');
            spoken = join(settled, heard);
            write(join(typed, spoken));
        };
        // The recording goes on without a preview when the recogniser is blocked or offline.
        live.onerror = event => { if (event.error !== 'no-speech') stopped = true; };
        // Browsers end recognition after a pause; keep what was heard and listen again.
        live.onend = () => {
            settled = join(settled, heard);
            heard = '';
            if (!stopped && current === session && state === 'recording') live.start();
        };
        live.start();
        return { abort() { stopped = true; live.abort(); } };
    }

    async function start() {
        if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
            window.showAppNotice('เบราว์เซอร์นี้อัดเสียงไม่ได้ กรุณาใช้ Chrome, Edge หรือ Safari รุ่นใหม่ และเปิดเว็บผ่าน HTTPS');
            return;
        }
        const current = ++session;
        typed = input.value;
        spoken = '';
        show('starting');
        input.focus();
        try {
            const opened = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
            });
            if (current !== session) return opened.getTracks().forEach(track => track.stop());
            stream = opened;
            const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(item => MediaRecorder.isTypeSupported(item));
            const active = new MediaRecorder(stream, { audioBitsPerSecond: AUDIO_BITS_PER_SECOND, ...(type ? { mimeType: type } : {}) });
            const chunks = [];
            recorder = active;
            active.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
            active.addEventListener('stop', () => {
                if (current !== session) return;
                releaseMicrophone();
                transcribe(new Blob(chunks, { type: active.mimeType || type }), current);
            });
            active.start();
            show('recording');
            limit = setTimeout(finish, MAX_RECORDING_MS);
            wave = startWave(stream);
            preview = startPreview(current);
        } catch (error) {
            if (current !== session) return;
            session++;
            releaseMicrophone();
            stopWave();
            write(typed);
            show('failed', error?.name === 'NotAllowedError'
                ? 'ยังไม่ได้อนุญาตให้ใช้ไมโครโฟน กดไอคอนข้างช่อง URL แล้วเลือกอนุญาต (Allow)'
                : error?.name === 'NotFoundError' ? 'ไม่พบไมโครโฟนในเครื่องนี้' : 'เปิดไมโครโฟนไม่สำเร็จ กรุณาลองใหม่');
        }
    }

    function finish() {
        if (state !== 'recording') return;
        clearTimeout(limit);
        show('transcribing', 'กำลังแปลงเสียงเป็นข้อความ…');
        // The browser may already have stopped it, e.g. when the microphone was unplugged.
        if (recorder?.state !== 'inactive') recorder.stop();
    }

    async function transcribe(audio, current) {
        show('transcribing', 'กำลังแปลงเสียงเป็นข้อความ…');
        request = new AbortController();
        let problem = '';
        let text = '';
        try {
            ({ text } = await window.requestAITranscription(audio, request.signal));
            if (!text) problem = 'ไม่ได้ยินเสียงพูด ลองพูดใกล้ไมโครโฟนอีกครั้ง';
        } catch (error) {
            problem = error.message || 'แปลงเสียงเป็นข้อความไม่สำเร็จ กรุณาลองใหม่';
        }
        if (current !== session) return;
        request = null;
        stopWave();
        write(join(typed, text || spoken));
        if (text) show('review');
        else if (spoken) show('review', `${problem} — ข้อความในช่องเป็นฉบับร่างจากเบราว์เซอร์ กรุณาตรวจก่อนส่ง`);
        else show('failed', problem);
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
    }

    function cancel() {
        if (state === 'idle') return;
        const keepText = state === 'failed'; // Nothing was added, so anything typed since then stays.
        session++;
        const active = recorder;
        releaseMicrophone();
        if (active && active.state !== 'inactive') active.stop();
        request?.abort();
        request = null;
        stopWave();
        if (!keepText) write(typed);
        show('idle');
        input.focus();
    }

    // ปุ่มไมค์: กดครั้งแรกเริ่มพูด กดอีกครั้งจบการพูด (พูดต่อจากข้อความเดิมได้)
    window.toggleVoiceRecognition = function() {
        if (isBusy()) finish();
        else start();
    };
    window.cancelVoiceInput = cancel;
    // ai-chat.js เรียกหลังนำข้อความออกจากช่องพิมพ์ไปส่งแล้ว
    window.onAIMessageSent = () => {
        fitInput();
        if (!isBusy()) show('idle');
    };

    input.addEventListener('input', fitInput);
    input.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
        event.preventDefault();
        if (isBusy()) finish();
        else window.sendAIMessage();
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || event.isComposing || !(isBusy() || (state !== 'idle' && event.target === input))) return;
        event.preventDefault();
        cancel();
    });
})();
