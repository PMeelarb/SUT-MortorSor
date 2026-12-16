const { createHash } = require('node:crypto');
const { DAYS, courseKey, dayName, timeMinutes } = require('../src/services/academicData');

// Only these source columns may enter the preview. Add a field only after metadata review.
const columns = {
    EXP_FACULTY: ['FACULTYID', 'FACULTYNAME'],
    EXP_PROGRAM: ['PROGRAMID', 'FACULTYID', 'PROGRAMNAME', 'PROGRAMYEAR'],
    EXP_COURSE: ['COURSEID', 'COURSECODE', 'COURSENAME', 'COURSENAMEENG', 'COURSEUNIT'],
    EXP_STUDYPLAN: ['PROGRAMID', 'COURSEID', 'STUDENTYEAR', 'SEMESTER'],
    EXP_PROGRAMSTRUCTURE: ['PROGRAMID', 'CONDITIONID', 'DESCRIPTION', 'DESCRIPTIONENG', 'CREDITTOTAL', 'CONDITIONTYPE'],
    EXP_COURSEINPROGRAM: ['PROGRAMID', 'CONDITIONID', 'COURSEID'],
    EXP_CLASS: ['CLASSID', 'COURSEID', 'ACADYEAR', 'SEMESTER', 'SECTION', 'LEVELID'],
    EXP_CLASSTIMETABLE: ['CLASSID', 'WEEKDAY', 'TIMESLOTFROM', 'TIMESLOTTO'],
    EXP_SYSTIMESLOT: ['TIMESLOT', 'TIMEOF'],
    EXP_SYSTIMEWEEK: ['WEEKDAY', 'WEEKCALLLONG'],
    EXP_CLASSEXAM: ['CLASSID', 'EXAMCODE', 'EXAMDATE', 'EXAMTIMEFROM', 'EXAMTIMETO']
};

const source = Object.freeze({
    mode: 'fixture', source_kind: 'oracle_exp', source_owner: 'AVSREG', scope: 'undergraduate',
    class_level_id: '1', contract_version: 1
});
const hash = value => createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
const size = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
const tuple = (...keys) => JSON.stringify(keys);
const clean = value => String(value ?? '').trim() || null;
const sensitiveText = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:password|api[_ -]?key|secret)\s*[:=]\s*\S+|\bsb_(?:secret|publishable)_[\w-]{12,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i;

// Preserve Oracle NUMBER IDs exactly. A future Oracle adapter must fetch IDs as text.
function id(value) {
    return typeof value === 'string' && /^(0|[1-9]\d*)$/.test(value) ? value : null;
}

function integer(value, min, max) {
    const raw = clean(value);
    if (!raw || !/^\d+$/.test(raw)) return null;
    const number = Number(raw);
    return number >= min && number <= max ? number : null;
}

function credits(value) {
    return /^(\d+(?:\.\d+)?)(?:\s*\([^)]*\))?$/.exec(clean(value) ?? '')?.[1] ?? null;
}

function objectWithKeys(record, keys) {
    return record && typeof record === 'object' && !Array.isArray(record)
        && Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key));
}

function canonicalTables(tables) {
    if (!objectWithKeys(tables, Object.keys(columns))) throw new Error('Unexpected source table set');
    return Object.fromEntries(Object.entries(columns).map(([table, fields]) => {
        if (!Array.isArray(tables[table])) throw new Error(`Missing row array for ${table}`);
        const rows = tables[table].map(row => {
            if (!objectWithKeys(row, fields)) throw new Error(`Unexpected column set in ${table}`);
            for (const field of fields) {
                const value = row[field];
                if (value !== null && typeof value !== 'string' && !Number.isSafeInteger(value)) {
                    throw new Error(`Unsupported value type in ${table}.${field}`);
                }
                if (typeof value === 'string' && sensitiveText.test(value)) {
                    throw new Error(`Potential contact or credential in ${table}.${field}; review the source`);
                }
            }
            return JSON.stringify(Object.fromEntries(fields.map(field => [field, row[field]])));
        });
        return [table, rows.sort().map(row => JSON.parse(row))];
    }));
}

