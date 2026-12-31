const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ATTACK = `<img src=x onerror="steal()">'"`;

// A node that records every piece of HTML it is given.
class Node {
    constructor() { this.style = {}; this.children = []; this.listeners = {}; this.html = ''; this.value = ''; this.innerText = ''; this.options = [{}]; }
    set innerHTML(value) { this.html = value; }
    get innerHTML() { return this.html; }
    insertAdjacentHTML(_, value) { this.html += value; }
    get lastElementChild() { return this; }
    querySelector() { return this.button ||= new Node(); }
    querySelectorAll() { return this.buttons ||= [new Node(), new Node()]; }
    appendChild(child) { this.children.push(child); }
    addEventListener(type, listener) { this.listeners[type] = listener; }
}

function page(files, query) {
    const nodes = new Map();
    const node = key => nodes.get(key) || nodes.set(key, new Node()).get(key);
    const notices = [];
    const sandbox = {
        console: { error() {} }, selectedCoursesData: [{ id: 'a', code: 'NEW' }], selectedCourseIds: ['a'], scheduleCache: {},
        localStorage: { getItem: key => key === 'sut_student_id' ? 'U-ME' : null, setItem() {} },
        document: { addEventListener() {}, getElementById: node, querySelector: node, querySelectorAll: () => [], createElement: () => new Node(), body: new Node() },
        showAppNotice: text => notices.push(text), openModal() {}, closeModal() {}, supabaseClient: { from: query }
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    for (const file of ['config-state.js', 'utils.js', ...files]) {
        let source = fs.readFileSync(path.join(__dirname, '../../Frontend/js', file), 'utf8');
        // The page builds its own client; the test supplies one.
        if (file === 'config-state.js') source = source.slice(0, source.indexOf('// 1.'));
        vm.runInContext(source, sandbox, { filename: file });
    }
    sandbox.createPreviewModalIfNotExist = () => {};
    return { sandbox, node, notices };
}

// Chainable stand-in for a Supabase query. answer(table, operation, value) gives the result.
const queries = (answer, log = []) => table => {
    const call = { table, operation: 'select', value: null };
    const query = new Proxy({}, { get: (_, name) => {
        if (name === 'then') {
            return (resolve, reject) => {
                log.push(call);
                return Promise.resolve({ data: null, error: null, ...answer?.(call) }).then(resolve, reject);
            };
        }
        return value => {
            if (['insert', 'update', 'upsert', 'delete'].includes(name)) Object.assign(call, { operation: name, value });
            return query;
        };
    } });
    return query;
};

test('chat messages and shared timetables from other people are shown as text', () => {
    const { sandbox, node } = page(['community-core.js', 'community-rooms.js', 'schedule-sharing.js'], queries());
    const box = node('.chat-history');
    sandbox.renderSingleMessage({ sender_id: ATTACK, message: ATTACK });
    const courses = [{ code: ATTACK, name: ATTACK, day: ATTACK, start: 9.5, end: 12 }, { code: 'X1', name: "WOMEN'S HEALTH &quot;", no_time: true }, null, { code: 5 }];
    sandbox.renderSingleMessage({ sender_id: ATTACK, message: 'SYS_SHARE:' + JSON.stringify({ year: ATTACK, sem: ATTACK, courses }) });
    assert.equal(box.children.length, 2);
    box.children[1].button.listeners.click();
    const preview = node('preview-schedule-list').html;
    for (const html of [box.children[0].html, box.children[1].html, preview]) {
        assert.match(html, /&lt;img/i);
        assert.doesNotMatch(html, /<img/i);
    }
    // The name survives untouched, and rows that are not courses are dropped.
    assert.match(preview, /WOMEN&#39;S HEALTH &amp;quot;/);
    assert.match(preview, /09:30-12:00/);
    assert.equal(vm.runInContext('pendingImportCourses.length', sandbox), 2);
});

test('group names and join requests are shown as text', async () => {
    const { sandbox, node } = page(['community-core.js', 'community-rooms.js', 'community-members.js'], queries(({ table }) => ({
        data: table === 'chat_rooms' ? [{ id: 1, name: ATTACK, is_private: false }] : [{ room_id: 1, student_id: ATTACK }]
    })));
    sandbox.loadFriendsData = async () => {};
    await sandbox.loadChatRooms();
    sandbox.renderSearchResults([], [{ id: 1, name: ATTACK, is_private: true }]);
    vm.runInContext('currentChatRoomId = 1', sandbox);
    await sandbox.fetchJoinRequests();
    const search = node('search-community-results').children[1].children[0].html;
    for (const html of [node('room-list-container').html, search, node('list-join-requests').html]) {
        assert.match(html, /&lt;img/);
        assert.doesNotMatch(html, /<img/);
    }
});

test('choosing a private group creates a private group', async () => {
    for (const choice of ['private', 'public']) {
        const log = [];
        const { sandbox, node } = page(['community-core.js', 'community-rooms.js'], queries(() => ({ data: { id: 1 } }), log));
        sandbox.loadChatRooms = async () => {};
        node('new-group-name').value = 'กลุ่ม';
        node('new-group-type').value = choice;
        await sandbox.createNewGroup();
        assert.equal(log[0].value[0].is_private, choice === 'private');
    }
});

test('a failed save never removes the saved timetable', async () => {
    const log = [];
    let updated = [];
    let failing = '';
    const { sandbox, notices } = page(['schedule-storage.js'], queries(({ operation }) => operation === failing
        ? { error: { message: 'offline' } } : { data: operation === 'update' ? updated : null }, log));
    const run = async () => { log.length = 0; const ok = await sandbox.saveSchedule(); return [ok, ...log.map(call => call.operation)]; };
    assert.deepEqual(await run(), [true, 'update', 'insert']);
    updated = [{ student_id: 'U-ME' }];
    assert.deepEqual(await run(), [true, 'update']);
    failing = 'update';
    assert.deepEqual(await run(), [false, 'update']);
    assert.match(notices.at(-1), /offline/);
});

test('three and four digit times are read as hours and minutes', () => {
    const { sandbox } = page([], queries());
    assert.deepEqual(['930', '0930', '1645', '09:30'].map(value => vm.runInContext(`normalizeTime('${value}')`, sandbox)), ['09:30', '09:30', '16:45', '09:30']);
});

// ---- Timetable data must never be lost or land in the wrong term ----
const row = (id, code, day, start = 13, end = 16) => ({ id, code: `${code} (G.1)`, name: code, credits: 3, day, start, end, no_time: false });
const plain = value => JSON.parse(JSON.stringify(value));

// Page with a year tab, a semester label and saved timetables in `saved`.
function planner(saved, control = {}) {
    const writes = [];
    const from = () => {
        const filter = {};
        let operation = 'select';
        let value;
        const query = {
            select: () => query, maybeSingle: () => query,
            eq: (name, wanted) => { filter[name] = wanted; return query; },
            match: wanted => { Object.assign(filter, wanted); return query; },
            update: body => { operation = 'update'; value = body.course_ids; return query; },
            insert: ([body]) => { operation = 'insert'; Object.assign(filter, body); value = body.course_ids; return query; },
            then: async (resolve, reject) => {
                const key = `${filter.year_level}_${filter.semester}`;
                try {
                    if (operation === 'select') {
                        const found = saved[key];
                        await control.wait?.[key];
                        if (control.fail?.has(key)) return resolve({ data: null, error: { message: 'timeout' } });
                        return resolve({ data: found ? { course_ids: plain(found) } : null, error: null });
                    }
                    if (operation === 'update' && !saved[key]) return resolve({ data: [], error: null });
                    saved[key] = plain(value);
                    writes.push(key);
                    return resolve({ data: [{ student_id: 'U-ME' }], error: null });
                } catch (error) { reject(error); }
            }
        };
        return query;
    };
    const { sandbox, node, notices } = page(['schedule-storage.js', 'schedule-sharing.js', 'custom-course.js'], from);
    Object.assign(sandbox, { updateDatabaseTimetableAndCredits() {}, currentYearLevel: 1, currentSemester: 1, allCourses: [], masterCourses: [] });
    const open = (year, semester = 1) => {
        node('.year-tab.active').innerText = `ชั้นปี ${year}`;
        node('semester-text').innerText = `เทอมที่ ${semester}`;
        return sandbox.loadSchedule();
    };
    const shown = () => plain(vm.runInContext('selectedCoursesData', sandbox)).map(item => `${item.code} ${item.day}`);
    const importInto = async (rows, year, semester = 1) => {
        sandbox.importSharedSchedule(JSON.stringify(rows), year, semester);
        node('import-target-year').value = String(year);
        node('import-target-sem').value = String(semester);
        await sandbox.executeImportSharedSchedule();
    };
    return { sandbox, node, notices, writes, open, shown, importInto };
}

test('a timetable that failed to load is reported and cannot be overwritten', async () => {
    const saved = { '1_1': [row('a', 'DGT010110', 'อังคาร')] };
    const control = { fail: new Set(['1_1']) };
    const { sandbox, notices, writes, open, shown } = planner(saved, control);
    await open(1);
    assert.match(notices.at(-1), /ไม่สำเร็จ/);
    assert.equal(await sandbox.saveSchedule(), false);
    sandbox.cacheVisibleSchedule(1, 1);
    assert.equal(vm.runInContext("scheduleCache['1_1']", sandbox), undefined);
    assert.deepEqual(writes, []);
    assert.equal(saved['1_1'].length, 1);
    control.fail.clear();
    await open(1);
    assert.deepEqual(shown(), ['DGT010110 (G.1) อังคาร']);
    assert.equal(await sandbox.saveSchedule(), true);
});

test('a slow answer for the previous year never appears in the year now open', async () => {
    let release;
    const control = { wait: { '1_1': new Promise(resolve => { release = resolve; }) } };
    const { sandbox, open, shown } = planner({ '1_1': [row('a', 'DGT010110', 'อังคาร')] }, control);
    const slow = open(1);
    assert.equal(await sandbox.saveSchedule(), false); // still loading
    sandbox.cacheVisibleSchedule(1, 1);
    await open(2);
    release();
    await slow;
    assert.deepEqual(shown(), []);
    await open(1);
    assert.deepEqual(shown(), ['DGT010110 (G.1) อังคาร']);
});

test('importing keeps saved courses of the other term and every day of a course', async () => {
    const saved = { '2_1': [row('x', 'IST201006', 'พุธ', 9, 12)] };
    const { open, shown, importInto, notices } = planner(saved);
    await open(1);
    await importInto([row('a', 'DGT010110', 'อังคาร'), row('b', 'DGT010110', 'พุธ')], 2);
    assert.deepEqual(saved['2_1'].map(item => `${item.code} ${item.day}`),
        ['IST201006 (G.1) พุธ', 'DGT010110 (G.1) อังคาร', 'DGT010110 (G.1) พุธ']);
    assert.deepEqual(shown(), []);
    await open(2);
    assert.equal(shown().length, 3);
    // One clashing day keeps the whole course out.
    await importInto([row('c', 'CLASH0001', 'จันทร์'), row('d', 'CLASH0001', 'พุธ', 10, 11)], 2);
    assert.equal(saved['2_1'].length, 3);
    assert.match(notices.at(-1), /ไม่มีวิชาถูกนำเข้า/);
});

test('an import stops when the target term cannot be read', async () => {
    const saved = { '2_1': [row('x', 'IST201006', 'พุธ', 9, 12)] };
    const { open, importInto, writes, notices } = planner(saved, { fail: new Set(['2_1']) });
    await open(1);
    await importInto([row('a', 'DGT010110', 'อังคาร')], 2);
    assert.deepEqual(writes, []);
    assert.match(notices.at(-1), /ตารางเดิมยังไม่เปลี่ยน/);
});

test('a custom course keeps its minutes and credits and refuses an end before the start', async () => {
    const { sandbox, node, open, notices } = planner({});
    await open(1);
    vm.runInContext("masterCourses = [{ COURSECODE: 'DGT010310', COURSEUNIT: '4 (3-2-7)' }]", sandbox);
    const add = (code, start, end, credits = '') => {
        Object.entries({ 'custom-code': code, 'custom-name': 'x', 'custom-day': 'MON', 'custom-start': start, 'custom-end': end, 'custom-credits': credits })
            .forEach(([id, value]) => { node(id).value = value; });
        sandbox.addCustomCourseToTable();
        return plain(vm.runInContext('selectedCoursesData', sandbox)).map(c => [c.code, c.start, c.end, c.credits]);
    };
    assert.deepEqual(add('DGT01 0310', '09:30', '10:45'), [['DGT01 0310', 9.5, 10.75, 4]]);
    assert.equal(add('BAD1001', '15:00', '13:00').length, 1);
    assert.match(notices.at(-1), /เวลาสิ้นสุด/);
    assert.equal(add('CLASH1', '10:30', '12:00').length, 1);
    assert.deepEqual(add('FREE1001', '10:45', '12:00', '2')[1], ['FREE1001', 10.75, 12, 2]);
});

test('accepting a friend shows a name, and a refused unfriend is not reported as done', async () => {
    const friend = 'U-00000000000040008000000000000002';
    let remaining = [{ requester_id: friend }];
    const { sandbox, notices } = page(['community-core.js', 'community-rooms.js', 'community-members.js', 'friends.js'],
        queries(({ table, operation }) => ({ data: table === 'friendships' && operation === 'select' ? remaining : null })));
    Object.assign(sandbox, { loadFriendsData: async () => {}, loadChatRooms: async () => {}, backToChatFromProfile() {}, confirmAppAction: async () => true });
    sandbox.rememberStudentIds([{ student_id: friend, first_name: 'เพื่อน', last_name: 'ดี', reported_student_id: 'B6811111' }]);
    await sandbox.handleFriendRequest(friend, 'accepted');
    assert.match(notices.at(-1), /เพื่อน ดี \(B6811111\)/);
    vm.runInContext(`currentChatRoomId = 5; currentFriendIdInDM = '${friend}'`, sandbox);
    await sandbox.unfriendUser();
    assert.match(notices.at(-1), /ยังไม่ได้ลบ/);
    remaining = [];
    await sandbox.unfriendUser();
    assert.match(notices.at(-1), /เรียบร้อย/);
    assert.equal(vm.runInContext('currentChatRoomId', sandbox), null);
});

test('clicking one day of a course asks to remove every day of it', () => {
    const { sandbox, node } = page(['timetable.js'], queries());
    const clicks = [];
    const grid = node('timetable-grid');
    Object.defineProperty(grid, 'lastElementChild', { get: () => ({ addEventListener: (_, listener) => clicks.push(listener) }) });
    let removed;
    sandbox.formatCourseCodeDisplay = code => code;
    sandbox.confirmRemoveCourse = ids => { removed = ids; };
    sandbox.drawTimetableGrid([row('a', 'DGT010110', 'อังคาร'), row('b', 'DGT010110', 'พุธ'), row('c', 'DGT010310', 'ศุกร์')]);
    clicks[1]();
    assert.equal(removed, 'a,b');
});

test('the study year changes with the academic year, not on 1 January', () => {
    const { sandbox } = page(['initialization.js'], queries());
    const level = date => sandbox.studentYearLevel(2568, new Date(date));
    assert.deepEqual(['2026-12-31T05:00Z', '2027-01-01T05:00Z', '2027-05-31T16:59Z', '2027-05-31T17:00Z'].map(level), [2, 2, 2, 3]);
    assert.equal(sandbox.studentYearLevel(2570, new Date('2027-02-01T05:00Z')), 1);
});

// Anything a student can read must not say which systems or tables are behind the page.
test('no visible text names a data system, a table or a sync time', () => {
    const names = /oracle|supabase|mirror|groq|backend|EXP_[A-Z]|PGRST|ซิงก์|แหล่งข้อมูล|ฐานข้อมูล/i;
    const root = path.join(__dirname, '../..');
    const list = folder => fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap(entry =>
        entry.isDirectory() ? list(`${folder}/${entry.name}`) : entry.name.endsWith('.js') ? [`${folder}/${entry.name}`] : []);
    // Instructions to the model, startup logs and the schema check that is only logged.
    const internal = /console\.|คุณคือ SUT AI Advisor|ไม่เผยขั้นตอนภายใน|ห้ามบอกว่าระบบนี้ใช้|ระบบจะเรียบเรียงข้อเท็จจริง|ยังยืนยัน schema|withoutSourceNames|\.replace\(/;
    const found = [];
    for (const file of [...list('Frontend/js'), 'Frontend/auth.js', ...list('Backend/src'), 'Backend/server.js']) {
        fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).forEach((line, index) => {
            const code = line.replace(/^\s*\/\/.*|\s\/\/ .*/, '');
            if (internal.test(code)) return;
            const strings = code.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`[^`]*`/g) || [];
            if (strings.some(text => /[ก-๙]/.test(text) && names.test(text.replace(/\$\{[^}]*\}/g, '')))) found.push(`${file}:${index + 1}`);
        });
    }
    for (const file of ['Frontend/index.html', 'Frontend/auth.html']) {
        const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/<!--[\s\S]*?-->|<(script|style)[\s\S]*?<\/\1>|<[^>]*>/g, ' ');
        if (names.test(text)) found.push(file);
    }
    assert.deepEqual(found, []);
});

test('replies saved before the change lose the system names but keep the facts', () => {
    const { withoutSourceNames } = require('../../Frontend/js/academic-status');
    assert.equal(withoutSourceNames('แผนการเรียนตามหลักสูตร [oracle-plan]\n• DGT010110'), 'แผนการเรียนตามหลักสูตร\n• DGT010110');
    assert.equal(withoutSourceNames('โครงสร้างหลักสูตร ก (ปีหลักสูตร 2565) จาก Oracle มีดังนี้ครับ'), 'โครงสร้างหลักสูตร ก (ปีหลักสูตร 2565) มีดังนี้ครับ');
    assert.equal(withoutSourceNames('ใช้ข้อมูลเวลาเรียนย้อนหลังจาก Oracle ปีการศึกษา 2568'), 'ใช้ข้อมูลเวลาเรียนย้อนหลัง ปีการศึกษา 2568');
    assert.equal(withoutSourceNames('Oracle คือระบบจัดการฐานข้อมูล'), 'Oracle คือระบบจัดการฐานข้อมูล');
});
