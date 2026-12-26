// Automatic planning uses only verified offerings and the same confirmation
// and fresh Oracle validation as AI Chat.
// Shared by the timetable button and the AI Chat plan button. Returns true only
// when verified courses were added and saved; throws on retrieval errors.
window.autoScheduleForContext = async function(context, source = window.getPlanSource?.(), { excludeDays = [] } = {}) {
    // The curriculum year comes from the course search; without it the plan cannot be read.
    if (!context.curriculumYear) {
        throw new Error('ยังไม่ทราบหลักสูตรของคุณ กรุณาเลือกหลักสูตรที่กล่อง "เลือกหลักสูตรของคุณ" ในหน้าวางแผนการเรียน หรือรอให้รายการรายวิชาโหลดเสร็จก่อนครับ');
    }
    const snapshot = JSON.stringify(context);
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries({ ...context, ...(source || {}) })) {
        if (value !== null && value !== undefined && value !== '') query.set(name, value);
    }
    const result = await requestAcademic(`${window.aiChatConfig.apiBaseUrl.replace(/\/$/, '')}/api/recommend?${query}`, 'plan');
    if (snapshot !== JSON.stringify(window.getAIChatContext({ forSchedule: true }))) throw new Error('ชั้นปี เทอม หรือหลักสูตรเปลี่ยนไป กรุณาลองใหม่');
    if (['NOT_SYNCED', 'SOURCE_UNAVAILABLE'].includes(result.metadata?.dataStatus)) {
        window.showAppNotice(AcademicStatus.message(result.metadata, { scope: 'plan' }));
        return false;
    }
    if (!result.data?.length) {
        window.showAppNotice(result.unresolvedPlanRows > 0
            ? `แผนการเรียนมี ${result.unresolvedPlanRows} รายการที่ยืนยันรหัสวิชาไม่ได้ จึงยังจัดตารางให้ไม่ได้`
            : result.outcome === 'ambiguous_program' ? 'สาขานี้มีหลายหลักสูตร กรุณาเลือกหลักสูตรของคุณในหน้าวางแผนการเรียนก่อน'
                : AcademicStatus.message(result.metadata, { scope: 'plan' }));
        return false;
    }
    const working = selectedCoursesData.map(course => ({ ...course }));
    const actions = [];
    const skipped = [];
    for (const course of result.data) {
        const code = normalizeCourseCodeKey(course.COURSECODE);
        if (working.some(item => normalizeCourseCodeKey(item.courseCode || item.code.split(' (G.')[0]) === code)) continue;
        const usable = result.offerings.filter(group => group.courseCode === code && group.actionable);
        const groups = usable.filter(group => !group.meetings.some(meeting => excludeDays.includes(meeting.day)));
        if (usable.length && !groups.length) skipped.push(`${code} — ทุกกลุ่มมีเรียนวันที่ต้องการเว้น (${excludeDays.join(', ')})`);
        let chosen = false;
        for (const group of groups) {
            try {
                const rows = prepareAICourseRows([group], working, context);
                working.push(...rows);
                actions.push({ courseCode: code, classId: group.classId, section: group.section });
                chosen = true;
                break;
            } catch (error) {
                // Retain the reason. A different real group may fit.
                skipped.push(`${code} กลุ่ม ${group.section} — ${error.message}`);
            }
        }
        if (!chosen && !usable.length) {
            const other = result.alternativeTerms?.[code];
            skipped.push(`${code} — ${AcademicStatus.message({ dataStatus: 'COURSE_ONLY', targetAcademicYear: context.academicYear, targetSemester: context.semester })}`
                + (other ? ` (มีเวลาเรียนล่าสุดปี ${other.academicYear} เทอม ${other.semester} เลือกเป็นแหล่งเวลาเองได้)` : ''));
        }
    }
    if (!actions.length) {
        window.showAppNotice(skipped.join('\n') || 'วิชาตามแผนที่เพิ่มได้มีอยู่ในตารางแล้ว');
        return false;
    }
    const added = await window.applyAICoursesList(actions, context, source);
    if (!added) return false;
    // "Added" is reported only once the timetable was really saved.
    const saved = await window.saveSchedule();
    if (skipped.length) window.showAppNotice('ข้อจำกัดระหว่างจัดตาราง\n' + skipped.join('\n'));
    return saved !== false;
};

window.handleAutoRecommend = async function() {
    const button = document.getElementById('auto-plan-btn');
    if (!button || button.disabled) return;
    const originalText = button.innerHTML;
    button.disabled = true;
    button.textContent = 'กำลังค้นแผนการเรียนและกลุ่มเปิดสอน…';
    try {
        await window.autoScheduleForContext(window.getAIChatContext({ forSchedule: true }));
    } catch (error) {
        window.showAppNotice(error.message);
    } finally {
        button.innerHTML = originalText;
        button.disabled = false;
    }
};
