'use strict';

// Voice input for the AI chat. Audio is passed to the speech model and never stored or logged.
const AUDIO_TYPES = Object.freeze({ 'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg' });
const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const MAX_TEXT = 2000;
// Spelling hints only: how students mix Thai with English course words and codes.
const VOCABULARY = 'ปี 3 เทอม 2 หน่วยกิต วิชา GE หมวดวิชาเลือก สหกิจศึกษา ตารางเรียน section GPAX prerequisite รหัสวิชา IST301105';

// Keeps segments with speech in them. Whisper tends to invent words for silence.
function spokenText(result) {
    const segments = Array.isArray(result?.segments) ? result.segments : null;
    const text = segments
        ? segments.filter(segment => !(segment.no_speech_prob > 0.6 && segment.avg_logprob < -0.7))
            .map(segment => segment.text).join('')
        : result?.text;
    const clean = String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    return clean === VOCABULARY ? '' : Array.from(clean).slice(0, MAX_TEXT).join('');
}

// recognize({ audio, filename, type, prompt, language }) calls the model.
// The language is detected so English stays English; if a short clip is taken for
// a third language (often Lao), it is read once more as Thai.
function createTranscriber(recognize) {
    return async function transcribe(audio, type) {
        const request = { audio, type, filename: `voice.${AUDIO_TYPES[type]}`, prompt: VOCABULARY };
        const first = await recognize(request);
        const language = String(first?.language || '').toLowerCase();
        const known = !language || ['th', 'thai', 'en', 'english'].includes(language);
        return spokenText(known ? first : await recognize({ ...request, language: 'th' }));
    };
}

function createTranscribeHandler(readProfile, transcribe) {
    return async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const fail = (status, code, error) => res.status(status).json({ status: 'error', code, error });
        try {
            const identity = await readProfile(req.get('Authorization'));
            if (identity.status === 'sign_in_required') return fail(401, 'SIGN_IN_REQUIRED', 'กรุณาเข้าสู่ระบบก่อนใช้ไมโครโฟน');
            // profile_not_found still means a signed-in account.
            if (!['verified', 'profile_not_found'].includes(identity.status)) {
                return fail(503, 'SIGN_IN_UNAVAILABLE', 'ตรวจสอบบัญชีไม่สำเร็จ กรุณาลองใหม่');
            }
            const type = String(req.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
            if (!Object.hasOwn(AUDIO_TYPES, type)) return fail(415, 'INVALID_AUDIO', 'รูปแบบเสียงนี้ไม่รองรับ');
            if (!Buffer.isBuffer(req.body) || !req.body.length) return fail(400, 'INVALID_AUDIO', 'ไม่พบเสียงที่อัดไว้ กรุณาพูดใหม่');
            return res.json({ status: 'success', text: await transcribe(req.body, type) });
        } catch (error) {
            console.warn('[ai-voice] TRANSCRIBE_FAILED', Number.isInteger(error?.status) ? error.status : 'connection/configuration');
            return error?.status === 429
                ? fail(429, 'VOICE_BUSY', 'มีคนใช้ไมโครโฟนเยอะ กรุณารอสักครู่แล้วลองใหม่')
                : fail(502, 'VOICE_UNAVAILABLE', 'แปลงเสียงเป็นข้อความไม่สำเร็จ กรุณาลองใหม่');
        }
    };
}

module.exports = { AUDIO_TYPES, MAX_AUDIO_BYTES, createTranscriber, createTranscribeHandler };