function validOracleYears({ fromYear, toYear }) {
    return [fromYear, toYear].every(year => Number.isInteger(year) && year >= 2400 && year <= 2999) && fromYear <= toYear;
}

function oracleSource(scope) {
    if (!objectWithKeys(scope, ['programIds', 'fromYear', 'toYear'])
        || !Array.isArray(scope.programIds) || !scope.programIds.length || scope.programIds.length > 500
        || scope.programIds.some(value => !id(value) || value.length > 38)
        || new Set(scope.programIds).size !== scope.programIds.length
        || !validOracleYears(scope)) throw new Error('Invalid approved Oracle scope');
    return { ...source, mode: 'oracle', selection: { programIds: [...scope.programIds].sort(),
        fromYear: scope.fromYear, toYear: scope.toYear } };
}

function parseOracleScope(scope) {
    if (objectWithKeys(scope, ['allUndergraduate', 'fromYear', 'toYear']) && scope.allUndergraduate === true) {
        if (!validOracleYears(scope)) throw new Error('Invalid approved Oracle years');
        return scope;
    }
    return oracleSource(scope).selection;
}

function createExport(rows, scope) {
    const tables = canonicalTables(rows);
    const manifest = scope === undefined ? source : oracleSource(scope);
    return { source: manifest, extracted_at: new Date().toISOString(), content_sha256: hash([manifest, tables]), tables };
}

function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') || value.startsWith('0000')) return null;
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function checkedRange(start, end) {
    if (start === 1440) start = null;
    if (end === 0) end = null;
    return start !== null && end !== null && end <= start ? [null, null] : [start, end];
}

