// ==========================================
// 🔍 ระบบ Autofill ค้นหาวิชาสำหรับหน้า "กำหนดรายวิชาเอง"
// ==========================================
window.setupCustomCourseAutocomplete = function() {
    const searchInput = document.getElementById('custom-course-search');
    const dropdown = document.getElementById('custom-course-dropdown');

    if (!searchInput || !dropdown) return;

    let searchVersion = 0;
    searchInput.addEventListener('input', async function(e) {
        const request = ++searchVersion;
        const keyword = e.target.value.toLowerCase().trim();
        
        if (!keyword) {
            dropdown.style.display = 'none';
            return;
        }

        dropdown.style.display = 'none';
        let catalog;
        let lookupError;
        try {
            catalog = await getMasterCourseCatalog();
        } catch (error) {
            lookupError = error;
        }
        if (request !== searchVersion) return;
        let combinedCourses = [];
        let seenCodes = new Set();
        
        [...allCourses, ...masterCourses].forEach(c => {
            if (c.COURSECODE && !seenCodes.has(c.COURSECODE)) {
                combinedCourses.push(c);
                seenCodes.add(c.COURSECODE);
            }
        });

        const matched = combinedCourses.filter(c => {
            const code = (c.COURSECODE || '').toLowerCase();
            const name = (c.COURSENAME || '').toLowerCase();
            return code.includes(keyword) || name.includes(keyword);
        }).slice(0, 15);

        if (matched.length === 0) {
            const message = document.createElement('div');
            message.className = 'catalog-empty';
            message.textContent = (lookupError?.message || AcademicStatus.catalogMiss(catalog?.metadata
                || { dataStatus: 'COURSE_ONLY' })) + ' กรอกข้อมูลรายวิชาด้วยตนเองได้';
            dropdown.replaceChildren(message);
            dropdown.style.display = 'block';
            return;
        }

        dropdown.innerHTML = matched.map(c => `
            <div class="autocomplete-item" data-code="${escapeCourseHTML(c.COURSECODE)}" data-sec="${escapeCourseHTML(c.SECTION ?? '')}" style="padding: 12px 15px; cursor: pointer; border-bottom: 1px solid #e5e7eb; font-size: 13px; color: #374151; text-align: left; transition: 0.2s;">
                <strong style="color: #111; display: block; margin-bottom: 4px;">${escapeCourseHTML(window.formatCourseCodeDisplay(c.COURSECODE))} ${c.SECTION && c.SECTION !== '1' ? `(กลุ่ม ${escapeCourseHTML(c.SECTION)})` : ''}</strong>
                <span style="font-size: 12px; color: #6b7280;">${escapeCourseHTML(c.COURSENAME)}</span>
            </div>
        `).join('');

        dropdown.querySelectorAll('.autocomplete-item').forEach(item => {
            item.addEventListener('click', function() {
                const code = this.getAttribute('data-code');
                const sec = this.getAttribute('data-sec');
                window.selectCustomCourse(code, sec);
            });
            item.addEventListener('mouseover', function() { this.style.backgroundColor='#fff1f2'; this.style.color='#F05A28'; });
            item.addEventListener('mouseout', function() { this.style.backgroundColor='transparent'; this.style.color='#374151'; });
        });

        dropdown.style.display = 'block';
    });

    document.addEventListener('click', function(e) {
        if (!searchInput.contains(e.target) && !dropdown.contains(e.target)) {
            searchVersion++;
            dropdown.style.display = 'none';
        }
    });
};

window.selectCustomCourse = function(courseCode, section) {
    let course = allCourses.find(c => c.COURSECODE === courseCode && String(c.SECTION ?? '') === String(section ?? ''));
    if (!course) course = masterCourses.find(c => c.COURSECODE === courseCode);
    if (!course) return;

    document.getElementById('custom-code').value = course.COURSECODE || '';
    document.getElementById('custom-name').value = course.COURSENAME || '';
    document.getElementById('custom-credits').value = catalogCredits(course) ?? '';

    const dayMapReverse = { 'จันทร์': 'MON', 'อังคาร': 'TUE', 'พุธ': 'WED', 'พฤหัสบดี': 'THU', 'ศุกร์': 'FRI', 'เสาร์': 'SAT', 'อาทิตย์': 'SUN' };
    if (course.DAY_NAME && dayMapReverse[course.DAY_NAME]) {
        document.getElementById('custom-day').value = dayMapReverse[course.DAY_NAME];
    }
    if (course.START_TIME) document.getElementById('custom-start').value = course.START_TIME;
    if (course.END_TIME) document.getElementById('custom-end').value = course.END_TIME;

    const formatDateForInput = (dateStr) => {
        if (!dateStr || dateStr === '-' || dateStr.trim() === '') return '';
        const parts = dateStr.split('/');
        if (parts.length === 3) {
            let d = parts[0].padStart(2, '0'), m = parts[1].padStart(2, '0'), y = parseInt(parts[2]);
            if (y > 2500) y -= 543; 
            return `${y}-${m}-${d}`;
        }
        return '';
    };

    document.getElementById('custom-mid-date').value = formatDateForInput(course.MID_DATE);
    document.getElementById('custom-mid-start').value = course.MID_START || '';
    document.getElementById('custom-mid-end').value = course.MID_END || '';

    document.getElementById('custom-fin-date').value = formatDateForInput(course.FIN_DATE);
    document.getElementById('custom-fin-start').value = course.FIN_START || '';
    document.getElementById('custom-fin-end').value = course.FIN_END || '';

    document.getElementById('custom-course-search').value = '';
    document.getElementById('custom-course-dropdown').style.display = 'none';

    const inputsToFlash = ['custom-code', 'custom-name', 'custom-credits', 'custom-day', 'custom-start', 'custom-end', 'custom-mid-date', 'custom-fin-date'];
    inputsToFlash.forEach(id => {
        const el = document.getElementById(id);
        if(el) {
            el.style.transition = 'border-color 0.3s';
            el.style.borderColor = '#10b981';
            setTimeout(() => el.style.borderColor = '#d1d5db', 800);
        }
    });
};

