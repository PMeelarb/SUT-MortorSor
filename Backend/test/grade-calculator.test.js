const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const { calculate, addCourse, effectiveGrade } = require('../../Frontend/js/grades');
const { createGradeStorage, createGradeHandlers, validateSnapshot } = require('../src/services/gradeStorage');

const first = { academicYear: 2569, semester: 1 };
const second = { academicYear: 2569, semester: 2 };
const third = { academicYear: 2570, semester: 1 };
const course = {
    courseId: '101', courseCode: 'TEST101', courseName: 'Fixture course',
    catalogCredits: 3, source: { provider: 'oracle', table: 'EXP_COURSE' }
};
const attempt = (actualGrade, overrides = {}) => ({
    ...course, ...first, actualGrade, predictedGrade: null, manualCredits: null, ...overrides
});
const snapshot = (entries = [attempt('A')]) => ({ revision: 0, admissionYear: 2566, entries });

for (const [grade, value, display] of [['A', 4, '4.00'], ['B+', 3.5, '3.50'], ['F', 0, '0.00']]) {
    test(`${grade} contributes three credits and displays ${display}`, () => {
        assert.deepEqual(calculate([attempt(grade)], first, 2566).semester, { credits: 3, value, display });
    });
}

test('S/U/W/I/M/X/P/O and blank grades contribute zero credits and zero weighted points', () => {
    const nonNumeric = ['S', 'U', 'W', 'I', 'M', 'X', 'P', 'O', null].map((grade, index) =>
        attempt(grade, { courseId: String(201 + index), courseCode: `TEST${201 + index}` }));
    const result = calculate([...nonNumeric, attempt('B+')], first, 2566);
    assert.deepEqual(result.semester, { credits: 3, value: 3.5, display: '3.50' });
    assert.deepEqual(result.cumulative, result.semester);
    assert.ok(result.warnings.includes('specialGrade'));
});

test('changing a selected grade recalculates both averages from the new value', () => {
    const entries = [attempt('F')];
    assert.equal(calculate(entries, first, 2566).semester.value, 0);
    entries[0].actualGrade = 'A';
    const result = calculate(entries, first, 2566);
    assert.equal(result.semester.value, 4);
    assert.equal(result.cumulative.value, 4);
});

test('the single grade column shows the grade the projected average uses', () => {
    // Old saves may hold an actual grade; new edits store a predicted grade only.
    assert.equal(effectiveGrade(attempt('A')), 'A');
    assert.equal(effectiveGrade(attempt(null, { predictedGrade: 'B' })), 'B');
    assert.equal(effectiveGrade(attempt('I', { predictedGrade: 'C' })), 'C');
    assert.equal(effectiveGrade(attempt('I')), 'I');
    assert.equal(effectiveGrade(attempt('A', { predictedGrade: 'F' })), 'A');
    assert.equal(effectiveGrade(attempt(null)), null);
    const entries = [attempt('A'), attempt(null, { courseId: '102', courseCode: 'TEST102', predictedGrade: 'C' })];
    for (const entry of entries) {
        const shown = calculate([{ ...entry, actualGrade: null, predictedGrade: effectiveGrade(entry) }], first, 2567, true);
        assert.deepEqual(shown.semester, calculate([entry], first, 2567, true).semester);
    }
    assert.deepEqual(calculate(entries, first, 2567, true).semester, { credits: 6, value: 3, display: '3.00' });
});

test('adds a catalog course, rejects duplicate IDs or codes in the same term and allows retakes across terms', () => {
    const added = addCourse([], first, course);
    assert.equal(added.length, 1);
    assert.equal(added[0].actualGrade, null);
    assert.equal(addCourse(added, first, { ...course, courseId: '102' }), null);
    assert.equal(addCourse(added, first, { ...course, courseCode: 'NEW101' }), null);
    const history = addCourse(added, second, course);
    assert.equal(history.length, 2);
    assert.equal(history[0].semester, 1);
    assert.equal(history[1].semester, 2);
});

