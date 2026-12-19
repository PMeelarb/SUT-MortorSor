const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { createAIChatController } = require('../src/controllers/aiChatController');
const { createChatHistoryStore, createChatHistoryHandlers, cleanTitle, cleanContext, replyDetails } = require('../src/services/chatHistory');

const USER_A = '40400000-0000-4000-a000-000000000001';
const USER_B = '40400000-0000-4000-a000-000000000002';
const tokens = new Map([['Bearer chat-a', USER_A], ['Bearer chat-b', USER_B]]);

// In-memory stand-in for Supabase PostgREST with the migration's owner rules.
function fakeSupabase() {
    const threads = [];
    const messages = [];
    let nextThread = 1;
    let calls = 0;
    let down = false;
    let slow = false;
    const reply = (status, body) => Response.json(body, { status });
    const fetcher = async (url, options) => {
        calls++;
        if (down) throw new Error('network');
        if (slow) await new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
        assert.equal(url.origin, 'https://fixture.supabase.co');
        assert.equal(options.headers.apikey, 'sb_publishable_fixture');
        const owner = tokens.get(options.headers.Authorization);
        if (!owner) return reply(401, { code: 'PGRST301' });
        const params = url.searchParams;
        const id = params.get('id')?.replace(/^eq\./, '');
        const body = options.body ? JSON.parse(options.body) : undefined;
        const mine = threads.filter(thread => thread.user_id === owner);
        if (url.pathname === '/rest/v1/ai_chat_threads') {
            if (options.method === 'GET') {
                if (id) return reply(200, mine.filter(thread => thread.id === id));
                return reply(200, [...mine].sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
            }
            if (options.method === 'POST') {
                const thread = { id: `50500000-0000-4000-a000-${String(nextThread++).padStart(12, '0')}`, user_id: owner,
                    title: body.title, context: body.context, updated_at: new Date(Date.now() + nextThread).toISOString() };
                threads.push(thread);
                return reply(201, [{ id: thread.id, title: thread.title }]);
            }
            if (options.method === 'PATCH') {
                for (const thread of mine.filter(item => item.id === id)) Object.assign(thread, body);
                return new Response(null, { status: 204 });
            }
            if (options.method === 'DELETE') {
                const removed = mine.filter(thread => thread.id === id);
                for (const thread of removed) {
                    threads.splice(threads.indexOf(thread), 1);
                    for (let index = messages.length - 1; index >= 0; index--) if (messages[index].thread_id === thread.id) messages.splice(index, 1);
                }
                return reply(200, removed.map(thread => ({ id: thread.id })));
            }
        }
        if (url.pathname === '/rest/v1/ai_chat_messages') {
            if (options.method === 'POST') {
                if (body.some(row => !mine.some(thread => thread.id === row.thread_id))) return reply(409, { code: '23503' });
                // Same limit as the table check: jsonb can be larger than the JSON text.
                if (body.some(row => JSON.stringify(row.details).length > 50000)) return reply(400, { code: '23514' });
                messages.push(...body.map(row => ({ ...row, user_id: owner })));
                return new Response(null, { status: 201 });
            }
            const threadId = params.get('thread_id').replace(/^eq\./, '');
            const found = messages.filter(row => row.user_id === owner && row.thread_id === threadId);
            if (params.get('order') === 'id.desc') found.reverse();
            return reply(200, found.slice(0, Number(params.get('limit')))
                .map(({ role, content, details }) => ({ role, content, details })));
        }
        return reply(404, {});
    };
    return { fetcher, threads, messages, calls: () => calls, setDown: value => { down = value; }, setSlow: value => { slow = value; } };
}

async function startServer(t, { titleFor, saveTimeout, profileStatus, cards } = {}) {
    const supabase = fakeSupabase();
    const store = createChatHistoryStore({ url: 'https://fixture.supabase.co', publicKey: 'sb_publishable_fixture', fetcher: supabase.fetcher });
    const asked = [];
    const advisor = {
        chat: async body => {
            asked.push(body);
            return { reply: `ตอบ: ${body.message}`, context: { faculty: 'F', major: 'M', yearLevel: 2, semester: 2 },
                academicDetails: { cards: cards || [{ code: 'TEST1001', name: 'Fixture', credits: 3 }] }, sources: [{ id: 'oracle-plan', label: 'แผน' }],
                outcome: 'grounded', conversationState: { currentIntent: 'study_plan' } };
        }
    };
    const readProfile = async authorization => profileStatus ? { status: profileStatus } : tokens.has(authorization)
        ? { status: 'verified', userId: tokens.get(authorization), profile: {} } : { status: 'sign_in_required' };
    const titles = [];
    const controller = createAIChatController(advisor, readProfile, {
        history: store, saveTimeout,
        titleFor: titleFor || (async question => { titles.push(question); return '  "แผนปี 2 เทอม 2"\n'; })
    });
    const handlers = createChatHistoryHandlers(store);
    const app = express();
    app.use(express.json());
    app.post('/api/aichat', controller.chat);
    app.get('/api/ai/threads', handlers.list);
    app.get('/api/ai/threads/:id', handlers.read);
    app.delete('/api/ai/threads/:id', handlers.remove);
    const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (method, route, token, body) => {
        const response = await fetch(base + route, {
            method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {})
        });
        return { status: response.status, body: await response.json() };
    };
    const chat = (token, body) => call('POST', '/api/aichat', token, { trackConversation: true, saveHistory: true, ...body });
    return { supabase, asked, titles, call, chat };
}

