const database = require('../config/oracle');
// ACADEMIC_SOURCE picks Oracle (default) or the published Supabase mirror.
const { createRepository } = require('../config/academicSource');
const { contextFromRequest, requireContext, sourceFromRequest } = require('../services/aiAdvisor');
const { courseKey, AdvisorError, dayName, verifiedMeetingTimes,
    academicMetadata, offeringMetadata } = require('../services/academicData');

const createAcademicRepository = () => createRepository(database);

const querySource = query => sourceFromRequest({
    mode: query.mode || undefined, sourceAcademicYear: query.sourceAcademicYear, sourceSemester: query.sourceSemester
});
const { sendAdvisorError } = require('./aiChatController');

// 📦 ฟังก์ชันที่ 1: ดึงรายวิชา 
exports.getAllCourses = async (req, res) => {
    const withMetadata = req.query.metadata === '1';
    try {
        const repository = createAcademicRepository();
        const data = await repository.readCourseCatalog({ withMetadata });
        res.status(200).json({
            status: 'success', total: data.length, data,
            // COURSEID is the Oracle identity in both sources, so the catalog keeps the Oracle table name.
            ...(withMetadata ? { source: { provider: 'oracle', table: 'EXP_COURSE' },
                metadata: academicMetadata(repository.source, {}, { found: data.length > 0, searched: true }) } : {})
        });
    } catch (err) {
        sendAdvisorError(res, err);
    }
};

/// ⏰ ฟังก์ชันที่ 2: ดึงตารางเรียนของปีการศึกษา/ภาคเรียนที่ระบุ (ห้ามเดาปีหรือเทอม)
// The query lives in the repository of the configured source (Oracle or Supabase mirror).
exports.getTimetable = async (req, res) => {
    const acadyear = Number(req.query.acadyear);
    const semester = Number(req.query.semester);
    if (!Number.isInteger(acadyear) || acadyear < 1900 || acadyear > 3000 || ![1, 2, 3].includes(semester)) {
        return res.status(400).json({ status: 'error', error: 'ต้องระบุปีการศึกษา (acadyear) และภาคเรียน (semester 1–3)' });
    }
    try {
        const repository = createAcademicRepository();
        const rows = await repository.readTimetable({ academicYear: acadyear, semester, keyword: req.query.keyword });

        const groups = new Map();
        for (const row of rows) {
            if (!groups.has(row.CLASSID)) groups.set(row.CLASSID, []);
            groups.get(row.CLASSID).push(row);
        }
        const current = [...groups].some(([classId, meetings]) => classId != null && verifiedMeetingTimes(meetings.map(row => ({
            day: dayName(row.DAY_NAME), start: row.START_TIME, end: row.END_TIME
        }))));
        res.status(200).json({ status: 'success', total: rows.length, data: rows,
            metadata: academicMetadata(repository.source, { academicYear: acadyear, semester },
                { current, found: rows.length > 0, searched: true }) });
    } catch (err) {
        sendAdvisorError(res, err);
    }
};

// 🪄 ฟังก์ชันที่ 3: ดึงแผนการศึกษา (Auto-Recommendation)
// Study plans use explicit curriculum and academic years.
exports.getStudyPlan = async (req, res) => {
    try {
        const context = contextFromRequest(req.query);
        requireContext(context);
        const source = querySource(req.query);
        const evidence = await createAcademicRepository().read(context, { source });
        const data = evidence.plan.map(course => ({
            COURSECODE: course.courseCode, COURSENAME: course.courseName, COURSEUNIT: course.credits
        }));
        res.json({ status: 'success', total: data.length, data, context, source,
            offerings: evidence.offerings, metadata: evidence.metadata, sources: evidence.sources, outcome: evidence.status,
            term: evidence.term ?? null, courseStatus: evidence.courseStatus ?? {},
            alternativeTerms: evidence.alternativeTerms ?? {},
            programChoices: evidence.programChoices ?? [],
            unresolvedPlanRows: evidence.unresolvedPlanRows ?? 0 });
    } catch (error) {
        sendAdvisorError(res, error);
    }
};

// Course search for the planned term: real sections first, then labelled
// historical sections for simulation. Read-only.
exports.getTermCatalog = async (req, res) => {
    try {
        const context = contextFromRequest(req.query);
        const missing = ['faculty', 'major', 'academicYear', 'semester'].filter(name => !context[name]);
        if (missing.length) throw new AdvisorError('CONTEXT_REQUIRED', 'ต้องมีสำนักวิชา สาขา ปีการศึกษา และภาคเรียนก่อนค้นรายวิชา', 400);
        const source = querySource(req.query);
        const catalog = await createAcademicRepository().readTermCatalog(context, source);
        const { status: outcome, ...data } = catalog;
        res.set('Cache-Control', 'no-store').json({ status: 'success', outcome, context, source, ...data });
    } catch (error) {
        sendAdvisorError(res, error);
    }
};