test('retake rules follow the admission year and count one attempt and its credits', () => {
    const entries = [attempt('D+', { ...second, catalogCredits: 2 }), attempt('D'), attempt('P', third)];
    assert.deepEqual(calculate(entries, third, 2566).cumulative, { credits: 2, value: 1.5, display: '1.50' });
    const history = [attempt('D+'), attempt('F', { ...second, catalogCredits: 2 }), attempt(null, third)];
    assert.deepEqual(calculate(history, third, 2566).cumulative, { credits: 3, value: 1.5, display: '1.50' });
    for (const admissionYear of [2559, 2561, 2565]) {
        assert.deepEqual(calculate(history, third, admissionYear).cumulative, { credits: 2, value: 0, display: '0.00' });
    }
    assert.equal(calculate(history, second, 2566).semester.value, 0);
    assert.equal(calculate(history, first, 2566).cumulative.value, 1.5);
    assert.equal(history.length, 3);
});

test('uncertain legacy retakes are estimates and pending results do not replace the latest completed legacy grade', () => {
    const entries = [attempt('C'), attempt('D', second), attempt('X', third)];
    assert.ok(calculate(entries, third, 2565).warnings.includes('legacyRetake'));
    assert.ok(calculate(entries, third, 2545).warnings.includes('olderPolicy'));
    assert.ok(calculate(entries, third, null).warnings.includes('admissionYear'));
    assert.equal(calculate(entries, third, 2565).cumulative.value, 1);
});

test('equal best grades with different credit counts use the latest attempt and flag the assumption', () => {
    const result = calculate([attempt('B'), attempt('B', { ...second, catalogCredits: 2 })], second, 2566);
    assert.deepEqual(result.cumulative, { credits: 2, value: 3, display: '3.00' });
    assert.ok(result.warnings.includes('retakeCreditTie'));
});

test('no selected grades or removing the last graded course produces the empty state', () => {
    const entries = [attempt('A'), attempt(null, { courseId: '102', courseCode: 'TEST102' })];
    assert.equal(calculate(entries, first, 2566).semester.value, 4);
    assert.deepEqual(calculate(entries.filter(entry => entry.courseId !== '101'), first, 2566).semester, {
        credits: 0, value: null, display: 'ยังไม่มีข้อมูล'
    });
    assert.equal(calculate([], first, 2566).cumulative.value, null);
});

test('missing catalog credits are excluded until manual credits are provided, with distinct provenance', () => {
    const entry = attempt('A', { catalogCredits: null });
    const missing = calculate([entry], first, 2566);
    assert.equal(missing.semester.value, null);
    assert.ok(missing.warnings.includes('missingCredits'));
    entry.manualCredits = 2.5;
    const filled = calculate([entry], first, 2566);
    assert.deepEqual(filled.semester, { credits: 2.5, value: 4, display: '4.00' });
    assert.ok(filled.warnings.includes('manualCredits'));
    assert.equal(entry.catalogCredits, null);
    assert.equal(calculate([attempt('A', { catalogCredits: 0 })], first, 2566).semester.value, null);
});

test('actual results feed the actual average and forecasts only fill empty or pending grades', () => {
    const entries = [attempt('C', { predictedGrade: 'A' }),
        attempt('I', { predictedGrade: 'A', courseId: '102', courseCode: 'TEST102' }),
        attempt(null, { predictedGrade: 'B', courseId: '103', courseCode: 'TEST103' })];
    const actual = calculate(entries, first, 2566);
    const projected = calculate(entries, first, 2566, true);
    assert.equal(actual.semester.value, 2);
    assert.equal(actual.semester.credits, 3);
    assert.equal(projected.semester.value, 3);
    assert.equal(projected.semester.credits, 9);
    assert.equal(projected.semesterUsesPrediction, true);
});

test('weighted example equals 3.0625 before display and the SUT 17/11 example truncates to 1.54', () => {
    const entries = [
        attempt('B+'),
        attempt('A', { courseId: '102', courseCode: 'TEST102', catalogCredits: 2 }),
        attempt('C', { courseId: '103', courseCode: 'TEST103' })
    ];
    assert.deepEqual(calculate(entries, first, 2566).semester, { credits: 8, value: 3.0625, display: '3.06' });
    const universityExample = [
        attempt('F', { catalogCredits: 4 }),
        attempt('D', { courseId: '102', courseCode: 'TEST102', catalogCredits: 1 }),
        attempt('B+', { courseId: '103', courseCode: 'TEST103', catalogCredits: 4 }),
        attempt('D', { courseId: '104', courseCode: 'TEST104', catalogCredits: 2 })
    ];
    assert.deepEqual(calculate(universityExample, first, 2566).semester, { credits: 11, value: 17 / 11, display: '1.54' });
});

