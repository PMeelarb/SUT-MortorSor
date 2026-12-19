// Source selection and Supabase mirror wiring. Mock pools only: no network or database.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { academicSourceName, academicSourceMetadata, mirrorPoolConfig, createRepository } = require('../src/config/academicSource');
const { createMirrorRepository, named } = require('../src/repositories/mirrorRepository');
const { mockDatabase } = require('./fixtures/academic');

test('ACADEMIC_SOURCE defaults to Oracle and rejects unknown values', () => {
    assert.equal(academicSourceName({}), 'oracle');
    assert.equal(academicSourceName({ ACADEMIC_SOURCE: ' Supabase ' }), 'supabase');
    assert.throws(() => academicSourceName({ ACADEMIC_SOURCE: 'mysql' }), /oracle" or "supabase/);
    assert.deepEqual(academicSourceMetadata({}), { sourceSystem: 'ORACLE', originalSource: 'ORACLE' });
    assert.deepEqual(academicSourceMetadata({ ACADEMIC_SOURCE: 'supabase' }), { sourceSystem: 'SUPABASE', originalSource: 'ORACLE' });
    const repository = createRepository(mockDatabase(), {});
    assert.equal(repository.source.sourceSystem, 'ORACLE');
    for (const method of ['read', 'readCourse', 'readStructure', 'readTermCatalog', 'readTerms',
        'readCourseCatalog', 'readTimetable', 'searchCourses', 'readProgramNames']) {
        assert.equal(typeof repository[method], 'function', method);
    }
});

test('mirror connection settings verify TLS and ignore sslmode in the URL', () => {
    const config = mirrorPoolConfig({
        ACADEMIC_MIRROR_DATABASE_URL: 'postgresql://academic_mirror_backend.ref:p%40ss%3Aword@db.example.test:6543/postgres?sslmode=disable'
    });
    assert.equal(config.host, 'db.example.test');
    assert.equal(config.port, 6543);
    assert.equal(config.database, 'postgres');
    assert.equal(config.user, 'academic_mirror_backend.ref');
    assert.equal(config.password, 'p@ss:word');
    assert.equal(config.ssl.rejectUnauthorized, true);
    assert.equal(config.ssl.servername, 'db.example.test');
    assert.equal(config.connectionString, undefined);
    assert.throws(() => mirrorPoolConfig({}), /ACADEMIC_MIRROR_DATABASE_URL is required/);
    assert.throws(() => mirrorPoolConfig({ ACADEMIC_MIRROR_DATABASE_URL: 'not a url' }), /not a valid/);
    assert.throws(() => mirrorPoolConfig({ ACADEMIC_MIRROR_DATABASE_URL: 'postgresql://user@host/postgres' }), /user:password@host/);
});

test('named binds become positional parameters without touching casts', () => {
    assert.deepEqual(named('a = :x AND b = :y::int AND c = :x AND d::text = \'1:2\'', { x: 'X', y: 2, unused: 1 }),
        { text: 'a = $1 AND b = $2::int AND c = $1 AND d::text = \'1:2\'', values: ['X', 2] });
    assert.throws(() => named('a = :missing', {}), /:missing/);
});

function mockPool(respond) {
    const calls = { sql: [], released: [] };
    const client = {
        async query(input) {
            const text = typeof input === 'string' ? input : input.text;
            calls.sql.push(text);
            return respond(text, typeof input === 'string' ? [] : input.values);
        },
        release(destroy) { calls.released.push(Boolean(destroy)); }
    };
    return { calls, pool: { connect: async () => client } };
}

test('mirror reads run in one read-only transaction and report the snapshot time', async () => {
    const { pool, calls } = mockPool(text => {
        if (/published_snapshot/.test(text)) return { rows: [{ published_at: new Date('2026-12-14T07:42:15Z') }] };
        if (/GROUP BY o\.academic_year/.test(text)) return { rows: [{ ACADYEAR: 2569, SEMESTER: 1, CLASSES: 2014 }] };
        return { rows: [] };
    });
    const repository = createMirrorRepository(pool, { levelIds: [1] });
    assert.deepEqual(await repository.readTerms(), [{ academicYear: 2569, semester: 1, classes: 2014 }]);
    assert.equal(calls.sql[0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.equal(calls.sql.at(-1), 'COMMIT');
    assert.deepEqual(calls.released, [false]);
    assert.deepEqual(repository.source, { sourceSystem: 'SUPABASE', originalSource: 'ORACLE', lastSyncedAt: '2026-12-14T07:42:15.000Z' });
});

test('mirror reports a missing snapshot or connection as SOURCE_UNAVAILABLE and drops broken clients', async () => {
    const empty = mockPool(() => ({ rows: [] }));
    await assert.rejects(createMirrorRepository(empty.pool, { levelIds: [1] }).readTerms(),
        { code: 'SOURCE_UNAVAILABLE', status: 503 });
    assert.ok(empty.calls.sql.includes('ROLLBACK'));
    assert.deepEqual(empty.calls.released, [false]);

    const down = { connect: async () => { throw Object.assign(new Error('connect ECONNREFUSED secret-host'), { code: 'ECONNREFUSED' }); } };
    await assert.rejects(createMirrorRepository(down, { levelIds: [1] }).readTerms(),
        error => error.code === 'SOURCE_UNAVAILABLE' && !/secret-host/.test(error.message));

    const failing = mockPool(text => {
        if (/published_snapshot/.test(text)) return { rows: [{ published_at: new Date() }] };
        if (text.startsWith('SELECT') || text.includes('SELECT')) throw Object.assign(new Error('canceling statement'), { code: '57014' });
        return { rows: [] };
    });
    await assert.rejects(createMirrorRepository(failing.pool, { levelIds: [1] }).readTerms(), { code: '57014' });
    assert.deepEqual(failing.calls.released, [true]);
});

test('mirror refuses class levels that the undergraduate snapshot does not contain', () => {
    const { pool } = mockPool(() => ({ rows: [] }));
    assert.throws(() => createMirrorRepository(pool, { levelIds: [1, 4] }), /CLASS_LEVEL_IDS=1/);
    assert.throws(() => createMirrorRepository(pool, { levelIds: [2] }), /CLASS_LEVEL_IDS=1/);
});

test('a failed connection logs its code but never its message', async t => {
    const logged = [];
    t.mock.method(console, 'warn', (...parts) => logged.push(parts.join(' ')));
    const fail = error => ({ connect: async () => { throw error; } });
    const secret = 'password authentication failed for user secret-user';
    for (const error of [Object.assign(new Error(secret), { code: '28P01' }), new Error(secret)]) {
        await assert.rejects(createMirrorRepository(fail(error), { levelIds: [1] }).readTerms(), { code: 'SOURCE_UNAVAILABLE' });
    }
    const oracle = { oracledb: { getConnection: async () => { throw Object.assign(new Error(secret), { code: 'ORA-01017' }); } } };
    await assert.rejects(createRepository(oracle, {}).readCourseCatalog(), { code: 'SOURCE_UNAVAILABLE' });
    assert.deepEqual(logged, ['[academic-mirror] CONNECT_FAILED 28P01', '[academic-mirror] CONNECT_FAILED timeout/unknown', '[oracle] CONNECT_FAILED ORA-01017']);
});
