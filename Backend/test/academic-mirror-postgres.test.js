const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { basename, dirname, join, resolve } = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');

// Never accepts a database URL. Run with PostgreSQL 15+ binaries on PATH or set
// ACADEMIC_MIRROR_TEST_PG_BIN to the bin directory of a local installation.
const binDir = process.env.ACADEMIC_MIRROR_TEST_PG_BIN;
const executable = name => binDir ? resolve(binDir, name + (process.platform === 'win32' ? '.exe' : '')) : name;
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
const run = (name, args, env = cleanEnv) => spawnSync(executable(name), args, { env, encoding: 'utf8', timeout: 45000 });
const missingBinaries = ['postgres', 'initdb', 'pg_ctl', 'psql'].filter(name => run(name, ['--version']).status !== 0);

async function freeLoopbackPort() {
    const server = createServer();
    await new Promise((accept, reject) => server.once('error', reject).listen(0, '127.0.0.1', accept));
    const { port } = server.address();
    await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()));
    return port;
}

test('academic migration, RLS, snapshot visibility and role grants in a new PostgreSQL cluster', {
    skip: missingBinaries.length ? `local PostgreSQL binaries unavailable (${missingBinaries.join(', ')})` : false
}, async t => {
    const port = await freeLoopbackPort();
    const base = realpathSync(tmpdir());
    const root = mkdtempSync(join(base, 'mortorsor-pg-'));
    const data = join(root, 'data');
    const log = join(root, 'server.log');
    const adminPassword = randomBytes(24).toString('hex');
    const runtimePassword = randomBytes(24).toString('hex');
    const passwordFile = join(root, 'init-password');
    const migration = resolve(__dirname, '../academic-mirror/001_academic_mirror.sql');
    const fixture = resolve(__dirname, 'academic-mirror-postgres.sql');
    const migrator = 'academic_mirror_test_migrator';
    const backend = 'academic_mirror_test_backend';
    const psql = (args, user = 'postgres', password = adminPassword) => run('psql', [
        '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
        '-h', '127.0.0.1', '-p', String(port), '-U', user, '-d', 'postgres', ...args
    ], { ...cleanEnv, PGPASSWORD: password, PGCONNECT_TIMEOUT: '5' });
    const success = result => {
        const diagnostics = (result.stderr || '').replaceAll(adminPassword, '[test credential]').replaceAll(runtimePassword, '[test credential]');
        assert.equal(result.status, 0, diagnostics || result.error?.message);
        return result.stdout.trim();
    };
    const failsWith = (result, code) => {
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, new RegExp(`\\b${code}\\b`));
    };
    const apply = () => psql(['-c', `set role ${migrator}`, '-f', migration]);
    const assertMigrationRolledBack = () => {
        assert.equal(success(psql(['-c', `select to_regnamespace('academic') is null and not exists
            (select from pg_catalog.pg_roles where rolname = 'academic_mirror_reader')`])), 't');
    };
    let startAttempted = false;
    let directChild;
    let directClosed;
    let directError;

    try {
        writeFileSync(passwordFile, `${adminPassword}\n`, { flag: 'wx', mode: 0o600 });
        success(run('initdb', ['-D', data, '-U', 'postgres', '--no-locale', '--encoding=UTF8',
            '--auth=scram-sha-256', `--pwfile=${passwordFile}`]));
        rmSync(passwordFile);
        startAttempted = true;
        const serverArgs = ['-h', '127.0.0.1', '-p', String(port), '-c', 'unix_socket_directories='];
        const started = run('pg_ctl', ['-D', data, '-l', log, '-w', '-t', '20', '-o', serverArgs.join(' '), 'start']);
        if (process.platform === 'win32' && started.status !== 0 && /could not create restricted token: error code 87/i.test(started.stderr)) {
            // Windows hosts with a restricted process token can fail in pg_ctl before it starts postgres.
            // postgres checks that its account is unprivileged and inherits the current process restrictions.
            const logFd = openSync(log, 'a');
            try {
                directChild = spawn(executable('postgres'), ['-D', data, ...serverArgs], {
                    env: cleanEnv, stdio: ['ignore', logFd, logFd], windowsHide: true
                });
                directClosed = new Promise(resolve => directChild.once('close', () => resolve(true)));
                directChild.once('error', error => { directError = error; });
            } finally {
                closeSync(logFd);
            }
            const deadline = Date.now() + 20000;
            let listening = false;
            while (!directError && directChild.exitCode === null && Date.now() < deadline) {
                if (run('pg_ctl', ['-D', data, 'status']).status === 0 && psql(['-c', 'select 1']).status === 0) {
                    listening = true;
                    break;
                }
                await delay(200);
            }
            assert.ok(listening, directError?.message || readFileSync(log, 'utf8'));
        } else {
            success(started);
        }

        assert.equal(realpathSync(success(psql(['-c', 'show data_directory']))), realpathSync(data));
        t.diagnostic(`Scratch server version: ${success(psql(['-c', 'show server_version']))}`);

        success(psql(['-c', `create role ${migrator} nologin createrole; grant create on database postgres to ${migrator}`]));
        // Missing API roles make the first run fail after it creates the schema and group.
        failsWith(apply(), '42704');
        assertMigrationRolledBack();

        success(psql(['-c', `create role anon nologin; create role authenticated nologin;
            create role service_role nologin bypassrls; create role academic_mirror_test_guest nologin;
            create role ${backend} login inherit nobypassrls password '${runtimePassword}'`]));
        success(psql(['-c', `create role academic_test_default_reader nologin;
            grant academic_test_default_reader to authenticated;
            create table public.academic_outside_fixture (id int primary key);
            insert into public.academic_outside_fixture values (42);
            grant select on public.academic_outside_fixture to anon;
            set role ${migrator};
            alter default privileges grant select on tables to academic_test_default_reader`]));
        const inheritedGrant = apply();
        failsWith(inheritedGrant, '42501');
        assert.match(inheritedGrant.stderr, /Unexpected effective privilege on academic for role authenticated/);
        assertMigrationRolledBack();
        success(psql(['-c', `set role ${migrator};
            alter default privileges revoke select on tables from academic_test_default_reader`]));

        success(apply());
        failsWith(apply(), '42P06');
        assert.equal(success(psql(['-c', 'set role anon; select id from public.academic_outside_fixture'])), '42');
        success(psql(['-c', `grant academic_mirror_reader to ${backend}`]));
        success(psql(['-f', fixture]));
        assert.equal(success(psql(['-c', 'select count(*) from academic.import_batches'])), '0');
        assert.equal(success(psql(['-c', 'select count(*) from academic.published_snapshot'], backend, runtimePassword)), '0');
        failsWith(psql(['-c', 'select * from academic.import_batches'], backend, runtimePassword), '42501');
        failsWith(psql(['-c', 'select * from academic.courses'], backend, runtimePassword), '42501');
        failsWith(psql(['-c', 'update academic.published_snapshot set extracted_at = now()'], backend, runtimePassword), '42501');

        await t.test('mock SQL seeds, verifies, publishes and cleans up only its own snapshot', () => {
            const mockSql = name => psql(['-c', `set role ${migrator}`, '-f', resolve(__dirname, '../academic-mirror/mock', name)]);
            const execute = sql => success(psql(['-c', sql]));
            const mockId = `(select id from academic.import_batches where source_owner = 'MORTORSOR_TEST_ONLY')`;

            success(mockSql('01_seed.sql'));
            failsWith(mockSql('01_seed.sql'), '23505');
            assert.match(success(mockSql('02_verify_staged.sql')), /\|staged\|.*\|t$/);
            assert.equal(success(psql(['-c', 'select count(*) from academic.published_courses'], backend, runtimePassword)), '0');
            failsWith(psql(['-c', `insert into academic.courses (batch_id, oracle_course_id) values (${mockId}, '930001')`]), '23505');
            failsWith(psql(['-c', `insert into academic.offerings (batch_id, oracle_class_id, oracle_course_id, academic_year, semester, oracle_level_id)
                values (${mockId}, '999991', '930099', 2569, 1, '1')`]), '23503');

            execute(`insert into academic.import_batches (source_kind, source_owner, scope, content_sha256, source_metadata, audit_summary, extracted_at, status, published_at)
                values ('oracle_exp', 'UNRELATED_FIXTURE', 'undergraduate', repeat('f', 64), '{}', '{}', now(), 'published', now());
                insert into academic.courses (batch_id, oracle_course_id, code)
                select id, '930001', 'UNRELATED' from academic.import_batches where source_owner = 'UNRELATED_FIXTURE'`);
            const conflictingPublish = mockSql('03_publish.sql');
            failsWith(conflictingPublish, 'P0001');
            assert.match(conflictingPublish.stderr, /A snapshot is already published/);
            assert.equal(execute('select code from academic.published_courses'), 'UNRELATED');
            assert.equal(execute(`select status from academic.import_batches where id = ${mockId}`), 'staged');
            execute("update academic.import_batches set status = 'archived' where source_owner = 'UNRELATED_FIXTURE'");
            success(mockSql('03_publish.sql'));
            assert.match(success(mockSql('04_verify_published.sql')), /TEST-MIRROR101[^\r\n]*\r?\n[^\r\n]*TEST-MIRROR102/);
            assert.equal(success(psql(['-c', 'select count(*) from academic.published_meetings'], backend, runtimePassword)), '3');

            execute(`insert into academic.courses (batch_id, oracle_course_id, code) values (${mockId}, '999992', 'EXTRA-TEST')`);
            failsWith(mockSql('05_cleanup.sql'), '23503');
            assert.equal(execute('select count(*) from academic.published_meetings'), '3');
            assert.equal(execute(`select count(*) from academic.courses where batch_id = ${mockId}`), '3');
            execute(`delete from academic.courses where batch_id = ${mockId} and oracle_course_id = '999992'`);
            assert.equal(success(mockSql('05_cleanup.sql')), 't');
            assert.equal(success(mockSql('05_cleanup.sql')), 't');
            assert.equal(execute('select count(*) from academic.published_snapshot'), '0');
            assert.equal(execute("select concat(b.status, ':', c.code) from academic.import_batches b join academic.courses c on c.batch_id = b.id"), 'archived:UNRELATED');
        });
        await t.test('dry-run staging artifact loads validated data without publishing or duplicating it', () => {
            const { createExport, previewImport } = require('../scripts/academic-mirror-data');
            const { buildStageSql, buildVerifySql } = require('../scripts/academic-mirror-stage');
            const data = require('./fixtures/academic-mirror')();
            data.EXP_COURSEINPROGRAM.push({ ...data.EXP_COURSEINPROGRAM[0], COURSEID: '404' });
            const preview = previewImport(createExport(data));
            const stage = join(root, 'phase3-stage.sql');
            const verify = join(root, 'phase3-verify.sql');
            writeFileSync(stage, buildStageSql(preview), 'utf8');
            writeFileSync(verify, buildVerifySql(preview), 'utf8');
            const applyStage = () => psql(['-c', `set role ${migrator}`, '-f', stage]);
            const check = () => psql(['-c', `set role ${migrator}`, '-f', verify]);
            success(applyStage());
            failsWith(applyStage(), '23505');
            assert.equal(success(psql(['-c', 'select status from academic.import_batches where source_owner = \'AVSREG\''])), 'staged');
            assert.equal(success(psql(['-c', "select sum(source_row_count) from academic.study_plans where course_status = 'missing_course'"])), '2');
            assert.equal(success(psql(['-c', 'select count(*) from academic.published_snapshot'])), '0');
            assert.match(success(check()), /\|staged\|[0-9a-f]{64}\|t$/);
            assert.equal(success(psql(['-c', "select jsonb_array_length(audit_summary->'program_courses_missing_catalog') from academic.import_batches where source_owner = 'AVSREG'"])), '1');
            success(psql(['-c', "update academic.import_batches set status = 'published', published_at = now() where source_owner = 'AVSREG'"]));
            assert.match(success(check()), /\|published\|[0-9a-f]{64}\|t$/);
            success(psql(['-c', "update academic.study_plans set source_row_count = 99 where course_status = 'missing_course'"]));
            failsWith(check(), 'P0001');
        });
        await t.test('mirror repository reads the published fixture through the runtime role', async () => {
            // Runs the Backend's real SQL against the snapshot published above (fixtures/academic-mirror.js).
            const { Pool } = require('pg');
            const { createMirrorRepository } = require('../src/repositories/mirrorRepository');
            const pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: backend,
                password: runtimePassword, max: 2, ssl: false });
            try {
                const repository = createMirrorRepository(pool, { levelIds: [1] });
                const context = { faculty: 'สำนักวิชาจำลอง', major: 'หลักสูตรจำลอง', curriculumYear: 2568,
                    academicYear: 2569, yearLevel: 1, semester: 2 };

                assert.deepEqual(await repository.readTerms(), [
                    { academicYear: 2563, semester: 1, classes: 1 },
                    { academicYear: 2569, semester: 2, classes: 2 },
                    { academicYear: 2569, semester: 3, classes: 1 }
                ]);
                assert.equal(repository.source.sourceSystem, 'SUPABASE');
                assert.equal(repository.source.originalSource, 'ORACLE');
                assert.match(repository.source.lastSyncedAt, /^\d{4}-\d{2}-\d{2}T/);

                const catalog = await repository.readTermCatalog(context, { mode: 'actual' });
                assert.equal(catalog.status, 'found');
                assert.deepEqual(catalog.program, { name: 'หลักสูตรจำลอง', curriculumYear: 2568, programId: '101' });
                assert.equal(catalog.term.published, true);
                assert.equal(catalog.courses.length, 1);
                const [course] = catalog.courses;
                assert.equal(course.courseCode, 'DEM100');
                assert.equal(course.category, 'major');
                assert.equal(course.status, 'offered');
                assert.deepEqual(course.sections.map(section => [section.classId, section.section, section.actionable]),
                    [['111', '1', true], ['112', '2', false]]);
                // Oracle weekday 1 = อาทิตย์; the meeting ends at the start of slot TIMESLOTTO + 1.
                assert.deepEqual(course.sections[0].meetings, [
                    { day: 'อาทิตย์', start: '08:00', end: '12:00' }, { day: 'จันทร์', start: '11:55', end: '12:05' }]);
                assert.deepEqual(course.sections[1].meetings, [{ day: null, start: '08:00', end: null }]);
                assert.equal(catalog.metadata.sourceSystem, 'SUPABASE');
                assert.equal(catalog.metadata.targetDataStatus, 'VERIFIED_CURRENT');

                // Unpublished target term: real sections of the nearest earlier year, labelled as references.
                const simulated = await repository.readTermCatalog({ ...context, academicYear: 2570 }, { mode: 'simulate' });
                assert.equal(simulated.term.published, false);
                const reference = simulated.courses.find(item => item.courseCode === 'DEM100');
                assert.equal(reference.status, 'reference');
                assert.deepEqual(reference.sections.map(section => [section.classId, section.reference,
                    section.sourceAcademicYear, section.sourceSemester, section.academicYear]),
                [['111', true, 2569, 2, 2570], ['112', true, 2569, 2, 2570]]);
                assert.equal(reference.sections[0].metadata.dataStatus, 'HISTORICAL_REFERENCE');

                const plan = await repository.read({ ...context, semester: 3 }, { source: { mode: 'actual' } });
                assert.equal(plan.status, 'plan_partial');
                assert.equal(plan.unresolvedPlanRows, 99);
                assert.deepEqual(plan.plan, [{ courseCode: 'DEM100', courseName: 'วิชาจำลอง', credits: 3 }]);
                assert.deepEqual(plan.courseStatus, { DEM100: 'incomplete' });
                assert.ok(plan.sources.some(source => source.id === 'oracle-plan'));

                const ambiguous = await repository.read({ ...context, curriculumYear: null });
                assert.equal(ambiguous.status, 'ambiguous_program');
                assert.deepEqual(ambiguous.curriculumYears, [2565, 2568]);
                assert.deepEqual(ambiguous.programChoices, [
                    { name: 'หลักสูตรจำลอง', curriculumYear: 2565 }, { name: 'หลักสูตรจำลอง', curriculumYear: 2568 }]);

                const structure = await repository.readStructure(context);
                assert.deepEqual(structure.conditions, [{ id: '1.', description: 'กลุ่มวิชาจำลอง', credits: 3, type: '', courseCount: 1 }]);

                const timetable = await repository.readTimetable({ academicYear: 2569, semester: 2 });
                const sunday = timetable.find(row => row.CLASSID === 111 && row.DAY_NAME === 'อาทิตย์');
                assert.deepEqual(sunday, { COURSECODE: 'DEM100', COURSENAME: 'วิชาจำลอง', COURSEUNIT: '3(3-0-6)',
                    CLASSID: 111, SECTION: 1, DAY_NAME: 'อาทิตย์', START_TIME: '08:00', END_TIME: '12:00',
                    MID_DATE: '30/11/2026', MID_START: '09:00', MID_END: '11:00', FIN_DATE: null, FIN_START: null, FIN_END: null });
                assert.equal(timetable.length, 3);

                const courses = await repository.readCourseCatalog({ withMetadata: true });
                assert.deepEqual(courses.map(row => [row.COURSEID, row.COURSECODE, row.CATALOG_CREDITS]),
                    [['20', 'DEM100', 3], ['9007199254740993', 'DEM100', 3]]);
                assert.deepEqual(await repository.searchCourses('dem'), [
                    { COURSECODE: 'DEM100', COURSENAME: 'วิชาจำลอง' }, { COURSECODE: 'DEM100', COURSENAME: 'วิชาจำลองรุ่นเก่า' }]);
                assert.deepEqual((await repository.readProgramNames()).sort((a, b) => a.PROGRAMYEAR - b.PROGRAMYEAR), [
                    { FACULTYNAME: 'สำนักวิชาจำลอง', PROGRAMNAME: 'หลักสูตรจำลอง', PROGRAMYEAR: 2565 },
                    { FACULTYNAME: 'สำนักวิชาจำลอง', PROGRAMNAME: 'หลักสูตรจำลอง', PROGRAMYEAR: 2568 }]);
            } finally {
                await pool.end();
            }
        });
    } finally {
        // Remove only the private cluster created above, and only after it stops.
        if (startAttempted) {
            const status = run('pg_ctl', ['-D', data, 'status']);
            if (status.status === 0) {
                success(run('pg_ctl', ['-D', data, '-m', 'fast', '-w', '-t', '20', 'stop']));
            } else {
                assert.equal(status.status, 3, 'Could not confirm that the scratch cluster stopped');
                if (directChild && !directError && directChild.exitCode === null && !directChild.signalCode) directChild.kill();
            }
        }
        if (directClosed) assert.ok(await Promise.race([directClosed, delay(5000, false, { ref: false })]),
            'The scratch postgres process has not exited');
        if (realpathSync(root) === root && dirname(root) === base && basename(root).startsWith('mortorsor-pg-')) {
            rmSync(root, { recursive: true, force: true, maxRetries: 3 });
        }
    }
});
