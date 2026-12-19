(function () {
    const labels = {
        VERIFIED_CURRENT: 'เปิดสอนจริง',
        HISTORICAL_REFERENCE: 'จำลองจากข้อมูลย้อนหลัง',
        COURSE_ONLY: 'พบรายวิชา',
        NOT_FOUND: 'ไม่พบข้อมูล',
        NOT_SYNCED: 'ยังไม่ได้ซิงก์',
        SOURCE_UNAVAILABLE: 'เชื่อมต่อแหล่งข้อมูลไม่ได้',
        UNKNOWN: 'ยังยืนยันสถานะข้อมูลไม่ได้'
    };
    const systems = { ORACLE: 'Oracle', SUPABASE: 'Supabase Academic Mirror' };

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
                const origin = metadata.originalSource === 'ORACLE' ? (english ? ' from Oracle' : 'จาก Oracle') : '';
                return english
                    ? `The timetable uses historical meeting times${origin}${period ? ` (${period})` : ''} for simulation only. It is not the actual timetable for the target term.`
                    : `ตารางที่แสดงใช้ข้อมูลเวลาเรียนย้อนหลัง${origin}${period ? ` ${period}` : ''} เพื่อทดลองจัดตารางเท่านั้น ไม่ใช่ตารางเปิดสอนจริงของเทอมเป้าหมาย`;
            }
            case 'COURSE_ONLY':
                if (scope === 'catalog') return english ? 'Course catalog data found.' : 'พบข้อมูลทะเบียนรายวิชา';
                if (scope === 'structure') return english ? 'Curriculum structure found.' : 'พบข้อมูลโครงสร้างหลักสูตร';
                if (scope === 'plan') return english ? 'Study plan data found.' : 'พบข้อมูลแผนการเรียนตามหลักสูตร';
                return english ? `Course records found, but no verified meeting times${forPeriod}.` : `พบรายวิชา แต่ยังไม่พบเวลาเรียนที่ตรวจสอบได้${forPeriod}`;
            case 'NOT_FOUND':
                return english ? `No ${subject[1]} found${forPeriod} in the records checked.` : `ยังไม่พบ${subject[0]}${forPeriod} จากฐานข้อมูลที่ระบบตรวจสอบ`;
            case 'NOT_SYNCED':
                return english ? `Data${forPeriod} has not been synced to Academic Mirror yet.` : `ข้อมูล${forPeriod} ยังไม่ได้ซิงก์เข้า Academic Mirror`;
            case 'SOURCE_UNAVAILABLE':
                return english ? 'The academic data source is unavailable. Please try again.' : 'เชื่อมต่อแหล่งข้อมูลการเรียนไม่ได้ กรุณาลองใหม่';
            default:
                return english ? 'The academic data status could not be verified.' : labels.UNKNOWN;
        }
    }

    function details(metadata, english = false) {
        if (!metadata) return [];
        const backend = systems[metadata.sourceSystem];
        const source = metadata.originalSource === 'ORACLE' ? 'Oracle' : null;
        const periods = [...new Set([metadata, ...(metadata.references || [])]
            .map(source => term(source.sourceAcademicYear, source.sourceSemester, english)).filter(Boolean))];
        return [
            backend ? (english ? `Read from ${backend}` : `ระบบอ่านข้อมูลจาก ${backend}`)
                : (english ? 'Data source unverified' : 'ยังยืนยันฐานข้อมูลที่ระบบอ่านไม่ได้'),
            source
                ? (metadata.sourceSystem === 'SUPABASE' ? (english ? 'Copy sourced from Oracle' : 'สำเนาข้อมูลจาก Oracle')
                    : (english ? 'Original source Oracle' : 'ข้อมูลต้นทางจาก Oracle'))
                : (english ? 'Original source unverified' : 'ยังยืนยันแหล่งข้อมูลต้นทางไม่ได้'),
            ...(periods.length ? [english ? `Source terms ${periods.join(', ')}` : `ข้อมูลต้นทางของ${periods.join(', ')}`] : []),
            ...(metadata.lastSyncedAt ? [english ? `Last synced ${metadata.lastSyncedAt}` : `ซิงก์ล่าสุด ${metadata.lastSyncedAt}`] : [])
        ];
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

    function disclosure(metadata, title = 'แหล่งข้อมูล') {
        const container = document.createElement('details');
        const caption = document.createElement('summary');
        caption.textContent = title;
        const body = document.createElement('div');
        body.textContent = details(metadata).join(' · ');
        container.append(caption, body);
        return container;
    }

    const api = { message, details, term, lines, disclosure, catalogMiss, label: metadata => labels[metadata?.dataStatus] || labels.UNKNOWN };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else globalThis.AcademicStatus = api;
})();