test('a signed-in chat becomes an AI-named topic; later messages join it and the context follows', async t => {
    const { supabase, titles, chat, call } = await startServer(t);
    const first = await chat('chat-a', { message: 'ปี 2 เทอม 2 ต้องเรียนอะไร' });
    assert.equal(first.status, 200);
    assert.equal(first.body.reply, 'ตอบ: ปี 2 เทอม 2 ต้องเรียนอะไร');
    assert.equal(first.body.history.saved, true);
    assert.equal(first.body.history.created, true);
    assert.equal(first.body.history.title, 'แผนปี 2 เทอม 2');
    assert.deepEqual(titles, ['ปี 2 เทอม 2 ต้องเรียนอะไร']);
    const threadId = first.body.history.threadId;

    const second = await chat('chat-a', { message: 'แล้วเทอม 3 ล่ะ', threadId });
    assert.equal(second.body.history.saved, true);
    assert.equal(second.body.history.threadId, threadId);
    assert.equal(second.body.history.created, undefined);
    assert.equal(titles.length, 1, 'only a new topic is named');
    assert.equal(supabase.threads.length, 1);
    assert.deepEqual(supabase.messages.map(row => row.role), ['user', 'assistant', 'user', 'assistant']);
    assert.deepEqual(supabase.messages[1].details, {
        academicDetails: { cards: [{ code: 'TEST1001', name: 'Fixture', credits: 3 }] },
        sources: [{ id: 'oracle-plan', label: 'แผน' }], outcome: 'grounded'
    });
    assert.equal(supabase.messages[0].details, null);

    const list = await call('GET', '/api/ai/threads', 'chat-a');
    assert.deepEqual(list.body.threads.map(thread => [thread.id, thread.title]), [[threadId, 'แผนปี 2 เทอม 2']]);
    const opened = await call('GET', `/api/ai/threads/${threadId}`, 'chat-a');
    assert.equal(opened.status, 200);
    assert.deepEqual(opened.body.thread.context, { faculty: 'F', major: 'M', yearLevel: 2, semester: 2 });
    assert.deepEqual(opened.body.messages.map(row => row.content),
        ['ปี 2 เทอม 2 ต้องเรียนอะไร', 'ตอบ: ปี 2 เทอม 2 ต้องเรียนอะไร', 'แล้วเทอม 3 ล่ะ', 'ตอบ: แล้วเทอม 3 ล่ะ']);
});

