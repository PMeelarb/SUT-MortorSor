'use strict';

// AI chat history in the login Supabase project (migration 002_ai_chat_history.sql).
// Every call uses the student's own access token, so row level security limits it to their rows.
const { validateSupabaseConfig } = require('./advisorProfile');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_TITLE = 80;
const MAX_CONTENT = 8000;
const MAX_DETAILS_BYTES = 60000;
const MAX_CONTEXT_BYTES = 4000;
// Supabase returns at most 1000 rows per request by default.
const LIST_LIMIT = 1000;
const MESSAGE_LIMIT = 400;

function historyError(status, code, message) {
    return Object.assign(new Error(message), { status, code });
}

const signIn = () => historyError(401, 'SIGN_IN_REQUIRED', 'กรุณาเข้าสู่ระบบเพื่อดูหรือบันทึกประวัติแชต');
const unavailable = () => historyError(503, 'HISTORY_UNAVAILABLE', 'ระบบประวัติแชตไม่พร้อมใช้งาน กรุณาลองใหม่ภายหลัง');
const notFound = () => historyError(404, 'THREAD_NOT_FOUND', 'ไม่พบหัวข้อแชตนี้ อาจถูกลบไปแล้ว');

function validThreadId(value) {
    return typeof value === 'string' && uuid.test(value);
}

