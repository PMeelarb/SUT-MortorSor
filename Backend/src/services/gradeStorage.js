'use strict';

const { validateSupabaseConfig } = require('./advisorProfile');
const { grades, creditUnits } = require('../../../Frontend/js/grades');

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const yearInRange = year => Number.isInteger(year) && year >= 2400 && year <= 3000;
const validGrade = grade => grade === null || grades.includes(grade);
const validCredits = value => value === null || (typeof value === 'number' && creditUnits(value) !== null);
const courseCodePattern = /^[^\s\x00-\x1f\x7f]{1,80}$/u;

function gradeError(status, code, message) {
    return Object.assign(new Error(message), { status, code });
}

function validateSnapshot(snapshot) {
    const invalid = message => gradeError(400, 'INVALID_GRADES', message);
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)
        || Object.keys(snapshot).some(key => !['revision', 'admissionYear', 'entries'].includes(key))
        || !Number.isInteger(snapshot.revision) || snapshot.revision < 0 || snapshot.revision >= 2147483647
        || (snapshot.admissionYear !== null && !yearInRange(snapshot.admissionYear))
        || !Array.isArray(snapshot.entries) || snapshot.entries.length > 400) {
        throw invalid('รูปแบบข้อมูล ปีที่เข้าศึกษา หรือจำนวนรายวิชาไม่ถูกต้อง');
    }
    const ids = new Set();
    const codes = new Set();
    const entries = snapshot.entries.map(entry => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid('รูปแบบรายวิชาไม่ถูกต้อง');
        const { academicYear, semester, courseId, courseCode, courseName, catalogCredits, manualCredits,
            source, actualGrade, predictedGrade } = entry;
        if (!yearInRange(academicYear) || ![1, 2, 3].includes(semester)
            || typeof courseId !== 'string' || !/^(?:0|[1-9]\d{0,39})$/.test(courseId)
            || typeof courseCode !== 'string' || !courseCodePattern.test(courseCode) || courseCode !== courseCode.toUpperCase()
            || typeof courseName !== 'string' || !courseName.trim() || courseName.length > 500
            || source?.provider !== 'oracle' || source?.table !== 'EXP_COURSE'
            || !validCredits(catalogCredits) || !validCredits(manualCredits)
            || (catalogCredits !== null && manualCredits !== null)
            || !validGrade(actualGrade) || !validGrade(predictedGrade)) {
            throw invalid('ข้อมูลรายวิชา แหล่งที่มา หน่วยกิต หรือเกรดไม่ถูกต้อง');
        }
        const term = `${academicYear}/${semester}`;
        const idKey = `${term}/${courseId}`;
        const codeKey = `${term}/${courseCode}`;
        if (ids.has(idKey) || codes.has(codeKey)) throw invalid('มีรายวิชาซ้ำในภาคเรียนเดียวกัน');
        ids.add(idKey);
        codes.add(codeKey);
        return { academicYear, semester, courseId, courseCode, courseName, catalogCredits, manualCredits,
            source: { provider: 'oracle', table: 'EXP_COURSE' }, actualGrade, predictedGrade };
    });
    return { revision: snapshot.revision, admissionYear: snapshot.admissionYear, entries };
}

function createGradeStorage({ url, publicKey, fetcher = fetch }) {
    const config = validateSupabaseConfig(url, publicKey);
    const signIn = () => gradeError(401, 'SIGN_IN_REQUIRED', 'กรุณาเข้าสู่ระบบอีกครั้งเพื่อบันทึกหรือโหลดเกรด');
    const unavailable = () => gradeError(503, 'GRADE_STORAGE_UNAVAILABLE', 'ระบบจัดเก็บเกรดไม่พร้อมใช้งาน กรุณาลองใหม่ภายหลัง');

    async function request(path, headers, payload) {
        try {
            return await fetcher(new URL(path, config.origin), {
                headers, signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
                ...(payload === undefined ? {} : { method: 'POST', body: JSON.stringify(payload) })
            });
        } catch {
            throw unavailable();
        }
    }

    async function authenticate(authorization) {
        const token = /^Bearer ([A-Za-z0-9._-]{1,8192})$/i.exec(authorization || '')?.[1];
        if (!token) throw signIn();
        if (config.error) throw unavailable();
        const headers = { apikey: config.key, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
        const response = await request('/auth/v1/user', headers);
        const user = await response.json().catch(() => null);
        if (user?.code === 'UNAUTHORIZED_INVALID_API_KEY' || user?.message === 'Invalid API key') throw unavailable();
        if ([401, 403].includes(response.status)) throw signIn();
        if (!response.ok || !user) throw unavailable();
        if (!uuid.test(user.id || '') || user.is_anonymous) throw signIn();
        return headers;
    }

    async function call(authorization, method, body) {
        const headers = await authenticate(authorization);
        const snapshot = method === 'write' ? validateSnapshot(body) : undefined;
        const response = await request(`/rest/v1/rpc/${method}_grade_calculation`, headers, snapshot && {
            expected_revision: snapshot.revision, admission_year: snapshot.admissionYear, course_entries: snapshot.entries
        });
        if (response.status === 409) {
            throw gradeError(409, 'GRADE_CONFLICT', 'ข้อมูลถูกบันทึกจากอีกหน้าต่าง กรุณาโหลดรายการล่าสุดก่อนบันทึกอีกครั้ง');
        }
        if ([401, 403].includes(response.status)) throw signIn();
        if (!response.ok) throw unavailable();
        const result = await response.json().catch(() => null);
        if (method === 'write') {
            if (result !== snapshot.revision + 1) throw unavailable();
            return { revision: result };
        }
        try {
            return validateSnapshot(result);
        } catch {
            throw unavailable();
        }
    }

    return {
        read: authorization => call(authorization, 'read'),
        write: (authorization, body) => call(authorization, 'write', body)
    };
}

function createGradeHandlers(storage) {
    const handle = method => async (req, res) => {
        res.set('Cache-Control', 'no-store');
        try {
            const data = await storage[method](req.get('Authorization'), req.body);
            return res.json({ status: 'success', ...data });
        } catch (error) {
            if (typeof error.code === 'string' && [400, 401, 409, 503].includes(error.status)) {
                return res.status(error.status).json({ status: 'error', code: error.code, error: error.message });
            }
            console.error('[grades] GRADE_STORAGE_FAILED');
            return res.status(500).json({ status: 'error', error: 'จัดการข้อมูลเกรดไม่สำเร็จ' });
        }
    };
    return { read: handle('read'), write: handle('write') };
}

module.exports = { createGradeStorage, createGradeHandlers, validateSnapshot };
