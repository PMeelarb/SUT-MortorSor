const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createExport, previewImport } = require('../scripts/academic-mirror-data');
const fixture = require('./fixtures/academic-mirror');
const { columns } = require('../scripts/academic-mirror-data');
const { readOracleAcademic } = require('../scripts/oracle-academic-export');

test('quarantines program course references with valid conditions and keeps bad condition references fatal', () => {
    const data = fixture();
    const missing = { ...data.EXP_COURSEINPROGRAM[0], COURSEID: '404' };
    data.EXP_COURSEINPROGRAM.push(missing, missing);
    const { report, normalized } = previewImport(createExport(data));
    assert.equal(report.valid, true);
    assert.equal(report.warnings.PROGRAM_COURSE_WITH_MISSING_CATALOG, 2);
    assert.deepEqual(report.program_courses_missing_catalog, [{ oracle_program_id: missing.PROGRAMID,
        oracle_condition_id: missing.CONDITIONID, oracle_course_id: '404', source_row_count: 2 }]);
    assert.ok(normalized.program_courses.every(row => row.oracle_course_id !== '404'));
    data.EXP_COURSEINPROGRAM.push({ ...missing, CONDITIONID: 'unknown' });
    assert.equal(previewImport(createExport(data)).report.errors.UNRESOLVED_PROGRAM_COURSE, 1);
});

test('exports fail closed when allowlisted text contains contact data or a credential marker', () => {
    const data = fixture();
    for (const value of ['fixture@example.invalid', 'password=fixture']) {
        data.EXP_PROGRAMSTRUCTURE[0].DESCRIPTION = value;
        assert.throws(() => createExport(data), /Potential contact or credential/);
    }
});

test('Oracle adapter uses a read-only transaction, selected sources and binds, and rolls back on failure', async () => {
    const scope = { programIds: ['100', '101'], fromYear: 2563, toYear: 2569 };
    const data = fixture();
    data.EXP_CLASS = data.EXP_CLASS.filter(row => row.LEVELID === '1');
    data.EXP_CLASSTIMETABLE = data.EXP_CLASSTIMETABLE.filter(row => row.CLASSID !== '114');
    let broken = false;
    const executed = [];
    let rollbacks = 0;
    const connection = {
        async execute(sql, binds) {
            executed.push({ sql, binds });
            if (sql === 'SET TRANSACTION READ ONLY') return {};
            if (sql.includes('NLS_SESSION_PARAMETERS')) return { rows: [{ VALUE: 'GREGORIAN' }] };
            if (sql.includes('ALL_TAB_COLUMNS')) return { rows: Object.entries({ ...columns,
                EXP_PROGRAM: [...columns.EXP_PROGRAM, 'LEVELID'] }).flatMap(([table, fields]) => fields.map(field => ({
                TABLE_NAME: table, COLUMN_NAME: field, DATA_TYPE: field.startsWith('EXAM') && field !== 'EXAMCODE' ? 'DATE'
                    : /^(FACULTYID|PROGRAMID|COURSEID|CLASSID|LEVELID|ACADYEAR|SEMESTER|STUDENTYEAR|WEEKDAY|TIMESLOT)/.test(field) && !broken ? 'NUMBER' : 'VARCHAR2'
            }))) };
            if (sql.includes('AS TEST_PROGRAM')) {
                assert.match(sql, /src.LEVELID = :undergraduateLevel/);
                assert.equal(binds.undergraduateLevel, 1);
                assert.match(binds.testName, /ทดสอบ/);
                return { rows: [{ PROGRAMID: '100', TEST_PROGRAM: 0 }, { PROGRAMID: '101', TEST_PROGRAM: 0 },
                    { PROGRAMID: '4', TEST_PROGRAM: 1 }] };
            }
            const [, name] = /FROM AVSREG\.(EXP_\w+) src/.exec(sql);
            assert.ok(!sql.includes('EXP_STUDENT'));
            if (name === 'EXP_CLASS') {
                assert.match(sql, /ACADYEAR BETWEEN :fromYear AND :toYear/);
                assert.deepEqual(binds, { p0: '100', p1: '101', fromYear: 2563, toYear: 2569 });
            }
            return { rows: data[name] };
        },
        async rollback() { rollbacks += 1; }
    };
    const explicit = await readOracleAcademic(connection, 4002, scope);
    const result = previewImport(createExport(explicit.rows, explicit.selection));
    assert.equal(executed[0].sql, 'SET TRANSACTION READ ONLY');
    assert.equal(result.report.valid, true);
    assert.deepEqual(result.report.offering_terms, { '2563/1': 1, '2569/2': 2, '2569/3': 1 });
    assert.equal(result.batch.source_metadata.mode, 'oracle');
    assert.equal(result.report.warnings.PLAN_WITH_MISSING_COURSE, 2);
    assert.equal(previewImport(createExport(data, { ...scope, fromYear: 2568 })).report.errors.OFFERING_SCOPE_MISMATCH, 1);
    const all = await readOracleAcademic(connection, 4002, { allUndergraduate: true, fromYear: 2563, toYear: 2569 });
    assert.deepEqual(all.selection.programIds, ['100', '101']);
    assert.equal(all.excludedTestPrograms, 1);
    assert.equal(previewImport(createExport(all.rows, all.selection)).report.valid, true);
    broken = true;
    await assert.rejects(readOracleAcademic(connection, 4002, scope), /Oracle key or term data type/);
    assert.equal(rollbacks, 3);
});

