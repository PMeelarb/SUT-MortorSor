const { AdvisorError, academicMetadata } = require('../services/academicData');
const { academicSourceMetadata } = require('../config/academicSource');
const { profileWelcome, profileAccessMessage } = require('../services/advisorProfile');
const { randomUUID } = require('node:crypto');
const { cleanTitle, validThreadId } = require('../services/chatHistory');
const { signInProblem, sendAccessProblem } = require('../services/aiAccess');

const CONVERSATION_TTL = 30 * 60 * 1000;
const MAX_CONVERSATIONS = 500;
// The answer waits at most this long for its save; the page gives up after 60 seconds.
const SAVE_TIMEOUT = 8000;
const TITLE_WAIT = 3000;

function sendAdvisorError(res, error) {
    if (error instanceof AdvisorError) {
        if (error.code === 'SCHEMA_UNVERIFIED') {
            console.warn('[ai-advisor] SCHEMA_UNVERIFIED', error.message);
            return res.status(503).json({
                metadata: academicMetadata(academicSourceMetadata()), status: 'error', code: error.code, error: 'ตอนนี้ยังยืนยันข้อมูลการเรียนจากแหล่งข้อมูลของมหาวิทยาลัยไม่ได้ กรุณาลองใหม่ภายหลัง'
            });
        }
        const metadata = error.code === 'SOURCE_UNAVAILABLE'
            ? academicMetadata(academicSourceMetadata(), {}, { unavailable: true }) : undefined;
        return res.status(error.status).json({ status: 'error', code: error.code, error: error.message,
            ...(metadata ? { metadata } : {}) });
    }
    // Driver errors can contain SQL, credentials, and request payloads.
    // Oracle driver codes, or a PostgreSQL SQLSTATE from the Supabase mirror.
    const reason = /^(?:(?:ORA|NJS|DPI)-\d+|[0-9A-Z]{5})$/.test(error?.code) ? error.code : 'unknown';
    console.warn('[ai-advisor] RETRIEVAL_FAILED', reason);
    return res.status(503).json({
        status: 'error', code: 'RETRIEVAL_FAILED', metadata: academicMetadata(academicSourceMetadata()),
        error: 'ค้นข้อมูลการเรียนไม่สำเร็จ กรุณาลองใหม่ภายหลัง'
    });
}

// A slow AI title must not use up the time for saving: name the topic after the question instead.
async function titleInTime(title, question) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, TITLE_WAIT, ''); });
    try {
        return await Promise.race([title, late]) || cleanTitle(question);
    } finally {
        clearTimeout(timer);
    }
}

// Saves one question and reply to a chat topic. A failed save never hides the AI answer:
// the reply goes out with history.saved = false and the page says the save failed.
async function saveExchange(history, authorization, { threadId, title, question, answer, timeout }) {
    let id = threadId;
    let created;
    const signal = AbortSignal.timeout(timeout);
    try {
        const context = answer.conversationContext || answer.context;
        if (!id) {
            created = await history.createThread(authorization, { title: await titleInTime(title, question), context, signal });
            id = created.id;
        }
        await history.appendExchange(authorization, id, { question, answer, context, signal });
        return { saved: true, threadId: id, ...(created ? { title: created.title, created: true } : {}) };
    } catch (error) {
        console.warn('[ai-history] SAVE_FAILED', typeof error?.code === 'string' ? error.code : 'unknown');
        return { saved: false, threadId: id || null, code: error?.code === 'THREAD_NOT_FOUND' ? error.code : 'HISTORY_UNAVAILABLE',
            ...(created ? { title: created.title, created: true } : {}) };
    }
}

function createAIChatController(advisor, readProfile = async () => ({ status: 'sign_in_required' }), options = {}) {
    const { history, titleFor, saveTimeout = SAVE_TIMEOUT, limit = () => null } = options;
    const conversations = new Map();
    const handle = method => async (req, res) => {
        try {
            if (method !== 'chat') return res.json(await advisor[method](req.body));
            const authorization = req.headers?.authorization;
            const threadId = req.body?.threadId;
            if (threadId !== undefined && !validThreadId(threadId)) {
                return res.status(400).json({ status: 'error', code: 'INVALID_THREAD', error: 'รหัสหัวข้อแชตไม่ถูกต้อง' });
            }
            const identity = await readProfile(authorization);
            res.set?.('Cache-Control', 'no-store');
            // Only signed-in students may use the model. A missing or unreadable profile is fine.
            const refused = signInProblem(identity, ' AI Advisor') || limit(identity.userId);
            if (refused) return sendAccessProblem(res, refused);
            // Supabase checks the student's own token again on every write.
            const saving = Boolean(history) && req.body?.saveHistory === true;
            const question = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
            // Name a new topic while the answer is being prepared. No AI title: use the question.
            const title = saving && !threadId
                ? Promise.resolve().then(() => titleFor ? titleFor(question) : '').catch(() => '')
                    .then(cleanTitle)
                : null;
            const requestedId = req.body?.conversationId;
            const tracked = req.body?.trackConversation === true;
            const owner = identity.userId;
            const now = Date.now();
            const previous = tracked && typeof requestedId === 'string' ? conversations.get(requestedId) : null;
            const session = previous && previous.owner === owner && previous.expiresAt > now ? previous : null;
            const reset = tracked && requestedId && !session;
            const body = reset ? { ...req.body, context: {}, history: [], selectedCourseIds: [] } : req.body;
            const state = tracked ? session?.state || {} : null;
            const { conversationState, ...answer } = await advisor.chat(body, identity, state);
            let conversationId;
            if (conversationState && tracked) {
                if (session) conversations.delete(requestedId);
                if (conversations.size >= MAX_CONVERSATIONS) conversations.delete(conversations.keys().next().value);
                conversationId = session ? requestedId : randomUUID();
                conversations.set(conversationId, { owner, state: conversationState, expiresAt: Date.now() + CONVERSATION_TTL });
            }
            const saved = saving && typeof answer.reply === 'string' && answer.reply.trim()
                ? await saveExchange(history, authorization, { threadId, title, question, answer, timeout: saveTimeout }) : null;
            res.json({ ...answer, profileStatus: identity.status, ...(tracked ? { conversationId: conversationId || null } : {}),
                ...(saved ? { history: saved } : {}) });
        } catch (error) {
            sendAdvisorError(res, error);
        }
    };
    async function welcome(req, res) {
        const identity = await readProfile(req.headers?.authorization);
        const verified = identity.status === 'verified';
        res.set('Cache-Control', 'no-store').json({ status: 'success', profileStatus: identity.status,
            welcome: verified ? profileWelcome(identity.profile) : null,
            profileMessage: verified ? null : profileAccessMessage(identity.status) });
    }
    return { chat: handle('chat'), validateCourses: handle('validateCourses'), welcome };
}

module.exports = { createAIChatController, sendAdvisorError };