test('another student cannot list, open, add to or delete the topic; the owner can delete it', async t => {
    const { supabase, chat, call } = await startServer(t);
    const { threadId } = (await chat('chat-a', { message: 'คำถามแรก' })).body.history;
    assert.deepEqual((await call('GET', '/api/ai/threads', 'chat-b')).body.threads, []);
    assert.equal((await call('GET', `/api/ai/threads/${threadId}`, 'chat-b')).status, 404);
    assert.equal((await call('DELETE', `/api/ai/threads/${threadId}`, 'chat-b')).status, 404);
    const intruder = await chat('chat-b', { message: 'แทรก', threadId });
    assert.equal(intruder.status, 200, 'the answer still arrives');
    assert.deepEqual(intruder.body.history, { saved: false, threadId, code: 'THREAD_NOT_FOUND' });
    assert.equal(supabase.messages.length, 2);

    assert.equal((await call('DELETE', `/api/ai/threads/${threadId}`, 'chat-a')).status, 200);
    assert.equal(supabase.threads.length, 0);
    assert.equal(supabase.messages.length, 0);
    const late = await chat('chat-a', { message: 'ต่อจากหัวข้อที่ลบ', threadId });
    assert.equal(late.body.history.code, 'THREAD_NOT_FOUND');
});

test('without sign-in, or without asking to save, nothing is stored and the chat still works', async t => {
    const { supabase, titles, chat, call } = await startServer(t);
    const guest = await chat('', { message: 'สวัสดี' });
    assert.equal(guest.status, 200);
    assert.equal(guest.body.history, undefined);
    const optOut = await chat('chat-a', { message: 'ไม่ต้องเก็บ', saveHistory: false });
    assert.equal(optOut.body.history, undefined);
    assert.equal(supabase.calls(), 0);
    assert.deepEqual(titles, []);
    assert.equal((await call('GET', '/api/ai/threads', '')).status, 401);
});

test('a bad topic id is refused before the AI runs', async t => {
    const { asked, chat, call } = await startServer(t);
    for (const threadId of ['not-a-uuid', 42, '']) {
        const result = await chat('chat-a', { message: 'x', threadId });
        assert.equal(result.status, 400);
        assert.equal(result.body.code, 'INVALID_THREAD');
    }
    assert.equal(asked.length, 0);
    assert.equal((await call('GET', '/api/ai/threads/not-a-uuid', 'chat-a')).status, 404);
});

test('no AI title: the question becomes the title; Supabase down: the answer comes back unsaved', async t => {
    const { supabase, chat } = await startServer(t, { titleFor: async () => { throw new Error('groq down'); } });
    const long = 'ช่วยจัดตารางเรียนเทอมหน้าให้หน่อย อยากได้วันศุกร์ว่าง และไม่อยากเรียนเช้ามากเกินไปด้วยครับ';
    const named = await chat('chat-a', { message: long });
    assert.equal(named.body.history.saved, true);
    assert.equal(named.body.history.title, `${Array.from(long).slice(0, 59).join('')}…`);

    supabase.setDown(true);
    const offline = await chat('chat-a', { message: 'คำถามตอนระบบล่ม' });
    assert.equal(offline.status, 200);
    assert.equal(offline.body.reply, 'ตอบ: คำถามตอนระบบล่ม');
    assert.deepEqual(offline.body.history, { saved: false, threadId: null, code: 'HISTORY_UNAVAILABLE' });
});

test('titles, stored context and reply details are cleaned and size-limited', () => {
    assert.equal(cleanTitle('<think>plan</think>\n  "แผน\tเทอม 2"  '), 'แผน เทอม 2');
    assert.equal(cleanTitle(''), '');
    assert.equal(Array.from(cleanTitle('ก'.repeat(100))).length, 60);
    assert.deepEqual(cleanContext({ faculty: 'F', yearLevel: 2, nested: { a: 1 }, list: [1], 'bad key': 1, big: 'x'.repeat(201) }),
        { faculty: 'F', yearLevel: 2 });
    assert.deepEqual(cleanContext(null), {});
    assert.equal(replyDetails({ reply: 'x' }), null);
    assert.deepEqual(replyDetails({ reply: 'x', sources: [{ label: 'y'.repeat(70000) }] }), { omitted: true });
});