test('academic preview retains versions, terms, multiple sections and exact Oracle IDs', () => {
    const { batch, normalized, report } = previewImport(createExport(fixture()));
    assert.equal(report.valid, true);
    assert.equal(batch.source_metadata.mode, 'fixture');
    assert.equal(batch.source_metadata.source_timeslots.find(row => row.TIMESLOT === 145).TIMEOF, '12:00');
    assert.deepEqual(normalized.programs.map(program => program.curriculum_year), [2565, 2568]);
    assert.deepEqual(report.offering_terms, { '2563/1': 1, '2569/2': 2, '2569/3': 1 });
    assert.deepEqual(normalized.offerings.filter(row => row.semester === 2).map(row => row.section), ['1', '2']);
    assert.equal(normalized.offerings.find(row => row.oracle_class_id === '113').section, null);
    assert.equal(normalized.courses.find(row => row.oracle_course_id === '9007199254740993').credits, '3');
    assert.equal(report.warnings.REUSED_COURSE_CODE, 1);
    assert.equal(report.warnings.OUT_OF_SCOPE_CLASS, 1);
    assert.equal(normalized.exams[0].exam_date, '2026-11-30');
});

test('missing plan courses remain traceable without an invented catalog row', () => {
    const { normalized, report } = previewImport(createExport(fixture()));
    const orphan = normalized.study_plans.find(row => row.course_status === 'missing_course');
    assert.equal(orphan.oracle_course_id, null);
    assert.equal(orphan.source_course_id, '404');
    assert.equal(orphan.source_row_count, 2);
    assert.equal(report.warnings.PLAN_WITH_MISSING_COURSE, 2);
    assert.equal(report.duplicates_collapsed.study_plans, 1);
});

test('meeting end comes from the next slot and Oracle weekday comes from the dictionary', () => {
    const { normalized, report } = previewImport(createExport(fixture()));
    const meetings = normalized.meetings.filter(row => row.oracle_class_id === '111');
    const morning = meetings.find(row => row.source_slot_to === '144');
    assert.equal(meetings.length, 2);
    assert.equal(morning.iso_weekday, 7);
    assert.equal(morning.start_minute, 8 * 60);
    assert.equal(morning.end_minute, 12 * 60);
    assert.equal(morning.source_row_count, 2);
    assert.equal(report.duplicates_collapsed.meetings, 1);
    assert.equal(meetings.find(row => row.source_weekday === '2').iso_weekday, 1);
    const incomplete = normalized.meetings.find(row => row.oracle_class_id === '112');
    assert.equal(incomplete.timing_status, 'incomplete');
    assert.equal(incomplete.iso_weekday, null);
    assert.equal(incomplete.end_minute, null);
    assert.equal(report.warnings.OFFERING_WITHOUT_MEETINGS, 2);
});

