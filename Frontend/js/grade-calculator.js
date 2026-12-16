'use strict';

document.addEventListener('DOMContentLoaded', () => {
    const get = id => document.getElementById(`grade-${id}`);
    const page = get('calculator');
    const academicYear = get('academic-year');
    const semester = get('semester');
    const admissionYear = get('admission-year');
    const loadButton = get('load');
    const saveButton = get('save');
    const results = get('results');
    const entryRows = get('entries');
    let entries = [];
    let revision = 0;
    let dirty = false;
    let busy = false;
    let opened = false;
    let searchVersion = 0;
    let account = null;
    let accountVersion = 0;

    const validYear = input => input.value !== '' && input.validity.valid;
    const term = () => ({ academicYear: validYear(academicYear) ? academicYear.valueAsNumber : NaN, semester: Number(semester.value) });
    const sameTerm = (first, second) => first.academicYear === second.academicYear && first.semester === second.semester;
    const formatCode = code => window.formatCourseCodeDisplay(code);
    const messages = {
        admissionYear: 'ระบุปีที่เข้าศึกษาเพื่อเลือกเกณฑ์เรียนซ้ำ ขณะนี้ใช้ผลครั้งสุดท้ายเพื่อประมาณ GPAX',
        olderPolicy: 'ยังยืนยันข้อบังคับสำหรับปีที่เข้าศึกษานี้ไม่ได้ ระบบใช้ผลครั้งสุดท้ายเพื่อประมาณ GPAX',
        missingCredits: 'มีวิชาที่ได้เกรดแบบมีแต้มแต่ขาดหน่วยกิต กรุณาตรวจแล้วกรอกหน่วยกิตเพื่อรวมวิชานั้น',
        manualCredits: 'ผลประมาณการรวมหน่วยกิตที่คุณกรอกเอง',
        specialGrade: 'O เป็นสถานะพิเศษและไม่มีแต้มตัวเลขในเครื่องคำนวณ',
        mixedRetake: 'มีวิชาเรียนซ้ำที่ผลการเรียนเป็นทั้งเกรดแบบมีแต้มและ O หรือ S ควรตรวจการนับวิชานั้นกับทะเบียน',
        retakeCreditTie: 'พบเกรดสูงสุดเท่ากันแต่หน่วยกิตต่างกัน ผลประมาณการใช้หน่วยกิตจากครั้งล่าสุดที่ได้เกรดนั้น',
        legacyRetake: 'พบการเรียนซ้ำหลังเกรดที่อยู่นอกเงื่อนไขปกติของข้อบังคับเดิม ระบบใช้ผลครั้งสุดท้ายเพื่อประมาณ GPAX'
    };

    function make(tag, content) {
        const node = document.createElement(tag);
        if (content !== undefined) node.textContent = content;
        return node;
    }

    function message(id, content, error = false) {
        const node = get(id);
        node.textContent = content;
        node.dataset.error = String(error);
    }

    function markChanged() {
        dirty = true;
        message('storage-status', 'มีการแก้ไขที่ยังไม่ได้บันทึก');
    }

    function renderSummary() {
        const selected = term();
        const year = validYear(admissionYear) ? admissionYear.valueAsNumber : null;
        const actual = GradeCalculator.calculate(entries, selected, year);
        const projected = GradeCalculator.calculate(entries, selected, year, true);
        get('semester-actual').textContent = actual.semester.display;
        get('cumulative-actual').textContent = actual.cumulative.display;
        get('semester-predicted').textContent = projected.semesterUsesPrediction ? projected.semester.display : 'ยังไม่มีข้อมูล';
        get('cumulative-predicted').textContent = projected.usesPrediction ? projected.cumulative.display : 'ยังไม่มีข้อมูล';
        get('scope').textContent = validYear(academicYear)
            ? `GPAX รวมข้อมูลถึงเทอม ${selected.semester}/${selected.academicYear} · มีเกรดจริงที่บันทึกในรายการ ${actual.terms} ภาคเรียน`
            : 'ระบุปีการศึกษาและภาคเรียนที่ต้องการคำนวณ';
        get('policy').textContent = year >= 2566
            ? 'ข้อบังคับ พ.ศ. 2566 · ใช้เกรดที่ดีที่สุดสำหรับวิชาเรียนซ้ำในการคำนวณ GPAX'
            : year >= 2546
                ? `ข้อบังคับ พ.ศ. ${year >= 2561 ? '2561' : '2546'} · ใช้ผลครั้งสุดท้ายสำหรับการเรียนซ้ำที่เข้าเงื่อนไข`
                : 'ปีที่เข้าศึกษาใช้เลือกว่า GPAX จะนับผลการเรียนซ้ำอย่างไร';
        const warnings = new Set([...actual.warnings, ...projected.warnings]);
        get('warnings').replaceChildren(...[...warnings].map(key => make('li', messages[key])));
    }

    function labeledCell(label, content) {
        const cell = make('td');
        cell.setAttribute('role', 'cell');
        if (label) {
            const caption = make('small', label);
            caption.className = 'grade-mobile-label';
            caption.setAttribute('aria-hidden', 'true');
            cell.append(caption);
        }
        cell.append(...content);
        return cell;
    }

    function gradeSelect(entry, key, label) {
        const select = make('select');
        select.setAttribute('aria-label', `${label} ${formatCode(entry.courseCode)}`);
        select.append(new Option('ยังไม่เลือก', ''), ...GradeCalculator.grades.map(grade => new Option(grade, grade)));
        select.value = entry[key] || '';
        select.addEventListener('change', () => {
            entry[key] = select.value || null;
            markChanged();
            renderSummary();
        });
        return select;
    }

    function creditsControl(entry) {
        if (entry.catalogCredits !== null) return [make('span', String(entry.catalogCredits))];
        const input = make('input');
        input.type = 'number';
        input.min = '0';
        input.max = '999.999';
        input.step = '0.001';
        input.inputMode = 'decimal';
        input.value = entry.manualCredits ?? '';
        input.placeholder = 'กรอกเอง';
        input.setAttribute('aria-label', `หน่วยกิตที่กรอกเอง ${formatCode(entry.courseCode)}`);
        input.addEventListener('input', () => {
            const units = GradeCalculator.creditUnits(input.value);
            const invalid = input.validity.badInput || (input.value !== '' && units === null);
            input.setCustomValidity(invalid ? 'ใช้หน่วยกิต 0–999.999 และทศนิยมไม่เกิน 3 ตำแหน่ง' : '');
            entry.manualCredits = invalid || units === null ? null : units / 1000;
            markChanged();
            renderSummary();
        });
        return [input, make('small', 'แค็ตตาล็อกไม่มีหน่วยกิตที่ใช้คำนวณได้')];
    }

    function renderEntries() {
        const selected = term();
        const rows = entries.filter(entry => sameTerm(entry, selected))
            .sort((first, second) => first.courseCode.localeCompare(second.courseCode));
        get('empty').hidden = rows.length > 0;
        get('table-wrap').hidden = rows.length === 0;
        entryRows.replaceChildren(...rows.map(entry => {
            const row = make('tr');
            row.setAttribute('role', 'row');
            const source = make('small', `Oracle · ${entry.source.table} · ID ${entry.courseId}`);
            const remove = make('button', 'ลบ');
            remove.type = 'button';
            remove.setAttribute('aria-label', `ลบ ${formatCode(entry.courseCode)}`);
            remove.addEventListener('click', () => {
                entries = entries.filter(item => item !== entry);
                markChanged();
                render();
                get('query').focus();
            });
            row.append(
                labeledCell('', [make('strong', formatCode(entry.courseCode)), make('div', entry.courseName), source]),
                labeledCell('หน่วยกิต', creditsControl(entry)),
                labeledCell('เกรดจริง', [gradeSelect(entry, 'actualGrade', 'เกรดจริง')]),
                labeledCell('เกรดคาดการณ์', [gradeSelect(entry, 'predictedGrade', 'เกรดคาดการณ์')]),
                labeledCell('', [remove])
            );
            return row;
        }));
    }

    function render() {
        const selected = term();
        const terms = new Map(entries.map(entry => [`${entry.semester}/${entry.academicYear}`, entry]));
        const buttons = [...terms].sort(([, first], [, second]) =>
            first.academicYear - second.academicYear || first.semester - second.semester).map(([label, entry]) => {
            const button = make('button', label);
            button.type = 'button';
            button.setAttribute('aria-pressed', String(sameTerm(selected, entry)));
            button.addEventListener('click', () => {
                academicYear.value = entry.academicYear;
                semester.value = entry.semester;
                changeTerm();
                academicYear.focus();
            });
            return button;
        });
        get('saved-terms').replaceChildren(...buttons);
        renderEntries();
        renderSummary();
    }

    function changeTerm() {
        searchVersion++;
        results.replaceChildren();
        results.hidden = true;
        message('course-status', '');
        render();
    }

    get('search').addEventListener('submit', async event => {
        event.preventDefault();
        if (!validYear(academicYear)) {
            message('course-status', 'กรุณาระบุปีการศึกษาและภาคเรียนก่อนเพิ่มรายวิชา', true);
            academicYear.focus();
            return;
        }
        const query = get('query').value.trim().toLowerCase();
        if (!query) return;
        const request = ++searchVersion;
        results.hidden = true;
        results.replaceChildren();
        message('course-status', 'กำลังค้นหารายวิชา…');
        try {
            const catalog = await getMasterCourseCatalog();
            if (request !== searchVersion) return;
            if (catalog.metadata && catalog.metadata.dataStatus !== 'COURSE_ONLY') {
                message('course-status', AcademicStatus.message(catalog.metadata, { scope: 'catalog' }));
                get('course-status').append(AcademicStatus.disclosure(catalog.metadata));
                return;
            }
            if (catalog.source?.provider !== 'oracle' || catalog.source?.table !== 'EXP_COURSE') {
                throw new Error(AcademicStatus.message());
            }
            const codeQuery = normalizeCourseCodeKey(query);
            const matching = catalog.rows.filter(row => row.COURSEID && (row.COURSENAME || row.COURSENAMEENG)
                && (normalizeCourseCodeKey(row.COURSECODE).includes(codeQuery)
                    || [row.COURSENAME, row.COURSENAMEENG].some(name => String(name || '').toLowerCase().includes(query))));
            matching.sort((first, second) => Number(normalizeCourseCodeKey(second.COURSECODE) === codeQuery)
                - Number(normalizeCourseCodeKey(first.COURSECODE) === codeQuery) || first.COURSECODE.localeCompare(second.COURSECODE));
            const courses = matching.slice(0, 30);
            results.replaceChildren(...courses.map(row => {
                const listItem = make('li');
                const courseCode = normalizeCourseCodeKey(row.COURSECODE);
                const catalogCredits = GradeCalculator.creditUnits(row.CATALOG_CREDITS) === null ? null : row.CATALOG_CREDITS;
                const course = { courseId: row.COURSEID, courseCode, courseName: row.COURSENAME || row.COURSENAMEENG,
                    catalogCredits, source: catalog.source };
                const details = make('span', `${formatCode(courseCode)} · ${course.courseName} · ${catalogCredits ?? 'ไม่พบ'} หน่วยกิต`);
                const button = make('button', 'เพิ่ม');
                button.type = 'button';
                button.setAttribute('aria-label', `เพิ่ม ${formatCode(courseCode)}`);
                button.addEventListener('click', () => {
                    const updated = GradeCalculator.addCourse(entries, term(), course);
                    if (!updated) return message('course-status', 'รายวิชานี้อยู่ในภาคเรียนที่เลือกแล้ว', true);
                    entries = updated;
                    markChanged();
                    message('course-status', `เพิ่ม ${formatCode(courseCode)} แล้ว`);
                    render();
                });
                listItem.append(details, button);
                return listItem;
            }));
            results.hidden = courses.length === 0;
            message('course-status', !matching.length ? AcademicStatus.catalogMiss(catalog.metadata || { dataStatus: 'COURSE_ONLY' })
                : matching.length > courses.length ? `แสดง ${courses.length} จาก ${matching.length} รายวิชา กรุณาระบุคำค้นให้ชัดขึ้น`
                    : `พบ ${courses.length} รายวิชา`);
            if (catalog.metadata) get('course-status').append(AcademicStatus.disclosure(catalog.metadata));
        } catch (error) {
            if (request === searchVersion) message('course-status', error.message || 'โหลดแค็ตตาล็อกไม่สำเร็จ กรุณาลองใหม่', true);
        }
    });

    function setBusy(value) {
        busy = value;
        loadButton.disabled = value;
        saveButton.disabled = value;
        for (const panel of page.querySelectorAll('.grade-panel')) panel.inert = value;
    }

    async function store(save, silent = false) {
        if (busy) return;
        const active = verifiedStudentSession?.userId;
        if (!active || !supabaseClient) {
            if (!silent) message('storage-status', 'กรุณาเข้าสู่ระบบเพื่อบันทึกหรือโหลดเกรด', true);
            return;
        }
        if (!save && dirty && !window.confirm('โหลดรายการล่าสุดและแทนที่การแก้ไขที่ยังไม่ได้บันทึกหรือไม่?')) return;
        if (save) {
            const invalid = page.querySelector('input:invalid:not([type="search"])');
            if (invalid) {
                invalid.reportValidity();
                return;
            }
        }
        const version = accountVersion;
        setBusy(true);
        message('storage-status', save ? 'กำลังบันทึกเกรด…' : 'กำลังโหลดเกรด…');
        try {
            const { data, error } = await supabaseClient.auth.getSession();
            const session = data?.session;
            if (error || session?.user?.id !== active || !session?.access_token || verifiedStudentSession?.userId !== active) {
                throw new Error('เซสชันหมดอายุหรือบัญชีเปลี่ยน กรุณาเข้าสู่ระบบอีกครั้ง');
            }
            const url = new URL(`${window.aiChatConfig.apiBaseUrl.replace(/\/$/, '')}/api/grades`);
            const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
            if ((!local && url.protocol !== 'https:') || url.username || url.password) {
                throw new Error('ระบบเกรดต้องใช้ HTTPS สำหรับ Backend ที่อยู่นอกเครื่อง');
            }
            const response = await fetch(url.href, {
                method: save ? 'PUT' : 'GET',
                headers: { Authorization: `Bearer ${session.access_token}`, ...(save ? { 'Content-Type': 'application/json' } : {}) },
                ...(save ? { body: JSON.stringify({ revision, admissionYear: admissionYear.valueAsNumber || null, entries }) } : {}),
                cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20000)
            });
            const result = await response.json().catch(() => null);
            if (version !== accountVersion || verifiedStudentSession?.userId !== active) return;
            if (!response.ok || result?.status !== 'success') throw new Error(result?.error || 'ระบบจัดเก็บเกรดตอบกลับไม่สำเร็จ');
            revision = result.revision;
            dirty = false;
            if (!save) {
                entries = result.entries;
                admissionYear.value = result.admissionYear ?? '';
                if (!entries.some(entry => sameTerm(entry, term())) && entries.length) {
                    const latest = entries.at(-1);
                    academicYear.value = latest.academicYear;
                    semester.value = latest.semester;
                }
                changeTerm();
            }
            message('storage-status', save ? 'บันทึกเกรดทุกภาคเรียนแล้ว' : revision ? 'โหลดข้อมูลเกรดแล้ว' : 'ยังไม่มีข้อมูลเกรดที่บันทึก');
        } catch (error) {
            if (version === accountVersion) message('storage-status', error.message || 'เชื่อมต่อระบบจัดเก็บเกรดไม่สำเร็จ', true);
        } finally {
            if (version === accountVersion) setBusy(false);
        }
    }

    academicYear.addEventListener('input', changeTerm);
    semester.addEventListener('change', changeTerm);
    admissionYear.addEventListener('input', () => {
        markChanged();
        renderSummary();
    });
    loadButton.addEventListener('click', () => store(false));
    saveButton.addEventListener('click', () => store(true));
    get('menu').addEventListener('click', () => {
        if (opened) return;
        opened = true;
        account = verifiedStudentSession?.userId ?? null;
        store(false, true);
    });
    supabaseClient?.auth.onAuthStateChange((_event, session) => {
        const next = session?.user?.id ?? null;
        if (account === next) return;
        account = next;
        accountVersion++;
        opened = false;
        entries = [];
        revision = 0;
        dirty = false;
        admissionYear.value = '';
        academicYear.value = '';
        semester.value = '1';
        get('query').value = '';
        message('storage-status', '');
        setBusy(false);
        changeTerm();
    });
    render();
});