function previewImport(file) {
    const manifest = file?.source?.mode === 'oracle' ? oracleSource(file.source.selection) : source;
    if (!objectWithKeys(file, ['source', 'extracted_at', 'content_sha256', 'tables'])
        || !objectWithKeys(file.source, Object.keys(manifest))
        || Object.keys(manifest).some(key => JSON.stringify(file.source[key]) !== JSON.stringify(manifest[key]))
        || typeof file.extracted_at !== 'string' || !Number.isFinite(Date.parse(file.extracted_at))) {
        throw new Error('Invalid preview contract or source scope');
    }
    const tables = canonicalTables(file.tables);
    if (hash([manifest, tables]) !== file.content_sha256) throw new Error('Export checksum mismatch');

    const errors = {};
    const warnings = {};
    const bump = (issues, code) => { issues[code] = (issues[code] ?? 0) + 1; };
    const insert = (index, key, value, label, group = false) => {
        if (!index.has(key)) index.set(key, value);
        else if (group) index.get(key).source_row_count += 1;
        else bump(errors, `DUPLICATE_${label}`);
    };

    if (manifest.selection) {
        const { programIds, fromYear, toYear } = manifest.selection;
        const selected = new Set(tables.EXP_PROGRAM.map(row => row.PROGRAMID));
        if (selected.size !== programIds.length || programIds.some(value => !selected.has(value))) {
            bump(errors, 'PROGRAM_SCOPE_MISMATCH');
        }
        if (tables.EXP_CLASS.some(row => integer(row.ACADYEAR, fromYear, toYear) === null ||
            id(row.LEVELID) !== manifest.class_level_id || !integer(row.SEMESTER, 1, 3))) {
            bump(errors, 'OFFERING_SCOPE_MISMATCH');
        }
    }

    const faculties = new Map();
    for (const row of tables.EXP_FACULTY) {
        const oracle_faculty_id = id(row.FACULTYID);
        if (!oracle_faculty_id) { bump(errors, 'INVALID_FACULTY_ID'); continue; }
        const name = clean(row.FACULTYNAME);
        if (!name) bump(warnings, 'MISSING_FACULTY_NAME');
        insert(faculties, oracle_faculty_id, { oracle_faculty_id, name }, 'FACULTY_ID');
    }

    const programs = new Map();
    for (const row of tables.EXP_PROGRAM) {
        const oracle_program_id = id(row.PROGRAMID);
        const oracle_faculty_id = id(row.FACULTYID);
        if (!oracle_program_id || !faculties.has(oracle_faculty_id)) { bump(errors, 'INVALID_PROGRAM_OR_FACULTY'); continue; }
        const name = clean(row.PROGRAMNAME);
        const curriculum_year = integer(row.PROGRAMYEAR, 2400, 2999);
        if (!name || curriculum_year === null) bump(warnings, 'INCOMPLETE_PROGRAM');
        insert(programs, oracle_program_id, { oracle_program_id, oracle_faculty_id, name, curriculum_year }, 'PROGRAM_ID');
    }

    const courses = new Map();
    const courseCodes = new Set();
    for (const row of tables.EXP_COURSE) {
        const oracle_course_id = id(row.COURSEID);
        if (!oracle_course_id) { bump(errors, 'INVALID_COURSE_ID'); continue; }
        const course = {
            oracle_course_id, code: courseKey(row.COURSECODE) || null, name_th: clean(row.COURSENAME),
            name_en: clean(row.COURSENAMEENG), source_course_unit: clean(row.COURSEUNIT), credits: credits(row.COURSEUNIT)
        };
        if (!course.code || !course.name_th || course.credits === null) bump(warnings, 'INCOMPLETE_COURSE');
        if (course.code && courseCodes.has(course.code)) bump(warnings, 'REUSED_COURSE_CODE');
        if (course.code) courseCodes.add(course.code);
        insert(courses, oracle_course_id, course, 'COURSE_ID');
    }

    const study_plans = new Map();
    for (const row of tables.EXP_STUDYPLAN) {
        const oracle_program_id = id(row.PROGRAMID);
        const source_course_id = id(row.COURSEID);
        const year_level = integer(row.STUDENTYEAR, 1, 32767);
        const semester = integer(row.SEMESTER, 1, 3);
        if (!programs.has(oracle_program_id) || !source_course_id || !year_level || !semester) {
            bump(errors, 'INVALID_STUDY_PLAN');
            continue;
        }
        const course = courses.get(source_course_id);
        const course_status = !course ? 'missing_course'
            : !course.code || !course.name_th || course.credits === null ? 'incomplete_course' : 'resolved';
        if (course_status === 'missing_course') bump(warnings, 'PLAN_WITH_MISSING_COURSE');
        const key = tuple(oracle_program_id, year_level, semester, source_course_id);
        insert(study_plans, key, { oracle_program_id, year_level, semester, source_course_id,
            oracle_course_id: course?.oracle_course_id ?? null, course_status, source_row_count: 1 }, 'STUDY_PLAN', true);
    }

    const curriculum_conditions = new Map();
    for (const row of tables.EXP_PROGRAMSTRUCTURE) {
        const oracle_program_id = id(row.PROGRAMID);
        const oracle_condition_id = clean(row.CONDITIONID);
        if (!programs.has(oracle_program_id) || !oracle_condition_id) { bump(errors, 'INVALID_CONDITION'); continue; }
        const key = tuple(oracle_program_id, oracle_condition_id);
        insert(curriculum_conditions, key, { oracle_program_id, oracle_condition_id,
            description_th: clean(row.DESCRIPTION), description_en: clean(row.DESCRIPTIONENG),
            credit_total: credits(row.CREDITTOTAL), condition_type: clean(row.CONDITIONTYPE) }, 'CONDITION');
    }

    const program_courses = new Map();
    const programCoursesMissingCatalog = new Map();
    for (const row of tables.EXP_COURSEINPROGRAM) {
        const oracle_program_id = id(row.PROGRAMID);
        const oracle_condition_id = clean(row.CONDITIONID);
        const oracle_course_id = id(row.COURSEID);
        if (!curriculum_conditions.has(tuple(oracle_program_id, oracle_condition_id)) || !oracle_course_id) {
            bump(errors, 'UNRESOLVED_PROGRAM_COURSE');
            continue;
        }
        const key = tuple(oracle_program_id, oracle_condition_id, oracle_course_id);
        const missingCourse = !courses.has(oracle_course_id);
        if (missingCourse) bump(warnings, 'PROGRAM_COURSE_WITH_MISSING_CATALOG');
        // Keep source references for review while leaving the required course FK intact.
        insert(missingCourse ? programCoursesMissingCatalog : program_courses, key, { oracle_program_id, oracle_condition_id, oracle_course_id,
            source_row_count: 1 }, 'PROGRAM_COURSE', true);
    }

    const offerings = new Map();
    const excludedClassIds = new Set();
    const classIds = new Set();
    const coverage = new Map();
    for (const row of tables.EXP_CLASS) {
        const oracle_class_id = id(row.CLASSID);
        if (!oracle_class_id || classIds.has(oracle_class_id)) { bump(errors, 'INVALID_OR_DUPLICATE_CLASS_ID'); continue; }
        classIds.add(oracle_class_id);
        const oracle_level_id = id(row.LEVELID);
        if (!oracle_level_id) { bump(errors, 'UNKNOWN_CLASS_LEVEL'); continue; }
        if (oracle_level_id !== source.class_level_id || clean(row.SEMESTER) === '0') {
            excludedClassIds.add(oracle_class_id);
            bump(warnings, 'OUT_OF_SCOPE_CLASS');
            continue;
        }
        const oracle_course_id = id(row.COURSEID);
        const academic_year = integer(row.ACADYEAR, 2400, 2999);
        const semester = integer(row.SEMESTER, 1, 3);
        if (!courses.has(oracle_course_id) || !academic_year || !semester) { bump(errors, 'INVALID_OFFERING'); continue; }
        const section = clean(row.SECTION);
        if (!section) bump(warnings, 'MISSING_SECTION');
        offerings.set(oracle_class_id, { oracle_class_id, oracle_course_id, academic_year, semester, section, oracle_level_id });
        const term = `${academic_year}/${semester}`;
        coverage.set(term, (coverage.get(term) ?? 0) + 1);
    }

    const slots = new Map();
    for (const row of tables.EXP_SYSTIMESLOT) {
        const key = integer(row.TIMESLOT, 1, Number.MAX_SAFE_INTEGER);
        const time = timeMinutes(row.TIMEOF);
        if (!key || time === null) { bump(errors, 'INVALID_SLOT_DICTIONARY_ROW'); continue; }
        insert(slots, key, time, 'SLOT');
    }
    for (const [key, minutes] of slots) {
        if (slots.has(key + 1) && slots.get(key + 1) - minutes !== 5) {
            bump(errors, 'UNEXPECTED_SLOT_INTERVAL');
        }
    }
    const weekdays = new Map();
    const mappedDays = new Set();
    for (const row of tables.EXP_SYSTIMEWEEK) {
        const key = clean(row.WEEKDAY);
        const day = dayName(row.WEEKCALLLONG);
        if (!key || !day || mappedDays.has(day)) { bump(errors, 'INVALID_WEEKDAY_DICTIONARY_ROW'); continue; }
        mappedDays.add(day);
        insert(weekdays, key, DAYS.indexOf(day) + 1, 'WEEKDAY');
    }
    if (!slots.size || !weekdays.size) bump(errors, 'MISSING_DICTIONARY');

    const meetings = new Map();
    const classesWithMeetings = new Set();
    for (const row of tables.EXP_CLASSTIMETABLE) {
        const oracle_class_id = id(row.CLASSID);
        if (excludedClassIds.has(oracle_class_id)) continue;
        if (!offerings.has(oracle_class_id)) { bump(errors, 'ORPHAN_MEETING'); continue; }
        const source_weekday = clean(row.WEEKDAY);
        const source_slot_from = clean(row.TIMESLOTFROM);
        const source_slot_to = clean(row.TIMESLOTTO);
        const iso_weekday = weekdays.get(source_weekday) ?? null;
        const from = integer(source_slot_from, 1, Number.MAX_SAFE_INTEGER);
        const to = integer(source_slot_to, 1, Number.MAX_SAFE_INTEGER - 1);
        const [start_minute, end_minute] = checkedRange(slots.get(from) ?? null,
            slots.has(to) ? slots.get(to + 1) ?? null : null);
        const validOrder = from !== null && to !== null && from <= to;
        const verified = validOrder && iso_weekday !== null && start_minute !== null && end_minute !== null;
        if (!verified) bump(warnings, 'INCOMPLETE_MEETING');
        const source_row_sha256 = hash([source_weekday, source_slot_from, source_slot_to]);
        insert(meetings, tuple(oracle_class_id, source_row_sha256), { oracle_class_id, source_row_sha256,
            source_weekday, source_slot_from, source_slot_to, iso_weekday,
            start_minute: validOrder ? start_minute : null, end_minute: validOrder ? end_minute : null,
            timing_status: verified ? 'verified' : 'incomplete', source_row_count: 1 }, 'MEETING', true);
        classesWithMeetings.add(oracle_class_id);
    }
    for (const classId of offerings.keys()) if (!classesWithMeetings.has(classId)) bump(warnings, 'OFFERING_WITHOUT_MEETINGS');

    const exams = new Map();
    for (const row of tables.EXP_CLASSEXAM) {
        const oracle_class_id = id(row.CLASSID);
        if (excludedClassIds.has(oracle_class_id) || !['M', 'F'].includes(row.EXAMCODE)) continue;
        if (!offerings.has(oracle_class_id)) { bump(errors, 'ORPHAN_EXAM'); continue; }
        const exam_code = row.EXAMCODE;
        const exam_date = validDate(row.EXAMDATE);
        const [start_minute, end_minute] = checkedRange(timeMinutes(row.EXAMTIMEFROM), timeMinutes(row.EXAMTIMETO));
        const verified = exam_date !== null && start_minute !== null && end_minute !== null;
        if (!verified) bump(warnings, 'INCOMPLETE_EXAM');
        const source_row_sha256 = hash([exam_code, row.EXAMDATE, row.EXAMTIMEFROM, row.EXAMTIMETO]);
        insert(exams, tuple(oracle_class_id, source_row_sha256), { oracle_class_id, source_row_sha256,
            exam_code, exam_date, start_minute, end_minute, timing_status: verified ? 'verified' : 'incomplete',
            source_row_count: 1 }, 'EXAM', true);
    }

    const core = { faculties, programs, courses, study_plans, offerings };
    for (const [table, index] of Object.entries(core)) if (!index.size) bump(errors, `EMPTY_${table.toUpperCase()}`);
    const data = { ...core, curriculum_conditions, program_courses, meetings, exams };
    const normalized = Object.fromEntries(Object.entries(data).map(([name, index]) => [name, [...index.values()]]));
    const duplicates = Object.fromEntries(Object.entries(normalized).filter(([, rows]) => rows.some(row => row.source_row_count > 1))
        .map(([name, rows]) => [name, rows.reduce((count, row) => count + row.source_row_count - 1, 0)]));
    const report = {
        content_sha256: file.content_sha256, valid: Object.keys(errors).length === 0,
        source_rows: Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.length])),
        staged_rows: Object.fromEntries(Object.entries(normalized).map(([name, rows]) => [name, rows.length])),
        compact_json_bytes: size(normalized), offering_terms: Object.fromEntries([...coverage].sort()),
        duplicates_collapsed: duplicates, warnings, errors,
        ...(programCoursesMissingCatalog.size ? { program_courses_missing_catalog: [...programCoursesMissingCatalog.values()] } : {})
    };
    const batch = {
        source_kind: source.source_kind, source_owner: source.source_owner, scope: source.scope,
        content_sha256: file.content_sha256, extracted_at: file.extracted_at,
        source_metadata: {
            mode: manifest.mode, contract_version: manifest.contract_version, class_level_id: manifest.class_level_id,
            ...(manifest.selection ? { selection: manifest.selection } : {}),
            source_columns: columns, source_weekdays: tables.EXP_SYSTIMEWEEK, source_timeslots: tables.EXP_SYSTIMESLOT
        },
        audit_summary: report
    };
    return { batch, normalized, report };
}

module.exports = { columns, oracleSource, parseOracleScope, createExport, previewImport };