test('inconsistent dictionaries block dry-run import and missing source slots stay unresolved', () => {
    const data = fixture();
    data.EXP_SYSTIMESLOT.find(row => row.TIMESLOT === 145).TIMEOF = '12:02';
    assert.equal(previewImport(createExport(data)).report.errors.UNEXPECTED_SLOT_INTERVAL, 2);
    data.EXP_SYSTIMESLOT = data.EXP_SYSTIMESLOT.filter(row => row.TIMESLOT !== 144);
    const { normalized } = previewImport(createExport(data));
    assert.equal(normalized.meetings.find(row => row.source_slot_to === '144').end_minute, null);
});

test('academic export has a repeatable digest and rejects extra fields, tables and tampering', () => {
    const data = fixture();
    const exportFile = createExport(data);
    data.EXP_COURSE.reverse();
    assert.equal(createExport(data).content_sha256, exportFile.content_sha256);
    exportFile.tables.EXP_COURSE[0].COURSECODE = 'BAD999';
    assert.throws(() => previewImport(exportFile), /checksum mismatch/);
    const withExtraColumn = fixture();
    withExtraColumn.EXP_COURSE[0].UNAPPROVED_FIELD = 'fixture';
    assert.throws(() => createExport(withExtraColumn), /Unexpected column set/);
    assert.throws(() => createExport({ ...fixture(), EXP_STUDENT: [] }), /Unexpected source table set/);
});

test('bad identity, duplicate keys and broken foreign keys fail the import preview', () => {
    const data = fixture();
    data.EXP_COURSE.push(data.EXP_COURSE[0]);
    data.EXP_FACULTY[0].FACULTYID = 1;
    data.EXP_CLASS[0].COURSEID = '404';
    data.EXP_CLASSTIMETABLE.push({ CLASSID: '123456', WEEKDAY: 1, TIMESLOTFROM: 97, TIMESLOTTO: 144 });
    const { report } = previewImport(createExport(data));
    assert.equal(report.valid, false);
    for (const code of ['INVALID_FACULTY_ID', 'DUPLICATE_COURSE_ID', 'INVALID_OFFERING', 'ORPHAN_MEETING']) {
        assert.equal(report.errors[code], 1);
    }
});

test('61 unresolved in-scope source rows survive grouping without manufactured courses', () => {
    const data = fixture();
    const known = data.EXP_STUDYPLAN.filter(row => row.COURSEID !== '404');
    const template = data.EXP_STUDYPLAN.find(row => row.COURSEID === '404');
    data.EXP_STUDYPLAN = [...known, ...Array.from({ length: 61 }, (_, index) => ({
        ...template, COURSEID: String(404 + (index % 16))
    }))];
    const { normalized, report } = previewImport(createExport(data));
    const unresolved = normalized.study_plans.filter(row => row.course_status === 'missing_course');
    assert.equal(report.valid, true);
    assert.equal(report.warnings.PLAN_WITH_MISSING_COURSE, 61);
    assert.equal(unresolved.reduce((count, row) => count + row.source_row_count, 0), 61);
    assert.ok(unresolved.every(row => row.oracle_course_id === null &&
        !normalized.courses.some(course => course.oracle_course_id === row.source_course_id)));
});

test('term zero classes and dependent details are outside scope and term zero plans require review', () => {
    const data = fixture();
    const classId = '111';
    data.EXP_CLASS.find(row => row.CLASSID === classId).SEMESTER = 0;
    const { normalized, report } = previewImport(createExport(data));
    assert.equal(report.valid, true);
    assert.equal(report.warnings.OUT_OF_SCOPE_CLASS, 2);
    for (const table of ['offerings', 'meetings', 'exams']) {
        assert.ok(normalized[table].every(row => row.oracle_class_id !== classId));
    }
    data.EXP_STUDYPLAN[0].SEMESTER = 0;
    const invalid = previewImport(createExport(data));
    assert.equal(invalid.report.valid, false);
    assert.equal(invalid.report.errors.INVALID_STUDY_PLAN, 1);
});
