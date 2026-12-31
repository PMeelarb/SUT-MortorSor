// ==========================================
// 💾 ระบบเปลี่ยนเทอม & บันทึกตารางเรียน (แยกปี/เทอม 100%)
// ==========================================

// สถานะของตารางเทอมที่เปิดอยู่: 'ready' เท่านั้นที่เพิ่มวิชา บันทึก หรือจำลง Cache ได้
// ถ้าโหลดไม่เสร็จหรือไม่สำเร็จ หน้าจอจะว่างทั้งที่มีตารางบันทึกไว้ การบันทึกทับจะทำให้ตารางเดิมหาย
let scheduleLoadState = 'ready';
let scheduleLoadVersion = 0;

// คืนข้อความถ้ายังแก้หรือบันทึกตารางไม่ได้ และเริ่มโหลดใหม่ให้ถ้าครั้งก่อนไม่สำเร็จ
window.scheduleLoadProblem = function() {
    if (scheduleLoadState === 'ready') return '';
    if (scheduleLoadState === 'loading') return 'กำลังโหลดตารางที่บันทึกไว้ กรุณารอสักครู่แล้วลองอีกครั้งครับ';
    window.loadSchedule();
    return 'ยังโหลดตารางที่บันทึกไว้ไม่สำเร็จ จึงยังไม่เปลี่ยนตารางเดิม ระบบกำลังโหลดให้ใหม่ กรุณาลองอีกครั้งในอีกสักครู่ครับ';
};

// จำตารางบนหน้าจอก่อนเปลี่ยนเทอม เฉพาะเมื่อโหลดเสร็จแล้ว
window.cacheVisibleSchedule = function(year, semester) {
    if (scheduleLoadState !== 'ready') return;
    scheduleCache[`${year}_${semester}`] = {
        ids: JSON.parse(JSON.stringify(selectedCourseIds)),
        data: JSON.parse(JSON.stringify(selectedCoursesData))
    };
};

// อ่านตารางที่บันทึกไว้ของเทอมหนึ่ง โยน error เมื่ออ่านไม่สำเร็จ เพื่อไม่ให้สับสนกับตารางว่าง
window.readSavedSchedule = async function(studentId, year, semester) {
    const { data, error } = await supabaseClient
        .from('user_schedules')
        .select('course_ids')
        .eq('student_id', studentId)
        .eq('year_level', year)
        .eq('semester', semester)
        .maybeSingle();
    if (error) throw error;
    return Array.isArray(data?.course_ids) ? data.course_ids : [];
};

// เขียนทับแถวเดิม ถ้ายังไม่มีจึงเพิ่มใหม่ ห้ามลบก่อน เพราะถ้าบันทึกพลาดตารางเดิมจะหาย
window.writeSavedSchedule = async function(studentId, year, semester, rows) {
    const { data: updated, error: updateError } = await supabaseClient.from('user_schedules').update({ course_ids: rows })
        .match({ student_id: studentId, year_level: year, semester }).select('student_id');
    if (updateError) throw updateError;
    if (!updated?.length) {
        const { error } = await supabaseClient.from('user_schedules').insert([{ student_id: studentId, year_level: year, semester, course_ids: rows }]);
        if (error) throw error;
    }
};

