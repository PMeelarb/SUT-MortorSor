// ข้อความสถานะข้อมูลการเรียนที่ผู้ใช้เห็น: ห้ามใส่ชื่อระบบ ฐานข้อมูล ชื่อตาราง หรือเวลาซิงก์
(function () {
    const labels = {
        VERIFIED_CURRENT: 'เปิดสอนจริง',
        HISTORICAL_REFERENCE: 'จำลองจากข้อมูลย้อนหลัง',
        COURSE_ONLY: 'พบรายวิชา',
        NOT_FOUND: 'ไม่พบข้อมูล',
        NOT_SYNCED: 'ยังไม่มีข้อมูล',
        SOURCE_UNAVAILABLE: 'โหลดข้อมูลไม่ได้',
        UNKNOWN: 'ยังยืนยันสถานะข้อมูลไม่ได้'
    };

    function term(year, semester, english = false) {
        if (year && semester) return english ? `academic year ${year}, term ${semester}` : `ปีการศึกษา ${year} ภาคเรียนที่ ${semester}`;
        if (semester) return english ? `term ${semester}` : `ภาคเรียนที่ ${semester}`;
        return '';
    }

    function catalogMiss(metadata) {
        const dataStatus = metadata?.dataStatus === 'COURSE_ONLY' ? 'NOT_FOUND' : metadata?.dataStatus;
        return message({ ...metadata, dataStatus }, { scope: 'catalog' });
    }

    function message(metadata = {}, { scope = 'offerings', english = false } = {}) {
        metadata ||= {};
        const period = term(metadata.targetAcademicYear, metadata.targetSemester, english);
        const forPeriod = period ? (english ? ` for ${period}` : `สำหรับ${period}`) : '';
        const subject = { catalog: ['รายวิชา', 'courses'], plan: ['แผนการเรียน', 'study plan'], structure: ['โครงสร้างหลักสูตร', 'curriculum structure'] }[scope]
            || ['ข้อมูลเปิดสอนที่ยืนยันแล้ว', 'verified offerings'];
        switch (metadata.dataStatus) {
            case 'VERIFIED_CURRENT':
                return english ? `Verified offerings found${forPeriod}.` : `พบข้อมูลเปิดสอนที่ยืนยันแล้ว${forPeriod}`;
            case 'HISTORICAL_REFERENCE': {
                const period = term(metadata.sourceAcademicYear, metadata.sourceSemester, english);
                return english
                    ? `The timetable uses historical meeting times${period ? ` (${period})` : ''} for simulation only. It is not the actual timetable for the target term.`
                    : `ตารางที่แสดงใช้ข้อมูลเวลาเรียนย้อนหลัง${period ? ` ${period}` : ''} เพื่อทดลองจัดตารางเท่านั้น ไม่ใช่ตารางเปิดสอนจริงของเทอมเป้าหมาย`;
            }
            case 'COURSE_ONLY':
                if (scope === 'catalog') return english ? 'Course catalog data found.' : 'พบข้อมูลทะเบียนรายวิชา';
                if (scope === 'structure') return english ? 'Curriculum structure found.' : 'พบข้อมูลโครงสร้างหลักสูตร';
                if (scope === 'plan') return english ? 'Study plan data found.' : 'พบข้อมูลแผนการเรียนตามหลักสูตร';
                return english ? `Course records found, but no verified meeting times${forPeriod}.` : `พบรายวิชา แต่ยังไม่พบเวลาเรียนที่ตรวจสอบได้${forPeriod}`;
            case 'NOT_FOUND':
                return english ? `No ${subject[1]} found${forPeriod}.` : `ยังไม่พบ${subject[0]}${forPeriod}`;
            case 'NOT_SYNCED':
                return english ? `Data${forPeriod} is not available in the system yet.` : `ระบบยังไม่มีข้อมูล${forPeriod}`;
            case 'SOURCE_UNAVAILABLE':
                return english ? 'Academic data could not be loaded. Please try again.' : 'โหลดข้อมูลการเรียนไม่ได้ กรุณาลองใหม่';
            default:
                return english ? 'The academic data status could not be verified.' : labels.UNKNOWN;
        }
    }

    function lines(metadata, options) {
        if (!metadata) return [];
        const result = [];
        if (metadata.targetDataStatus && metadata.targetDataStatus !== metadata.dataStatus) {
            result.push(message({ ...metadata, dataStatus: metadata.targetDataStatus }, options));
        }
        const references = metadata.references || [];
        if (metadata.dataStatus !== 'HISTORICAL_REFERENCE' || !references.length) result.push(message(metadata, options));
        for (const reference of references) result.push(message(reference, options));
        return result;
    }

    // คำตอบที่บันทึกไว้ก่อนหน้านี้มีชื่อระบบติดอยู่ ลบเฉพาะวลีที่ระบบเคยเขียนเอง
    // ไม่ลบคำว่า Oracle ทั่วไป เพราะนักศึกษาอาจถามเรื่องฐานข้อมูลเป็นเนื้อหาวิชา
    function withoutSourceNames(text) {
        return String(text ?? '')
            .replace(/[ \t]*\[oracle-[\w-]+\]/g, '')
            .replace(/ \(Oracle EXP_[A-Z_]+\)/g, '')
            .replace(/(เวลาเรียนย้อนหลัง)จาก Oracle/g, '$1')
            .replace(/(\(ปีหลักสูตร \d+\)) จาก Oracle (?=มีดังนี้)/g, '$1 ')
            .replace(/(โครงสร้างหลักสูตรของคุณ)ใน Oracle/g, '$1')
            .replace(/แผนการเรียนยังไม่ครบ Oracle ยัง/g, 'แผนการเรียนยังไม่ครบ ระบบยัง')
            .replace(/^Oracle (?=มีแผนการเรียนชั้นปี)/gm, '')
            .replace(/ จากฐานข้อมูลที่ระบบตรวจสอบ|ในฐานข้อมูลที่ระบบตรวจสอบ/g, '')
            .replace(/ยังไม่ได้ซิงก์เข้า Academic Mirror/g, 'ยังไม่มีในระบบ');
    }

    const api = { message, term, lines, catalogMiss, withoutSourceNames, label: metadata => labels[metadata?.dataStatus] || labels.UNKNOWN };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else globalThis.AcademicStatus = api;
})();
