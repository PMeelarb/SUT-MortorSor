'use strict';

// Who may use the paid AI endpoints, how often, and from which web pages.

// identity comes from advisorProfile: userId is present only after Supabase confirmed the sign-in.
function signInProblem(identity, feature) {
    if (identity?.status === 'sign_in_required') {
        return { status: 401, code: 'SIGN_IN_REQUIRED', error: `กรุณาเข้าสู่ระบบก่อนใช้${feature}` };
    }
    if (!identity?.userId) {
        return { status: 503, code: 'SIGN_IN_UNAVAILABLE', error: 'ตรวจสอบบัญชีไม่สำเร็จ กรุณาลองใหม่' };
    }
    return null;
}

// Counts each student's requests per minute and per day. Kept in memory, so a restart
// clears the counts and every Backend instance counts on its own.
function createRateLimiter({ perMinute, perDay, now = Date.now }) {
    const windows = [
        { length: 60 * 1000, limit: perMinute, users: new Map(), error: seconds => `ส่งถี่เกินไป กรุณารอ ${seconds} วินาทีแล้วลองใหม่` },
        { length: 24 * 60 * 60 * 1000, limit: perDay, users: new Map(),
            error: seconds => `ใช้ครบ ${perDay} ครั้งใน 24 ชั่วโมงแล้ว ลองใหม่ได้ในอีกประมาณ ${Math.ceil(seconds / 3600)} ชั่วโมง` }
    ];
    return userId => {
        const time = now();
        for (const { length, users } of windows) {
            for (const [id, entry] of users) {
                // Oldest first: stop at the first window that is still open.
                if (time - entry.start < length) break;
                users.delete(id);
            }
        }
        for (const { length, limit, users, error } of windows) {
            const entry = users.get(userId);
            if (entry && entry.count >= limit) {
                const retryAfter = Math.max(1, Math.ceil((entry.start + length - time) / 1000));
                return { status: 429, code: 'RATE_LIMITED', error: error(retryAfter), retryAfter };
            }
        }
        for (const { users } of windows) {
            const entry = users.get(userId);
            if (entry) entry.count++;
            else users.set(userId, { start: time, count: 1 });
        }
        return null;
    };
}

function sendAccessProblem(res, { status, code, error, retryAfter }) {
    res.set?.('Cache-Control', 'no-store');
    if (retryAfter) res.set?.('Retry-After', String(retryAfter));
    return res.status(status).json({ status: 'error', code, error });
}

function aiLimits(env = process.env) {
    const read = (name, fallback) => {
        const raw = String(env[name] ?? '').trim();
        if (!raw) return fallback;
        if (!/^[1-9]\d{0,5}$/.test(raw)) throw new Error(`${name} must be a whole number from 1 to 999999`);
        return Number(raw);
    };
    return { perMinute: read('AI_LIMIT_PER_MINUTE', 10), perDay: read('AI_LIMIT_PER_DAY', 200) };
}

// Web pages allowed to call this Backend. Without ALLOWED_ORIGINS only pages on this computer are.
function allowedOrigins(env = process.env) {
    const listed = String(env.ALLOWED_ORIGINS ?? '').split(',').map(item => item.trim().replace(/\/$/, '')).filter(Boolean);
    if (!listed.length) return [/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/];
    for (const item of listed) {
        if (!URL.canParse(item) || new URL(item).origin !== item) {
            throw new Error('ALLOWED_ORIGINS must list web origins such as https://example.vercel.app, separated by commas');
        }
    }
    return listed;
}

module.exports = { signInProblem, createRateLimiter, sendAccessProblem, aiLimits, allowedOrigins };
