// Reads the published Oracle snapshot on Supabase (schema academic, published_* views only).
// Same methods and result shapes as academicRepository. Queries alias columns to the
// Oracle names so the shared shaping helpers stay the single source of behaviour.
const { AdvisorError, DAYS, creditValue, courseKey, academicMetadata, offeringMetadata,
    logConnectFailure, MIRROR_SOURCE } = require('../services/academicData');
const { classLevelIds } = require('../config/academic');
const { normalizeSource, shapeOfferings, courseFromRow, courseOfferingStatus, categoryOf, compareConditions,
    conditionParts, programInfo, programChoices, MAX_PLAN_ROWS, MAX_OFFERING_ROWS, MAX_TERM_CATALOG_ROWS, MAX_CATALOG_ROWS,
    MAX_STRUCTURE_ROWS, MAX_PROGRAM_COURSES } = require('./academicRepository');

// Turns :name binds into $n parameters. Every name must have a value, so a typo
// fails loudly instead of sending a literal. "::type" casts are left alone.
function named(text, binds) {
    const values = [];
    const positions = new Map();
    const sql = text.replace(/(?<![:\w]):([A-Za-z_]\w*)/g, (match, name) => {
        if (!Object.hasOwn(binds, name)) throw new Error(`Missing bind value for :${name}`);
        if (!positions.has(name)) {
            values.push(binds[name]);
            positions.set(name, values.length);
        }
        return `$${positions.get(name)}`;
    });
    return { text: sql, values };
}

// Minutes after midnight to HH:MI (1440 becomes 24:00, which timeMinutes accepts).
const clock = expression => `CASE WHEN ${expression} IS NULL THEN NULL ELSE
    lpad((${expression} / 60)::text, 2, '0') || ':' || lpad((${expression} % 60)::text, 2, '0') END`;
// iso_weekday was imported as DAYS.indexOf(day) + 1 (1 = จันทร์).
const mirrorDay = value => DAYS[Number(value) - 1] ?? null;
const level = alias => `${alias}.oracle_level_id = ANY(:levels::text[])`;
const rawMeetingExists = alias => `EXISTS (SELECT 1 FROM academic.published_meetings hm
    WHERE hm.batch_id = ${alias}.batch_id AND hm.oracle_class_id = ${alias}.oracle_class_id
      AND hm.source_weekday IS NOT NULL AND hm.source_slot_from IS NOT NULL AND hm.source_slot_to IS NOT NULL)`;
// Oracle IDs are text in the mirror; Oracle returned NUMBER for these columns.
const sourceNumber = value => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);

const label = text => `Supabase mirror ของ Oracle ${text}`;
// IDs stay the same as the Oracle repository: the frontend keys features on them.
const catalogSource = { id: 'oracle-catalog', label: label('EXP_COURSE') };
const planSource = { id: 'oracle-plan', label: label('EXP_PROGRAM / EXP_STUDYPLAN / EXP_COURSE') };
const structureSource = { id: 'oracle-structure', label: label('EXP_PROGRAMSTRUCTURE / EXP_COURSEINPROGRAM') };
const offeringSource = (offerings = []) => {
    const sources = [...new Set(offerings.filter(group => group.reference)
        .map(group => `${group.sourceAcademicYear}/${group.sourceSemester}`))];
    return { id: 'oracle-offerings', label: label('EXP_CLASS / EXP_CLASSTIMETABLE')
        + (sources.length ? ` (เวลาอ้างอิงจาก ${sources.join(', ')})` : '') };
};

// The 9999 placeholder program has no curriculum year in the mirror; keep it null, not 0.
const mirrorProgramInfo = row => ({ ...programInfo(row), curriculumYear: row.PROGRAMYEAR == null ? null : Number(row.PROGRAMYEAR) });