test('validates grades, years, credits, same-term duplicates and owner fields before storage', () => {
    for (const patch of [
        { actualGrade: 'O+' }, { academicYear: 2026 }, { semester: 4 },
        { catalogCredits: 3.0001 }, { manualCredits: 2 }, { source: { provider: 'other' } }
    ]) assert.throws(() => validateSnapshot(snapshot([attempt('A', patch)])), { status: 400 });
    assert.throws(() => validateSnapshot(snapshot([attempt('A'), attempt('D', { courseId: '202' })])), { status: 400 });
    assert.throws(() => validateSnapshot({ ...snapshot(), userId: 'other' }), { status: 400 });
    assert.equal(validateSnapshot(snapshot([attempt('A'), attempt('D', second)])).entries.length, 2);
});

test('grade HTTP API saves and reloads an owner snapshot, rejects invalid auth and prevents cross-account reads and stale saves', async t => {
    const users = new Map([
        ['Bearer grade-a', { id: '00000000-0000-4000-a000-000000000001' }],
        ['Bearer grade-b', { id: '00000000-0000-4000-a000-000000000002' }],
        ['Bearer anonymous', { id: '00000000-0000-4000-a000-000000000003', is_anonymous: true }]
    ]);
    const stored = new Map();
    let rpcCount = 0;
    const reply = (status, body) => Response.json(body, { status });
    const storage = createGradeStorage({
        url: 'https://fixture.supabase.co',
        publicKey: 'sb_publishable_fixture',
        fetcher: async (url, options) => {
            assert.equal(url.origin, 'https://fixture.supabase.co');
            const user = users.get(options.headers.Authorization);
            if (url.pathname === '/auth/v1/user') return user ? reply(200, user) : reply(401, {});
            rpcCount++;
            assert.equal(options.headers.apikey, 'sb_publishable_fixture');
            assert.equal(url.search, '');
            const current = stored.get(user.id) || snapshot([]);
            if (url.pathname.endsWith('/read_grade_calculation')) return reply(200, current);
            assert.ok(url.pathname.endsWith('/write_grade_calculation'));
            const payload = JSON.parse(options.body);
            assert.deepEqual(Object.keys(payload), ['expected_revision', 'admission_year', 'course_entries']);
            if (payload.expected_revision !== current.revision) return reply(409, {});
            const revision = current.revision + 1;
            stored.set(user.id, { revision, admissionYear: payload.admission_year, entries: payload.course_entries });
            return reply(200, revision);
        }
    });
    const app = express();
    const handlers = createGradeHandlers(storage);
    app.use(express.json());
    app.get('/api/grades', handlers.read);
    app.put('/api/grades', handlers.write);
    const server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const call = (token, body, query = '') => fetch(`http://127.0.0.1:${server.address().port}/api/grades${query}`, {
        method: body === undefined ? 'GET' : 'PUT',
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    for (const token of ['', 'expired', 'anonymous']) assert.equal((await call(token)).status, 401);
    assert.equal(rpcCount, 0);
    assert.equal((await call('grade-b', { ...snapshot(), userId: users.get('Bearer grade-a').id })).status, 400);
    assert.equal(rpcCount, 0);
    const submitted = snapshot([attempt('C', { predictedGrade: 'A' }), attempt('B+', second)]);
    const saved = await call('grade-a', submitted);
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { status: 'success', revision: 1 });
    const loaded = await call('grade-a');
    assert.equal(loaded.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await loaded.json(), { status: 'success', ...submitted, revision: 1 });
    const other = await call('grade-b', undefined, `?userId=${users.get('Bearer grade-a').id}`);
    assert.deepEqual((await other.json()).entries, []);
    assert.equal((await call('grade-a', snapshot([]))).status, 409);
    assert.equal((await call('grade-b', snapshot([]))).status, 200);
    assert.equal((await call('grade-a', { ...submitted, revision: 1, entries: [submitted.entries[1]] })).status, 200);
    assert.deepEqual((await (await call('grade-a')).json()).entries, [submitted.entries[1]]);
});