window.saveSchedule = async function() {
    const studentId = localStorage.getItem('sut_student_id');
    if (!studentId) {
        window.showAppNotice('กรุณาเข้าสู่ระบบก่อนครับ');
        return false;
    }
    const loadProblem = window.scheduleLoadProblem();
    if (loadProblem) {
        window.showAppNotice(loadProblem);
        return false;
    }
    
    // 🎯 ดึงปีและเทอมจากหน้าจอ ณ ปัจจุบันโดยตรง (รับประกันไม่เพี้ยน)
    let targetYear = 1, targetSem = 1;
    const activeYearTab = document.querySelector('.year-tab.active');
    if (activeYearTab) {
        const match = activeYearTab.innerText.match(/\d+/);
        if (match) targetYear = parseInt(match[0]);
    }
    const semesterTextEl = document.getElementById('semester-text');
    if (semesterTextEl) {
        const match = semesterTextEl.innerText.match(/\d+/);
        if (match) targetSem = parseInt(match[0]);
    }

    try {
        // จำค่าที่บันทึกไว้ก่อน เพราะผู้ใช้อาจเปลี่ยนเทอมระหว่างรอ
        const safeData = JSON.parse(JSON.stringify(selectedCoursesData));
        await window.writeSavedSchedule(studentId, targetYear, targetSem, safeData);

        // อัปเดตความจำ (Cache) ของเบราว์เซอร์
        scheduleCache[`${targetYear}_${targetSem}`] = { ids: safeData.map(c => c.id), data: safeData };

        if(typeof showSuccessModal === 'function') {
            showSuccessModal('บันทึกตารางเรียนสำเร็จ!', `จัดเก็บตารางเรียนของ ปี ${targetYear} เทอม ${targetSem} เรียบร้อยแล้ว`);
        } else {
            window.showAppNotice(`บันทึกตารางเรียนของ ปี ${targetYear} เทอม ${targetSem} สำเร็จ!`);
        }
        return true;
    } catch (error) {
        console.error("Save Error:", error);
        window.showAppNotice('เกิดข้อผิดพลาดในการบันทึก: ' + error.message);
        return false;
    }
};

window.loadSchedule = async function() {
    const studentId = localStorage.getItem('sut_student_id');
    if (!studentId) return;

    // 🎯 ดึงปีและเทอมจากหน้าจอ
    let targetYear = 1, targetSem = 1;
    const activeYearTab = document.querySelector('.year-tab.active');
    if (activeYearTab) {
        const match = activeYearTab.innerText.match(/\d+/);
        if (match) targetYear = parseInt(match[0]);
    }
    const semesterTextEl = document.getElementById('semester-text');
    if (semesterTextEl) {
        const match = semesterTextEl.innerText.match(/\d+/);
        if (match) targetSem = parseInt(match[0]);
    }

    const currentKey = `${targetYear}_${targetSem}`;
    const version = ++scheduleLoadVersion;
    window.currentYearLevel = targetYear;
    window.currentSemester = targetSem;

    // 🧹 ล้างตารางหน้าจอให้โล่งทันทีที่เปลี่ยนเทอม! (กันข้อมูลเทอมเก่าค้าง)
    selectedCourseIds = [];
    selectedCoursesData = [];

    // ถ้ามีความจำใน Cache ให้โหลดมาใช้
    if (scheduleCache[currentKey]) {
        selectedCourseIds = JSON.parse(JSON.stringify(scheduleCache[currentKey].ids));
        selectedCoursesData = JSON.parse(JSON.stringify(scheduleCache[currentKey].data));
        scheduleLoadState = 'ready';
        updateDatabaseTimetableAndCredits();
        return;
    }

    scheduleLoadState = 'loading';
    updateDatabaseTimetableAndCredits(); // วาดตารางเปล่าๆ โชว์ไปก่อนถ้ายังไม่มีข้อมูล

    try {
        const saved = await window.readSavedSchedule(studentId, targetYear, targetSem);
        if (version !== scheduleLoadVersion) return; // เปลี่ยนเทอมไปแล้ว ห้ามเอาวิชาเทอมเก่ามาใส่

        scheduleLoadState = 'ready';
        if (saved.length > 0) {
            selectedCoursesData = JSON.parse(JSON.stringify(saved));
            selectedCourseIds = selectedCoursesData.map(c => c.id);
            
            // เก็บลง Cache
            scheduleCache[currentKey] = { 
                ids: JSON.parse(JSON.stringify(selectedCourseIds)), 
                data: JSON.parse(JSON.stringify(selectedCoursesData)) 
            };
        }
        updateDatabaseTimetableAndCredits(); // วาดตารางใหม่พร้อมข้อมูล
    } catch (error) {
        if (version !== scheduleLoadVersion) return;
        scheduleLoadState = 'failed';
        console.error("Load Error:", error);
        window.showAppNotice(`โหลดตาราง ปี ${targetYear} เทอม ${targetSem} ไม่สำเร็จ ตารางที่บันทึกไว้ยังอยู่ครบ กรุณารีเฟรชหน้าเว็บเพื่อโหลดใหม่ครับ`);
        updateDatabaseTimetableAndCredits();
    }
};