function createMirrorRepository(pool, { levelIds = classLevelIds() } = {}) {
    const levels = levelIds.map(String);
    // The snapshot was exported with EXP_CLASS.LEVELID = 1 only. Other levels are not there.
    if (levels.length !== 1 || levels[0] !== '1') {
        throw new Error('The Supabase academic mirror holds CLASS_LEVEL_IDS=1 (undergraduate) only');
    }
    let lastSource = MIRROR_SOURCE;

    // One read-only, repeatable-read transaction per call: every query sees the same snapshot.
    async function withSnapshot(work) {
        let client;
        try {
            client = await pool.connect();
        } catch (error) {
            logConnectFailure('academic-mirror', error);
            throw new AdvisorError('SOURCE_UNAVAILABLE', 'เชื่อมต่อแหล่งข้อมูลการเรียนไม่ได้ กรุณาลองใหม่', 503);
        }
        let failed = false;
        try {
            await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            const snapshot = await client.query('SELECT published_at FROM academic.published_snapshot');
            if (snapshot.rows.length !== 1) {
                throw new AdvisorError('SOURCE_UNAVAILABLE', 'ยังไม่มีสำเนาข้อมูลการเรียนที่เผยแพร่บน Supabase หรือพบมากกว่าหนึ่งชุด', 503);
            }
            const source = Object.freeze({ ...MIRROR_SOURCE, lastSyncedAt: new Date(snapshot.rows[0].published_at).toISOString() });
            lastSource = source;
            const query = async (text, binds = {}) => (await client.query(named(text, { levels, ...binds }))).rows;
            const result = await work({ query, source });
            await client.query('COMMIT');
            return result;
        } catch (error) {
            // A driver or SQL error may leave the connection unusable: drop it instead of reusing it.
            failed = !(error instanceof AdvisorError);
            await client.query('ROLLBACK').catch(() => { failed = true; });
            throw error;
        } finally {
            client.release(failed);
        }
    }

    async function findProgram(db, context) {
        const rows = await db.query(String.raw`
            SELECT p.oracle_program_id AS "PROGRAMID", p.name AS "PROGRAMNAME",
                   p.curriculum_year AS "PROGRAMYEAR", f.name AS "FACULTYNAME"
            FROM academic.published_programs p
            JOIN academic.published_faculties f ON f.batch_id = p.batch_id AND f.oracle_faculty_id = p.oracle_faculty_id
            WHERE lower(btrim(regexp_replace(regexp_replace(btrim(f.name), '^สำนักวิชา\s*', ''), '\s+', ' ', 'g')))
                  = lower(btrim(regexp_replace(regexp_replace(btrim(:faculty), '^สำนักวิชา\s*', ''), '\s+', ' ', 'g')))
              AND (lower(btrim(regexp_replace(p.name, '\s+', ' ', 'g'))) = lower(btrim(regexp_replace(:major, '\s+', ' ', 'g')))
                   OR lower(btrim(regexp_replace(regexp_replace(p.name, '-\s*[0-9]{4}.*$', ''), '\s+', ' ', 'g')))
                      = lower(btrim(regexp_replace(:major, '\s+', ' ', 'g'))))
              AND (:curriculumYear::int IS NULL OR p.curriculum_year = :curriculumYear::int)
            ORDER BY p.curriculum_year, p.oracle_program_id::numeric
            LIMIT 21`, {
            faculty: context.faculty ?? null, major: context.major ?? null, curriculumYear: context.curriculumYear ?? null
        });
        if (rows.length === 1) return { program: rows[0] };
        return {
            program: null, status: rows.length ? 'ambiguous_program' : 'program_not_found',
            curriculumYears: [...new Set(rows.map(row => Number(row.PROGRAMYEAR)))].filter(year => Number.isInteger(year) && year > 0),
            programChoices: programChoices(rows)
        };
    }

    async function readOfferings(db, context, scope, term, limit = MAX_OFFERING_ROWS) {
        const rows = await db.query(`
            SELECT c.code AS "COURSECODE", c.name_th AS "COURSENAME", c.name_en AS "COURSENAMEENG",
                   c.source_course_unit AS "COURSEUNIT", o.oracle_class_id AS "CLASSID", o.section AS "SECTION",
                   o.academic_year AS "SOURCE_YEAR", o.semester AS "SOURCE_SEMESTER",
                   m.iso_weekday AS "WEEKDAY", ${clock('m.start_minute')} AS "START_TIME", ${clock('m.end_minute')} AS "END_TIME"
            FROM academic.published_courses c
            JOIN academic.published_offerings o ON o.batch_id = c.batch_id AND o.oracle_course_id = c.oracle_course_id
            LEFT JOIN academic.published_meetings m ON m.batch_id = o.batch_id AND m.oracle_class_id = o.oracle_class_id
            WHERE ${term.sql}
              AND ${level('o')}
              AND ${scope.filter}
            ORDER BY c.code COLLATE "C", o.oracle_class_id::numeric, m.source_weekday::numeric, m.source_slot_from::numeric
            LIMIT ${limit + 1}`, { ...term.binds, ...scope.binds });
        if (rows.length > limit) {
            throw new AdvisorError('RESULT_LIMIT', 'ผลค้นกลุ่มเรียนมีจำนวนมาก กรุณาระบุขอบเขตให้แคบลง');
        }
        return shapeOfferings(rows, context, term, mirrorDay, db.source);
    }

    const actualTerm = context => ({ historical: false, sql: 'o.academic_year = :academicYear AND o.semester = :semester',
        binds: { academicYear: context.academicYear, semester: context.semester } });

    // Same priorities as the Oracle repository: the user's source term, otherwise the
    // nearest earlier year of the same semester that has meeting rows.
    function historicalTerm(context, source) {
        const semester = source.sourceSemester ?? context.semester;
        if (source.sourceAcademicYear) {
            return { historical: true, sql: 'o.academic_year = :sourceYear AND o.semester = :sourceSemester',
                binds: { sourceYear: source.sourceAcademicYear, sourceSemester: semester } };
        }
        // Find each course's year once. A subquery tied to each offering row reread
        // all meetings thousands of times and hit statement_timeout on real data.
        return { historical: true, sql: `o.semester = :sourceSemester
              AND (o.batch_id, o.oracle_course_id, o.academic_year) IN (
                SELECT h.batch_id, h.oracle_course_id, max(h.academic_year) FROM academic.published_offerings h
                WHERE h.semester = :sourceSemester AND h.academic_year < :beforeYear
                  AND ${level('h')} AND ${rawMeetingExists('h')}
                GROUP BY h.batch_id, h.oracle_course_id)`,
            binds: { sourceSemester: semester, beforeYear: context.academicYear } };
    }

    async function termPublished(db, context) {
        const rows = await db.query(`
            SELECT EXISTS (SELECT 1 FROM academic.published_offerings o
                WHERE o.academic_year = :academicYear AND o.semester = :semester AND ${level('o')}) AS "PUBLISHED"`,
        { academicYear: context.academicYear, semester: context.semester });
        return rows[0]?.PUBLISHED === true;
    }

    async function readTermOfferings(db, context, scope, source, limit = MAX_OFFERING_ROWS) {
        const options = normalizeSource(source);
        const published = await termPublished(db, context);
        const term = { academicYear: context.academicYear, semester: context.semester, published, ...options };
        const actual = published ? await readOfferings(db, context, scope, actualTerm(context), limit) : [];
        if (options.mode === 'actual') return { term, offerings: actual };
        const covered = new Set(actual.filter(group => group.actionable).map(group => group.courseCode));
        const historical = (await readOfferings(db, context, scope, historicalTerm(context, options), limit))
            .filter(group => !covered.has(group.courseCode));
        return { term, offerings: [...actual, ...historical] };
    }

    async function readAlternativeTerms(db, scope, codes, term) {
        if (!codes.length) return {};
        const rows = await db.query(`
            SELECT c.code AS "COURSECODE", max(h.academic_year * 10 + h.semester) AS "LATEST_TERM"
            FROM academic.published_courses c
            JOIN academic.published_offerings h ON h.batch_id = c.batch_id AND h.oracle_course_id = c.oracle_course_id
            WHERE ${scope.filter} AND h.semester BETWEEN 1 AND 3 AND ${level('h')}
              AND (h.academic_year < :targetYear OR (h.academic_year = :targetYear AND h.semester < :targetSemester))
              AND ${rawMeetingExists('h')}
            GROUP BY c.code`, { ...scope.binds, targetYear: term.academicYear, targetSemester: term.semester });
        const wanted = new Set(codes);
        return Object.fromEntries(rows.map(row => [courseKey(row.COURSECODE), Number(row.LATEST_TERM)])
            .filter(([code, value]) => wanted.has(code) && Number.isInteger(value) && value > 0)
            .map(([code, value]) => [code, { academicYear: Math.floor(value / 10), semester: value % 10 }]));
    }

    async function termEvidence(db, scope, termOfferings, plan) {
        if (!termOfferings) return {};
        const courseStatus = courseOfferingStatus(plan, termOfferings.offerings, termOfferings.term);
        const missing = Object.keys(courseStatus).filter(code => ['not_offered', 'unpublished'].includes(courseStatus[code]));
        const alternativeTerms = termOfferings.term.mode === 'simulate'
            ? await readAlternativeTerms(db, scope, missing, termOfferings.term) : {};
        return { term: termOfferings.term, courseStatus, alternativeTerms,
            metadata: offeringMetadata(db.source, termOfferings.term, { offerings: termOfferings.offerings,
                found: plan.length > 0, published: termOfferings.term.published }) };
    }

    async function readCoursePlacement(db, context, courseId) {
        const found = await findProgram(db, context);
        if (!found.program) return { programFound: false, conditions: [] };
        const rows = await db.query(`
            SELECT ps.oracle_condition_id AS "CONDITIONID", ps.description_th AS "DESCRIPTION",
                   hd.description_th AS "HEADING_DESCRIPTION"
            FROM academic.published_program_courses cip
            JOIN academic.published_curriculum_conditions ps ON ps.batch_id = cip.batch_id
                 AND ps.oracle_program_id = cip.oracle_program_id AND ps.oracle_condition_id = cip.oracle_condition_id
            LEFT JOIN academic.published_curriculum_conditions hd ON hd.batch_id = cip.batch_id
                 AND hd.oracle_program_id = cip.oracle_program_id
                 AND hd.oracle_condition_id = substring(cip.oracle_condition_id from '^[0-9]+') || '.'
            WHERE cip.oracle_program_id = :programId AND cip.oracle_course_id = :courseId
            ORDER BY ps.oracle_condition_id COLLATE "C"
            LIMIT 5`, { programId: found.program.PROGRAMID, courseId: String(courseId) });
        const text = value => String(value ?? '').trim();
        return {
            programFound: true, program: mirrorProgramInfo(found.program),
            conditions: rows.map(row => ({ id: text(row.CONDITIONID), description: text(row.DESCRIPTION),
                heading: text(row.HEADING_DESCRIPTION) })).filter(item => item.description)
        };
    }

    function read(context, { includeOfferings = Boolean(context.academicYear), source } = {}) {
        return withSnapshot(async db => {
            const found = await findProgram(db, context);
            if (!found.program) {
                return {
                    program: null, plan: [], offerings: [], sources: [], warnings: [],
                    status: found.status, curriculumYears: found.curriculumYears, programChoices: found.programChoices,
                    metadata: academicMetadata(db.source, {}, { searched: found.status !== 'ambiguous_program' })
                };
            }
            const program = found.program;
            const planRows = await db.query(`
                SELECT DISTINCT c.code AS "COURSECODE", c.name_th AS "COURSENAME", c.source_course_unit AS "COURSEUNIT",
                       sum(CASE WHEN sp.oracle_course_id IS NULL OR c.code IS NULL THEN sp.source_row_count ELSE 0 END)
                           OVER ()::int AS "UNRESOLVED_PLAN_ROWS"
                FROM academic.published_study_plans sp
                LEFT JOIN academic.published_courses c ON c.batch_id = sp.batch_id AND c.oracle_course_id = sp.oracle_course_id
                WHERE sp.oracle_program_id = :programId AND sp.year_level = :yearLevel AND sp.semester = :semester
                ORDER BY "COURSECODE"
                LIMIT ${MAX_PLAN_ROWS + 1}`, {
                programId: program.PROGRAMID, yearLevel: context.yearLevel, semester: context.semester
            });
            if (planRows.length > MAX_PLAN_ROWS) {
                throw new AdvisorError('RESULT_LIMIT', 'ผลค้นแผนการเรียนมีจำนวนมาก กรุณาระบุขอบเขตให้แคบลง');
            }
            const unresolvedPlanRows = Number(planRows[0]?.UNRESOLVED_PLAN_ROWS ?? 0);
            const plan = planRows.map(courseFromRow).filter(course => course.courseCode);
            if (new Set(plan.map(course => course.courseCode)).size !== plan.length) {
                throw new AdvisorError('DATA_AMBIGUOUS', 'พบข้อมูลรายวิชารหัสเดียวกันหลายรายการในแผน กรุณาตรวจรุ่นรายวิชาใน Oracle');
            }
            const scope = {
                filter: `EXISTS (SELECT 1 FROM academic.published_study_plans sp
                    WHERE sp.batch_id = c.batch_id AND sp.oracle_course_id = c.oracle_course_id
                      AND sp.oracle_program_id = :programId AND sp.year_level = :yearLevel AND sp.semester = :planSemester)`,
                binds: { programId: program.PROGRAMID, yearLevel: context.yearLevel, planSemester: context.semester }
            };
            const termOfferings = includeOfferings && plan.length ? await readTermOfferings(db, context, scope, source) : null;
            const offerings = termOfferings?.offerings ?? [];
            return {
                status: unresolvedPlanRows ? (plan.length ? 'plan_partial' : 'plan_incomplete') : 'found',
                program: mirrorProgramInfo(program),
                plan, unresolvedPlanRows,
                metadata: academicMetadata(db.source, {}, { found: plan.length > 0, searched: !unresolvedPlanRows }),
                offerings, ...await termEvidence(db, scope, termOfferings, plan),
                sources: [planSource, ...(termOfferings ? [offeringSource(offerings)] : [])],
                warnings: []
            };
        });
    }

    function readCourse(search, context, { includeOfferings = false, source, strictOfferings = true } = {}) {
        return withSnapshot(async db => {
            const withProgram = Boolean(context.faculty && context.major);
            const filter = search.code
                ? String.raw`upper(regexp_replace(btrim(c.code), '\s+', '', 'g')) = :courseCode`
                : 'strpos(upper(c.name_th), upper(:courseName)) > 0';
            const binds = search.code ? { courseCode: search.code } : { courseName: search.name };
            const rows = await db.query(`
                SELECT c.oracle_course_id AS "COURSEID", c.code AS "COURSECODE", c.name_th AS "COURSENAME",
                       c.name_en AS "COURSENAMEENG", c.source_course_unit AS "COURSEUNIT"
                FROM academic.published_courses c
                WHERE ${filter}
                ORDER BY c.code COLLATE "C", c.oracle_course_id::numeric
                LIMIT ${MAX_CATALOG_ROWS + 1}`, binds);
            if (rows.length > MAX_CATALOG_ROWS) {
                throw new AdvisorError('RESULT_LIMIT', 'พบรายวิชาหลายรายการ กรุณาระบุรหัสวิชาหรือชื่อให้ชัดเจนขึ้น');
            }
            const plan = rows.map(courseFromRow).filter(course => course.courseCode);
            const hasCourseId = rows[0]?.COURSEID != null;
            const canQuery = includeOfferings && plan.length === 1 && rows.length === 1 && hasCourseId;
            if (strictOfferings && includeOfferings && plan.length === 1 && !canQuery) {
                throw new AdvisorError('DATA_AMBIGUOUS', 'ยังยืนยันรายการรายวิชาเพื่อค้นกลุ่มเรียนไม่ได้ กรุณาระบุรหัสวิชาให้ชัดเจนขึ้น');
            }
            const single = plan.length === 1 && rows.length === 1 && hasCourseId;
            const placement = withProgram && single ? await readCoursePlacement(db, context, rows[0].COURSEID) : null;
            const scope = { filter: 'c.oracle_course_id = :courseId', binds: { courseId: rows[0]?.COURSEID ?? null } };
            const termOfferings = canQuery ? await readTermOfferings(db, context, scope, source) : null;
            const offerings = termOfferings?.offerings ?? [];
            return { program: null, plan, offerings,
                metadata: academicMetadata(db.source, {}, { found: plan.length > 0, searched: true }),
                ...await termEvidence(db, scope, termOfferings, plan),
                ...(placement ? { placement } : {}),
                sources: [catalogSource, ...(placement?.conditions.length ? [structureSource] : []),
                    ...(termOfferings ? [offeringSource(offerings)] : [])], warnings: [] };
        });
    }

    function readStructure(context) {
        return withSnapshot(async db => {
            const found = await findProgram(db, context);
            if (!found.program) return { program: null, conditions: [], status: found.status, curriculumYears: found.curriculumYears, programChoices: found.programChoices, sources: [],
                metadata: academicMetadata(db.source, {}, { searched: found.status !== 'ambiguous_program' }) };
            // Program-course rows whose course is missing from EXP_COURSE were not imported, so they are not counted.
            const rows = await db.query(`
                SELECT ps.oracle_condition_id AS "CONDITIONID", ps.description_th AS "DESCRIPTION",
                       ps.credit_total AS "CREDITTOTAL", ps.condition_type AS "CONDITIONTYPE",
                       (SELECT coalesce(sum(cip.source_row_count), 0)::int FROM academic.published_program_courses cip
                        WHERE cip.batch_id = ps.batch_id AND cip.oracle_program_id = ps.oracle_program_id
                          AND cip.oracle_condition_id = ps.oracle_condition_id) AS "COURSE_COUNT"
                FROM academic.published_curriculum_conditions ps
                WHERE ps.oracle_program_id = :programId
                LIMIT ${MAX_STRUCTURE_ROWS + 1}`, { programId: found.program.PROGRAMID });
            if (rows.length > MAX_STRUCTURE_ROWS) {
                throw new AdvisorError('RESULT_LIMIT', 'โครงสร้างหลักสูตรมีรายการมากเกินกว่าที่รองรับ');
            }
            const conditions = rows.map(row => ({
                id: String(row.CONDITIONID ?? '').trim(), description: String(row.DESCRIPTION ?? '').trim(),
                credits: row.CREDITTOTAL !== null && Number.isFinite(Number(row.CREDITTOTAL)) ? Number(row.CREDITTOTAL) : null,
                type: String(row.CONDITIONTYPE ?? '').trim(), courseCount: Number(row.COURSE_COUNT) || 0
            })).filter(item => item.id && item.description).sort((a, b) => compareConditions(a.id, b.id));
            return { status: 'found', program: mirrorProgramInfo(found.program), conditions, sources: [structureSource],
                metadata: academicMetadata(db.source, {}, { found: conditions.length > 0, searched: true }) };
        });
    }

    function readTermCatalog(context, source) {
        return withSnapshot(async db => {
            const found = await findProgram(db, context);
            if (!found.program) return { status: found.status, curriculumYears: found.curriculumYears, programChoices: found.programChoices, program: null, term: null, courses: [],
                metadata: academicMetadata(db.source, {}, { searched: found.status !== 'ambiguous_program' }) };
            const programId = found.program.PROGRAMID;
            const headings = await db.query(`
                SELECT oracle_condition_id AS "CONDITIONID", description_th AS "DESCRIPTION", description_en AS "DESCRIPTIONENG"
                FROM academic.published_curriculum_conditions WHERE oracle_program_id = :programId
                LIMIT ${MAX_STRUCTURE_ROWS}`, { programId });
            const topHeadings = new Map(headings.filter(row => conditionParts(row.CONDITIONID).length === 1)
                .map(row => [conditionParts(row.CONDITIONID)[0], `${row.DESCRIPTION ?? ''} ${row.DESCRIPTIONENG ?? ''}`]));
            const programRows = await db.query(`
                SELECT c.code AS "COURSECODE", c.name_th AS "COURSENAME", c.name_en AS "COURSENAMEENG",
                       c.source_course_unit AS "COURSEUNIT", cip.oracle_condition_id AS "CONDITIONID"
                FROM academic.published_program_courses cip
                JOIN academic.published_courses c ON c.batch_id = cip.batch_id AND c.oracle_course_id = cip.oracle_course_id
                WHERE cip.oracle_program_id = :programId
                ORDER BY c.code COLLATE "C", cip.oracle_condition_id COLLATE "C"
                LIMIT ${MAX_PROGRAM_COURSES + 1}`, { programId });
            if (programRows.length > MAX_PROGRAM_COURSES) throw new AdvisorError('RESULT_LIMIT', 'รายวิชาในหลักสูตรมีจำนวนมากเกินกว่าที่รองรับ');
            const courses = new Map();
            for (const row of programRows) {
                const course = courseFromRow(row);
                if (course.courseCode && !courses.has(course.courseCode)) {
                    courses.set(course.courseCode, { ...course, conditionId: String(row.CONDITIONID ?? ''),
                        category: categoryOf(row.CONDITIONID, topHeadings), inProgram: true });
                }
            }
            const inProgram = `SELECT cip.oracle_course_id FROM academic.published_program_courses cip
                WHERE cip.batch_id = c.batch_id AND cip.oracle_program_id = :programId`;
            const programScope = { filter: `c.oracle_course_id IN (${inProgram})`, binds: { programId } };
            const programTerm = await readTermOfferings(db, context, programScope, source, MAX_TERM_CATALOG_ROWS);
            const options = normalizeSource(source);
            const otherScope = { filter: `c.oracle_course_id NOT IN (${inProgram})`, binds: { programId } };
            let others = [];
            if (programTerm.term.published) {
                others = await readOfferings(db, context, otherScope, actualTerm(context), MAX_TERM_CATALOG_ROWS);
            } else if (options.mode === 'simulate') {
                const semester = options.sourceSemester ?? context.semester;
                let year = options.sourceAcademicYear;
                if (!year) {
                    const latest = await db.query(`
                        SELECT max(o.academic_year) AS "REFERENCE_YEAR" FROM academic.published_offerings o
                        WHERE o.semester = :semester AND o.academic_year < :academicYear AND ${level('o')}`,
                    { semester, academicYear: context.academicYear });
                    year = Number(latest[0]?.REFERENCE_YEAR) || null;
                }
                if (year) {
                    others = await readOfferings(db, context, otherScope, { historical: true,
                        sql: 'o.academic_year = :sourceYear AND o.semester = :sourceSemester',
                        binds: { sourceYear: year, sourceSemester: semester } }, MAX_TERM_CATALOG_ROWS);
                }
            }
            const offerings = [...programTerm.offerings, ...others];
            for (const group of offerings) {
                if (!courses.has(group.courseCode)) {
                    courses.set(group.courseCode, { courseCode: group.courseCode, courseName: group.courseName,
                        credits: group.credits, conditionId: '', category: 'free', inProgram: false });
                }
            }
            const list = [...courses.values()];
            const status = courseOfferingStatus(list, offerings, programTerm.term);
            const settings = { published: programTerm.term.published };
            return {
                status: 'found', program: mirrorProgramInfo(found.program), term: programTerm.term,
                metadata: offeringMetadata(db.source, context, { ...settings, offerings, found: list.length > 0 }),
                courses: list.map(course => {
                    const sections = offerings.filter(group => group.courseCode === course.courseCode);
                    return { ...course, status: status[course.courseCode], sections,
                        metadata: offeringMetadata(db.source, context, { ...settings, offerings: sections, found: true }) };
                }).sort((a, b) => a.courseCode.localeCompare(b.courseCode)),
                sources: [structureSource, offeringSource(offerings)], warnings: []
            };
        });
    }

    function readTerms() {
        return withSnapshot(async db => {
            const rows = await db.query(`
                SELECT o.academic_year AS "ACADYEAR", o.semester AS "SEMESTER", count(*)::int AS "CLASSES"
                FROM academic.published_offerings o
                WHERE o.semester BETWEEN 1 AND 3 AND ${level('o')}
                GROUP BY o.academic_year, o.semester ORDER BY o.academic_year, o.semester`);
            return rows.map(row => ({ academicYear: Number(row.ACADYEAR), semester: Number(row.SEMESTER), classes: Number(row.CLASSES) }))
                .filter(row => Number.isInteger(row.academicYear) && Number.isInteger(row.semester));
        });
    }

    function readCourseCatalog({ withMetadata = false } = {}) {
        return withSnapshot(async db => {
            const rows = await db.query(`
                SELECT c.code AS "COURSECODE", c.name_th AS "COURSENAME", c.source_course_unit AS "COURSEUNIT"
                       ${withMetadata ? ', c.oracle_course_id AS "COURSEID", c.name_en AS "COURSENAMEENG"' : ''}
                FROM academic.published_courses c
                ORDER BY c.code COLLATE "C", c.oracle_course_id::numeric
                LIMIT 50000`);
            return withMetadata ? rows.map(row => ({ ...row, CATALOG_CREDITS: creditValue(row.COURSEUNIT) })) : rows;
        });
    }

    // Same columns as the Oracle timetable query. Day labels come from the imported
    // weekday dictionary; times are the imported start/end minutes.
    function readTimetable({ academicYear, semester, keyword }) {
        return withSnapshot(async db => {
            const keywordFilter = keyword
                ? ' AND (lower(c.code) LIKE lower(:keyword) OR lower(c.name_th) LIKE lower(:keyword))' : '';
            const rows = await db.query(`
                SELECT c.code AS "COURSECODE", c.name_th AS "COURSENAME", c.source_course_unit AS "COURSEUNIT",
                       o.oracle_class_id AS "CLASSID", o.section AS "SECTION", m.iso_weekday AS "ISO_WEEKDAY",
                       ${clock('m.start_minute')} AS "START_TIME", ${clock('m.end_minute')} AS "END_TIME",
                       to_char(em.exam_date, 'DD/MM/YYYY') AS "MID_DATE",
                       ${clock('em.start_minute')} AS "MID_START", ${clock('em.end_minute')} AS "MID_END",
                       to_char(ef.exam_date, 'DD/MM/YYYY') AS "FIN_DATE",
                       ${clock('ef.start_minute')} AS "FIN_START", ${clock('ef.end_minute')} AS "FIN_END"
                FROM academic.published_offerings o
                JOIN academic.published_courses c ON c.batch_id = o.batch_id AND c.oracle_course_id = o.oracle_course_id
                LEFT JOIN academic.published_meetings m ON m.batch_id = o.batch_id AND m.oracle_class_id = o.oracle_class_id
                LEFT JOIN academic.published_exams em ON em.batch_id = o.batch_id AND em.oracle_class_id = o.oracle_class_id AND em.exam_code = 'M'
                LEFT JOIN academic.published_exams ef ON ef.batch_id = o.batch_id AND ef.oracle_class_id = o.oracle_class_id AND ef.exam_code = 'F'
                WHERE o.academic_year = :academicYear AND o.semester = :semester AND ${level('o')}${keywordFilter}
                LIMIT 50000`, { academicYear, semester, ...(keyword ? { keyword: `%${keyword}%` } : {}) });
            return rows.map(row => ({
                COURSECODE: row.COURSECODE, COURSENAME: row.COURSENAME, COURSEUNIT: row.COURSEUNIT,
                CLASSID: sourceNumber(row.CLASSID), SECTION: sourceNumber(row.SECTION),
                DAY_NAME: row.ISO_WEEKDAY == null ? null : mirrorDay(row.ISO_WEEKDAY),
                START_TIME: row.START_TIME, END_TIME: row.END_TIME,
                MID_DATE: row.MID_DATE, MID_START: row.MID_START, MID_END: row.MID_END,
                FIN_DATE: row.FIN_DATE, FIN_START: row.FIN_START, FIN_END: row.FIN_END
            }));
        });
    }

    function searchCourses(keyword) {
        return withSnapshot(db => db.query(`
            SELECT * FROM (
                SELECT DISTINCT c.code AS "COURSECODE", c.name_th AS "COURSENAME"
                FROM academic.published_courses c
                WHERE lower(c.code) LIKE lower(:codeKeyword) OR lower(c.name_th) LIKE lower(:nameKeyword)
            ) found
            ORDER BY "COURSECODE" COLLATE "C", "COURSENAME"
            LIMIT 50`, { codeKeyword: `${keyword}%`, nameKeyword: `%${keyword}%` }));
    }

    function readProgramNames() {
        return withSnapshot(db => db.query(`
            SELECT DISTINCT f.name AS "FACULTYNAME", p.name AS "PROGRAMNAME", p.curriculum_year AS "PROGRAMYEAR"
            FROM academic.published_programs p
            JOIN academic.published_faculties f ON f.batch_id = p.batch_id AND f.oracle_faculty_id = p.oracle_faculty_id
            WHERE p.name IS NOT NULL AND f.name IS NOT NULL`));
    }

    return { read, readCourse, readStructure, readTermCatalog, readTerms,
        readCourseCatalog, readTimetable, searchCourses, readProgramNames,
        // Carries lastSyncedAt of the most recent read, for responses built outside the repository.
        get source() { return lastSource; } };
}

module.exports = { createMirrorRepository, named };