// One line, no control characters, at most 60 characters. Used for AI titles and the fallback.
function cleanTitle(value) {
    const text = String(value ?? '').replace(/<think>[\s\S]*?<\/think>/gi, ' ')
        .replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/^["'“”\s]+|["'“”\s]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    const chars = Array.from(text);
    return chars.length > 60 ? `${chars.slice(0, 59).join('')}…` : text;
}

// Keep only flat values of the academic scope; anything nested or large is dropped.
function cleanContext(context) {
    if (!context || typeof context !== 'object' || Array.isArray(context)) return {};
    const flat = Object.fromEntries(Object.entries(context).filter(([key, value]) => /^[A-Za-z]{1,40}$/.test(key)
        && (value === null || ['string', 'number', 'boolean'].includes(typeof value))
        && (typeof value !== 'string' || value.length <= 200)));
    return Buffer.byteLength(JSON.stringify(flat)) <= MAX_CONTEXT_BYTES ? flat : {};
}

// What the page needs to redraw an AI reply. Too large: keep the text only and say so.
function replyDetails(answer) {
    const details = Object.fromEntries(['academicDetails', 'sources', 'metadata', 'language', 'outcome']
        .filter(key => answer[key] !== undefined && answer[key] !== null).map(key => [key, answer[key]]));
    if (!Object.keys(details).length) return null;
    return Buffer.byteLength(JSON.stringify(details)) <= MAX_DETAILS_BYTES ? details : { omitted: true };
}

function clip(text) {
    const chars = Array.from(String(text));
    return chars.length > MAX_CONTENT ? chars.slice(0, MAX_CONTENT).join('') : chars.join('');
}

function createChatHistoryStore({ url, publicKey, fetcher = fetch }) {
    const config = validateSupabaseConfig(url, publicKey);

    async function request(authorization, path, { method = 'GET', body, prefer, signal } = {}) {
        const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/i.exec(authorization || '')?.[1];
        if (!token) throw signIn();
        if (config.error) throw unavailable();
        let response;
        try {
            response = await fetcher(new URL(path, config.origin), {
                method, redirect: 'error', cache: 'no-store',
                signal: AbortSignal.any([AbortSignal.timeout(8000), ...(signal ? [signal] : [])]),
                headers: { apikey: config.key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
                    ...(prefer ? { Prefer: prefer } : {}) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) })
            });
        } catch {
            throw unavailable();
        }
        const result = await response.json().catch(() => null);
        if ([401, 403].includes(response.status)) throw signIn();
        // 23503: the topic does not exist for this user (deleted, or someone else's).
        if (response.status === 409 && result?.code === '23503') throw notFound();
        // 23514: a table size check refused the row.
        if (response.status === 400 && result?.code === '23514') throw Object.assign(unavailable(), { code: 'HISTORY_TOO_LARGE' });
        if (!response.ok) throw unavailable();
        return result;
    }

    const rows = result => {
        if (!Array.isArray(result)) throw unavailable();
        return result;
    };

    async function listThreads(authorization) {
        const result = rows(await request(authorization,
            `/rest/v1/ai_chat_threads?select=id,title,updated_at&order=updated_at.desc&limit=${LIST_LIMIT}`));
        return result.map(({ id, title, updated_at: updatedAt }) => ({ id, title, updatedAt }));
    }

    async function readThread(authorization, id) {
        if (!validThreadId(id)) throw notFound();
        const [thread] = rows(await request(authorization,
            `/rest/v1/ai_chat_threads?select=id,title,context&id=eq.${id}`));
        if (!thread) throw notFound();
        // Newest first, so a very long topic loses its oldest messages; one extra row shows there are more.
        const newest = rows(await request(authorization,
            `/rest/v1/ai_chat_messages?select=role,content,details&thread_id=eq.${id}&order=id.desc&limit=${MESSAGE_LIMIT + 1}`));
        const messages = newest.slice(0, MESSAGE_LIMIT).reverse();
        return { thread: { id: thread.id, title: thread.title, context: cleanContext(thread.context) },
            ...(newest.length > MESSAGE_LIMIT ? { olderOmitted: true } : {}),
            messages: messages.filter(item => ['user', 'assistant'].includes(item.role) && typeof item.content === 'string') };
    }

    async function createThread(authorization, { title, context, signal }) {
        const [thread] = rows(await request(authorization, '/rest/v1/ai_chat_threads?select=id,title', {
            method: 'POST', prefer: 'return=representation', signal,
            body: { title: cleanTitle(title).slice(0, MAX_TITLE) || 'แชตใหม่', context: cleanContext(context) }
        }));
        if (!validThreadId(thread?.id)) throw unavailable();
        return { id: thread.id, title: thread.title };
    }

    // Messages first: a missing topic fails here (THREAD_NOT_FOUND) before the topic is touched.
    async function appendExchange(authorization, id, { question, answer, context, signal }) {
        if (!validThreadId(id)) throw notFound();
        const insert = details => request(authorization, '/rest/v1/ai_chat_messages', {
            method: 'POST', prefer: 'return=minimal', signal,
            body: [
                { thread_id: id, role: 'user', content: clip(question), details: null },
                { thread_id: id, role: 'assistant', content: clip(answer.reply), details }
            ]
        });
        const details = replyDetails(answer);
        try {
            await insert(details);
        } catch (error) {
            // jsonb takes more room than the JSON text measured above: keep the words, drop the cards.
            if (error.code !== 'HISTORY_TOO_LARGE' || !details || details.omitted) throw error;
            await insert({ omitted: true });
        }
        await request(authorization, `/rest/v1/ai_chat_threads?id=eq.${id}`, {
            method: 'PATCH', prefer: 'return=minimal', signal,
            body: { context: cleanContext(context), updated_at: new Date().toISOString() }
        });
    }

    async function deleteThread(authorization, id) {
        if (!validThreadId(id)) throw notFound();
        const deleted = rows(await request(authorization, `/rest/v1/ai_chat_threads?id=eq.${id}&select=id`, {
            method: 'DELETE', prefer: 'return=representation'
        }));
        if (!deleted.length) throw notFound();
    }

    return { listThreads, readThread, createThread, appendExchange, deleteThread };
}

function createChatHistoryHandlers(store) {
    const handle = action => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            return res.json({ status: 'success', ...await action(req.get('Authorization'), req.params?.id) });
        } catch (error) {
            if (typeof error.code === 'string' && [401, 404, 503].includes(error.status)) {
                return res.status(error.status).json({ status: 'error', code: error.code, error: error.message });
            }
            console.error('[ai-history] HISTORY_FAILED');
            return res.status(500).json({ status: 'error', error: 'จัดการประวัติแชตไม่สำเร็จ' });
        }
    };
    return {
        list: handle(async authorization => ({ threads: await store.listThreads(authorization) })),
        read: handle((authorization, id) => store.readThread(authorization, id)),
        remove: handle(async (authorization, id) => {
            await store.deleteThread(authorization, id);
            return { deleted: id };
        })
    };
}

module.exports = { createChatHistoryStore, createChatHistoryHandlers, cleanTitle, cleanContext, replyDetails, validThreadId };