// Academic terms that have classes in Oracle, for choosing a real academic year.
exports.getOfferedTerms = async (req, res) => {
    try {
        const repository = createAcademicRepository();
        const terms = await repository.readTerms();
        res.set('Cache-Control', 'no-store').json({ status: 'success', terms,
            metadata: { ...academicMetadata(repository.source, {}, { found: terms.length > 0, searched: true }),
                coverageChecked: true } });
    } catch (error) {
        sendAdvisorError(res, error);
    }
};

exports.getAllCoursesForReview = async (req, res) => {
    try {
        const keyword = req.query.keyword ? req.query.keyword.trim() : '';
        const rows = await createAcademicRepository().searchCourses(keyword);
        res.status(200).json({ status: "success", data: rows });
    } catch (err) {
        console.error("❌ Error fetching courses for review:", err?.code || err?.message);
        res.status(500).json({ error: "ไม่สามารถดึงรายวิชาได้" });
    }
};

exports.getAllPrograms = async (req, res) => {
    try {
        const rows = await createAcademicRepository().readProgramNames();

        const groupedData = {};
        // Exact program names per major, so a student can pick one when a major has several.
        const programs = {};

        rows.forEach(row => {
            const faculty = row.FACULTYNAME.trim();
            const rawMajor = row.PROGRAMNAME.trim();

            let cleanMajor = rawMajor.replace(/-\s*\d{4}.*$/, '').trim();

            if (!groupedData[faculty]) {
                groupedData[faculty] = new Set();
                programs[faculty] = {};
            }
            groupedData[faculty].add(cleanMajor);
            const year = Number(row.PROGRAMYEAR);
            const list = programs[faculty][cleanMajor] ||= [];
            if (!list.some(item => item.name === rawMajor)) {
                list.push({ name: rawMajor, curriculumYear: Number.isInteger(year) ? year : null });
            }
        });

        const finalData = {};
        for (const key in groupedData) {
            finalData[key] = Array.from(groupedData[key]).sort();
            for (const major in programs[key]) {
                programs[key][major].sort((a, b) => (a.curriculumYear ?? 0) - (b.curriculumYear ?? 0) || a.name.localeCompare(b.name, 'th'));
            }
        }

        res.status(200).json({ status: "success", data: finalData, programs });

    } catch (err) {
        console.error("❌ Error fetching programs:", err?.code || err?.message);
        res.status(500).json({ error: "ไม่สามารถดึงข้อมูลสาขาวิชาได้" });
    }
};

// ==========================================
// 🚨 [เพิ่มใหม่] ฟังก์ชันที่ 5: API ดึงข้อมูลรายวิชาแบบเจาะจงให้ AI 
// ใช้สำหรับแปลงรหัสวิชาที่ AI ส่งมา (เช่น [COURSES: IF1101]) ให้กลายเป็นข้อมูลตารางพร้อมเวลาเรียน
// ==========================================
// Legacy read endpoint uses the same verified retrieval as AI Chat.
exports.getCourseForAI = async (req, res) => {
    try {
        const context = contextFromRequest(req.query);
        requireContext(context);
        const repository = createAcademicRepository();
        const evidence = await repository.read(context);
        const requestedCode = courseKey(req.params.courseCode);
        const offerings = evidence.offerings.filter(course => course.courseCode === requestedCode
            && (!req.query.section || course.section === String(req.query.section)));
        const data = offerings.flatMap(course => course.meetings.map(meeting => ({
            COURSECODE: course.courseCode, COURSENAME: course.courseName, COURSEUNIT: course.credits,
            CLASSID: course.classId, SECTION: course.section,
            DAY_NAME: meeting.day, START_TIME: meeting.start, END_TIME: meeting.end,
            MID_DATE: null, MID_START: null, MID_END: null,
            FIN_DATE: null, FIN_START: null, FIN_END: null
        })));
        const metadata = offeringMetadata(repository.source, context, { offerings, published: evidence.term?.published,
            found: evidence.plan.some(course => course.courseCode === requestedCode) });
        if (!data.length) {
            return res.status(404).json({ status: 'error', code: 'OFFERING_NOT_FOUND',
                error: 'ไม่พบกลุ่มเรียนในขอบเขตหลักสูตร ปีการศึกษา และภาคเรียนที่ระบุ', metadata });
        }
        res.json({ status: 'success', data, context, metadata, sources: evidence.sources });
    } catch (error) {
        sendAdvisorError(res, error);
    }
};
