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
