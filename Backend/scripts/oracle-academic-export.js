const { columns, oracleSource, parseOracleScope } = require('./academic-mirror-data');

// The allowlist matches the audited AVSREG mapping, not arbitrary schemas or SQL.
const table = name => `AVSREG.${name}`;
const numeric = new Set(['FACULTYID', 'PROGRAMID', 'COURSEID', 'CLASSID', 'ACADYEAR', 'SEMESTER',
    'STUDENTYEAR', 'LEVELID', 'WEEKDAY', 'TIMESLOT', 'TIMESLOTFROM', 'TIMESLOTTO']);
const examDates = new Set(['EXAMDATE', 'EXAMTIMEFROM', 'EXAMTIMETO']);
const rowLimit = 200000;

function projection(field, type) {
    const column = `src.${field}`;
    if (numeric.has(field) && type !== 'NUMBER') throw new Error('Unexpected Oracle key or term data type');
    if (/^DATE$|^TIMESTAMP(?:\(\d+\))?$/.test(type) && (examDates.has(field) || field === 'TIMEOF')) {
        return `TO_CHAR(${column}, '${field === 'EXAMDATE' ? 'YYYY-MM-DD' : 'HH24:MI'}') AS ${field}`;
    }
    if (examDates.has(field)) throw new Error('Unexpected Oracle exam date data type');
    if (type === 'NUMBER') return `TO_CHAR(${column}, 'TM9', 'NLS_NUMERIC_CHARACTERS=''.,''') AS ${field}`;
    if (/^(CHAR|NCHAR|VARCHAR2|NVARCHAR2)$/.test(type)) return `${column} AS ${field}`;
    throw new Error('Missing or unsupported Oracle source column type');
}

function buildExportFilters(selection) {
    const programBinds = Object.fromEntries(selection.programIds.map((id, index) => [`p${index}`, id]));
    const ids = Object.keys(programBinds).map(key => `TO_NUMBER(:${key})`).join(', ');
    const inPrograms = alias => `${alias}.PROGRAMID IN (${ids})`;
    const inCourses = alias => `(${alias}.COURSEID IN (SELECT sp.COURSEID FROM ${table('EXP_STUDYPLAN')} sp WHERE ${inPrograms('sp')})
        OR ${alias}.COURSEID IN (SELECT cp.COURSEID FROM ${table('EXP_COURSEINPROGRAM')} cp WHERE ${inPrograms('cp')}))`;
    const inClasses = alias => `${inCourses(alias)} AND ${alias}.LEVELID = 1 AND ${alias}.SEMESTER BETWEEN 1 AND 3
        AND ${alias}.ACADYEAR BETWEEN :fromYear AND :toYear`;
    const hasClass = `EXISTS (SELECT 1 FROM ${table('EXP_CLASS')} cl WHERE cl.CLASSID = src.CLASSID AND ${inClasses('cl')})`;
    const filters = {
        EXP_FACULTY: `src.FACULTYID IN (SELECT pr.FACULTYID FROM ${table('EXP_PROGRAM')} pr WHERE ${inPrograms('pr')})`,
        EXP_PROGRAM: inPrograms('src'), EXP_STUDYPLAN: inPrograms('src'), EXP_PROGRAMSTRUCTURE: inPrograms('src'),
        EXP_COURSEINPROGRAM: inPrograms('src'), EXP_COURSE: inCourses('src'), EXP_CLASS: inClasses('src'),
        EXP_CLASSTIMETABLE: hasClass, EXP_CLASSEXAM: `${hasClass} AND src.EXAMCODE IN ('M','F')`
    };
    return { programBinds, filters };
}

async function readOracleAcademic(connection, outFormat, approvedScope) {
    const scope = parseOracleScope(approvedScope);
    const execute = (sql, binds = {}) => connection.execute(sql, binds, { outFormat, maxRows: rowLimit + 1 });
    await execute('SET TRANSACTION READ ONLY');
    try {
        const calendar = await execute("SELECT VALUE FROM NLS_SESSION_PARAMETERS WHERE PARAMETER = 'NLS_CALENDAR'");
        if (calendar.rows[0]?.VALUE !== 'GREGORIAN') throw new Error('Oracle session calendar must be Gregorian');
        const names = Object.keys(columns).map(name => `'${name}'`).join(', ');
        const metadata = await execute(`SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE FROM ALL_TAB_COLUMNS
            WHERE OWNER = 'AVSREG' AND TABLE_NAME IN (${names})`);
        const types = new Map(metadata.rows.map(row => [`${row.TABLE_NAME}.${row.COLUMN_NAME}`, row.DATA_TYPE]));
        const projections = Object.fromEntries(Object.entries(columns).map(([name, fields]) => [name,
            fields.map(field => projection(field, types.get(`${name}.${field}`))).join(', ')]));
        let selection = scope;
        let excludedTestPrograms = 0;
        if (scope.allUndergraduate) {
            if (types.get('EXP_PROGRAM.LEVELID') !== 'NUMBER') throw new Error('Unexpected Oracle program level data type');
            const { rows: candidates } = await execute(`SELECT ${projection('PROGRAMID', 'NUMBER')},
                CASE WHEN REGEXP_LIKE(src.PROGRAMNAME, :testName, 'i') THEN 1 ELSE 0 END AS TEST_PROGRAM
                FROM ${table('EXP_PROGRAM')} src WHERE src.LEVELID = :undergraduateLevel`,
            { undergraduateLevel: 1, testName: 'ทดสอบ|(^|[^[:alnum:]])test([^[:alnum:]]|$)' });
            if (candidates.length > rowLimit) throw new Error('Oracle export row limit exceeded');
            const programIds = candidates.filter(row => row.TEST_PROGRAM === 0).map(row => row.PROGRAMID);
            excludedTestPrograms = candidates.length - programIds.length;
            selection = oracleSource({ programIds, fromYear: scope.fromYear, toYear: scope.toYear }).selection;
        }
        const { programBinds, filters } = buildExportFilters(selection);
        const rows = {};
        for (const [name, fields] of Object.entries(projections)) {
            const filter = filters[name];
            const binds = filter ? { ...programBinds } : {};
            if (filter?.includes(':fromYear')) Object.assign(binds, { fromYear: selection.fromYear, toYear: selection.toYear });
            const result = await execute(`SELECT ${fields} FROM ${table(name)} src${filter ? ` WHERE ${filter}` : ''}`, binds);
            if (result.rows.length > rowLimit) throw new Error('Oracle export row limit exceeded');
            rows[name] = result.rows;
        }
        return { rows, selection, excludedTestPrograms };
    } finally {
        await connection.rollback();
    }
}

module.exports = { readOracleAcademic };