// หน่วยกิตในรายวิชาเป็นข้อความ เช่น "4 (3-2-7)" ใช้ตัวเลขหน้า คืน null ถ้าไม่มีข้อมูล
function catalogCredits(course) {
    const value = parseFloat(course?.CATALOG_CREDITS ?? course?.COURSEUNIT);
    return Number.isFinite(value) && value >= 0 ? value : null;
}

function formatCustomExam(date, start, end) {
    const dateParts = String(date || '').split('-');
    if (dateParts.length !== 3) return '-';
    const timeText = (start && end) ? ` เวลา ${start}-${end} น.` : '';
    return `${dateParts[2]}/${dateParts[1]}/${parseInt(dateParts[0]) + 543}${timeText}`;
}

window.addCustomCourseToTable = function() {
    const loadProblem = window.scheduleLoadProblem?.();
    if (loadProblem) return window.showAppNotice(loadProblem);
    const field = id => document.getElementById(id).value.trim();
    const code = field('custom-code');
    const name = field('custom-name');
    const start = field('custom-start');
    const end = field('custom-end');

    if (!code || !name) return window.showAppNotice('⚠️ กรุณากรอกรหัสวิชาและชื่อวิชาให้ครบถ้วน');

    // ไม่กรอกหน่วยกิต: ใช้ค่าจากรายวิชาที่รหัสตรงกัน ถ้าไม่พบจึงเป็น 0
    const typedCredits = field('custom-credits');
    const known = [...allCourses, ...masterCourses].find(c => normalizeCourseCodeKey(c.COURSECODE) === normalizeCourseCodeKey(code));
    const credits = typedCredits === '' ? catalogCredits(known) ?? 0 : Number(typedCredits);
    if (!Number.isFinite(credits) || credits < 0 || credits > 30) {
        return window.showAppNotice('⚠️ หน่วยกิตต้องเป็นตัวเลขตั้งแต่ 0 ถึง 30');
    }

    const row = {
        id: `CUSTOM_${Date.now()}`, code, name, credits, day: '-', start: 0, end: 0,
        custom_mid_text: formatCustomExam(field('custom-mid-date'), field('custom-mid-start'), field('custom-mid-end')),
        custom_fin_text: formatCustomExam(field('custom-fin-date'), field('custom-fin-start'), field('custom-fin-end')),
        no_time: true
    };

    if (start && end) {
        const minutes = time => Number(time.split(':')[0]) * 60 + Number(time.split(':')[1]);
        const startMinutes = minutes(start);
        const endMinutes = minutes(end);
        if (!(startMinutes < endMinutes)) return window.showAppNotice('⚠️ เวลาสิ้นสุดต้องอยู่หลังเวลาเริ่มเรียนครับ');
        const dayMap = { 'MON': 'จันทร์', 'TUE': 'อังคาร', 'WED': 'พุธ', 'THU': 'พฤหัสบดี', 'FRI': 'ศุกร์', 'SAT': 'เสาร์', 'SUN': 'อาทิตย์' };
        Object.assign(row, { day: dayMap[field('custom-day')], start: startMinutes / 60, end: endMinutes / 60, startMinutes, endMinutes, no_time: false });
        const overlap = selectedCoursesData.find(c => !c.no_time && c.day === row.day && row.start < c.end && row.end > c.start);
        if (overlap) return window.showAppNotice(`⚠️ ไม่สามารถเพิ่มวิชานี้ได้!\nเวลาเรียนทับซ้อนกับวิชา ${overlap.code}`);
    }

    selectedCourseIds.push(row.id);
    selectedCoursesData.push(row);
    updateDatabaseTimetableAndCredits();
    document.getElementById('modal-custom-course').style.display = 'none';
    ['custom-code', 'custom-name', 'custom-credits', 'custom-course-search', 'custom-mid-date', 'custom-mid-start', 'custom-mid-end',
        'custom-fin-date', 'custom-fin-start', 'custom-fin-end'].forEach(id => { document.getElementById(id).value = ''; });

    if (row.no_time) return showSuccessModal('เพิ่มลงตะกร้าแล้ว!', `เพิ่มวิชา ${code} สำเร็จ\n(จัดเก็บลงตะกร้าเพราะไม่ได้ระบุเวลาเรียน)`);
    showSuccessModal('เพิ่มรายวิชาสำเร็จ!', `เพิ่มวิชา ${code} ลงตารางเรียบร้อยแล้วครับ`);
};