test('a chat is saved even when the profile is missing or cannot be read', async t => {
    for (const profileStatus of ['profile_not_found', 'database_unavailable']) {
        const { supabase, chat } = await startServer(t, { profileStatus });
        const result = await chat('chat-a', { message: 'คำถาม' });
        assert.equal(result.body.history.saved, true, profileStatus);
        assert.equal(supabase.messages.length, 2);
        // Supabase still checks the token itself.
        assert.equal((await chat('expired', { message: 'คำถาม' })).body.history.saved, false);
        assert.equal(supabase.messages.length, 2);
    }
});

test('a slow save is given up so the answer still arrives', async t => {
    const { supabase, chat } = await startServer(t, { saveTimeout: 50 });
    supabase.setSlow(true);
    const started = Date.now();
    const result = await chat('chat-a', { message: 'คำถาม' });
    assert.equal(result.body.reply, 'ตอบ: คำถาม');
    assert.equal(result.body.history.saved, false);
    assert.ok(Date.now() - started < 3000);
});

test('a very long topic opens with its newest messages', async t => {
    const { supabase, chat, call } = await startServer(t);
    const { threadId } = (await chat('chat-a', { message: 'แรก' })).body.history;
    assert.equal((await call('GET', `/api/ai/threads/${threadId}`, 'chat-a')).body.olderOmitted, undefined);
    for (let index = 0; index < 400; index++) {
        supabase.messages.push({ thread_id: threadId, user_id: USER_A, role: index % 2 ? 'assistant' : 'user', content: `m${index}`, details: null });
    }
    const opened = (await call('GET', `/api/ai/threads/${threadId}`, 'chat-a')).body;
    assert.equal(opened.messages.length, 400);
    assert.equal(opened.messages[0].content, 'm0');
    assert.equal(opened.messages.at(-1).content, 'm399');
    assert.equal(opened.olderOmitted, true);
});

test('a reply whose cards are too large for the table keeps its text', async t => {
    const { supabase, chat } = await startServer(t, { cards: [{ name: 'x'.repeat(55000) }] });
    const result = await chat('chat-a', { message: 'ขอทั้งหมด' });
    assert.equal(result.body.history.saved, true);
    assert.deepEqual(supabase.messages.map(row => [row.content, row.details]), [['ขอทั้งหมด', null], ['ตอบ: ขอทั้งหมด', { omitted: true }]]);
});

test('a topic deleted while its reply was pending does not come back to the list', () => {
    const node = () => ({ className: '', textContent: '', children: [], style: {}, classList: { contains: () => false, toggle() {} },
        setAttribute() {}, addEventListener() {}, append(...items) { this.children.push(...items); },
        replaceChildren(...items) { this.children = items; }, querySelector: node, contains: () => false });
    const nodes = {};
    let ready;
    const page = { getAIThreadId: () => null, matchMedia: () => ({ matches: false }) };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../Frontend/js/ai-chat-history.js'), 'utf8'), {
        window: page, MutationObserver: class { observe() {} },
        document: { addEventListener: (type, run) => { if (type === 'DOMContentLoaded') ready = run; },
            querySelector: node, getElementById: id => nodes[id] ??= node(), createElement: node }
    });
    ready();
    const titles = () => nodes['ai-thread-list'].children.map(item => item.children[0].textContent);
    page.onAIThreadSaved({ saved: true, threadId: 'a', title: 'หนึ่ง' });
    page.onAIThreadSaved({ saved: true, threadId: 'b', title: 'สอง' });
    assert.deepEqual(titles(), ['สอง', 'หนึ่ง']);
    page.onAIThreadSaved({ saved: false, threadId: 'a', code: 'THREAD_NOT_FOUND' });
    assert.deepEqual(titles(), ['สอง']);
    page.onAIThreadSaved({ saved: false, threadId: 'gone', code: 'THREAD_NOT_FOUND' });
    assert.deepEqual(titles(), ['สอง']);
});
