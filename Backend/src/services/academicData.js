// Shared validation for retrieved Oracle facts and AI course actions.
const DAYS = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์'];

class AdvisorError extends Error {
    constructor(code, message, status = 422) {
        super(message);
        this.code = code;
        this.status = status;
    }
}

function courseKey(value) {
    return String(value ?? '').replace(/\s+/g, '').toUpperCase();
}

function dayName(value) {
    const text = String(value ?? '').trim().replace(/^วัน/, '');
    const english = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'];
    if (DAYS.includes(text)) return text;
    if (text === 'พฤหัส') return 'พฤหัสบดี';
    const index = english.indexOf(text.toUpperCase());
    return index < 0 ? null : DAYS[index];
}

function timeMinutes(value) {
    const match = /^(\d{1,2}):(\d{2})(?::00)?$/.exec(String(value ?? '').trim());
    if (!match) return null;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours > 24 || minutes > 59 || (hours === 24 && minutes !== 0)) return null;
    return hours * 60 + minutes;
}

function creditValue(value) {
    // Oracle may store COURSEUNIT as either NUMBER or text such as 3(3-0-6).
    const match = /^(\d+(?:\.\d+)?)(?:\s*\([^)]*\))?$/.exec(String(value ?? '').trim());
    return match ? Number(match[1]) : null;
}

function clockTime(value) {
    const minutes = timeMinutes(value);
    if (minutes === null) return null;
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function verifiedMeetingTimes(meetings) {
    return Array.isArray(meetings) && meetings.length > 0
        && meetings.every(meeting => {
            const start = timeMinutes(meeting.start);
            const end = timeMinutes(meeting.end);
            return DAYS.includes(meeting.day) && start !== null && end !== null && start < end;
        });
}

function completeOffering(course) {
    return Boolean(course.classId && course.section && course.courseCode && course.courseName)
        && creditValue(course.credits) !== null && verifiedMeetingTimes(course.meetings);
}

const ORACLE_SOURCE = Object.freeze({ sourceSystem: 'ORACLE', originalSource: 'ORACLE' });
// Published snapshot of Oracle data on Supabase. lastSyncedAt is added per read from the snapshot.
const MIRROR_SOURCE = Object.freeze({ sourceSystem: 'SUPABASE', originalSource: 'ORACLE' });

function academicMetadata(source = {}, context = {}, evidence = {}) {
    const sourceSystem = ['ORACLE', 'SUPABASE'].includes(source.sourceSystem) ? source.sourceSystem : 'UNKNOWN';
    const originalSource = sourceSystem === 'ORACLE' || source.originalSource === 'ORACLE' ? 'ORACLE' : 'UNKNOWN';
    let dataStatus = 'UNKNOWN';
    if (evidence.unavailable) dataStatus = 'SOURCE_UNAVAILABLE';
    // Only confirmed snapshot coverage can establish that the mirror has not synced this scope.
    else if (sourceSystem === 'SUPABASE' && evidence.synced === false) dataStatus = 'NOT_SYNCED';
    else if (evidence.current) dataStatus = 'VERIFIED_CURRENT';
    else if (evidence.historical) dataStatus = 'HISTORICAL_REFERENCE';
    else if (evidence.found) dataStatus = 'COURSE_ONLY';
    else if (evidence.searched) dataStatus = 'NOT_FOUND';
    return {
        sourceSystem, originalSource, targetAcademicYear: context.academicYear ?? null,
        targetSemester: context.semester ?? null, dataStatus,
        sourceAcademicYear: evidence.sourceAcademicYear ?? (evidence.current ? context.academicYear ?? null : null),
        sourceSemester: evidence.sourceSemester ?? (evidence.current ? context.semester ?? null : null),
        isHistoricalReference: dataStatus === 'HISTORICAL_REFERENCE',
        ...(source.lastSyncedAt ? { lastSyncedAt: source.lastSyncedAt } : {})
    };
}

function offeringMetadata(source, context, { offerings, found, published, unavailable, synced } = {}) {
    const usable = (offerings || []).filter(completeOffering);
    const current = (offerings || []).some(group => !group.reference && group.classId && verifiedMeetingTimes(group.meetings));
    const references = [...new Map(usable.filter(group => group.reference).map(group => [
        JSON.stringify([group.sourceAcademicYear, group.sourceSemester]),
        academicMetadata(source, context, { historical: true, sourceAcademicYear: group.sourceAcademicYear,
            sourceSemester: group.sourceSemester })
    ])).values()];
    const metadata = academicMetadata(source, context, { current, found, unavailable, synced, historical: references.length > 0,
        searched: published !== undefined,
        sourceAcademicYear: !current && references.length === 1 ? references[0].sourceAcademicYear : null,
        sourceSemester: !current && references.length === 1 ? references[0].sourceSemester : null });
    if (['NOT_SYNCED', 'SOURCE_UNAVAILABLE'].includes(metadata.dataStatus)) return metadata;
    const targetDataStatus = current ? 'VERIFIED_CURRENT'
        : published === false || references.length > 0 ? 'NOT_FOUND' : found ? 'COURSE_ONLY' : metadata.dataStatus;
    return { ...metadata, targetDataStatus, references };
}

// The driver code only: messages can contain hosts, user names or SQL.
function logConnectFailure(source, error) {
    const code = typeof error?.code === 'string' && /^[A-Za-z0-9_-]{2,40}$/.test(error.code) ? error.code : 'timeout/unknown';
    console.warn(`[${source}] CONNECT_FAILED`, code);
}

async function connectAcademic(database) {
    try {
        return await database.oracledb.getConnection();
    } catch (error) {
        logConnectFailure('oracle', error);
        throw new AdvisorError('SOURCE_UNAVAILABLE', 'เชื่อมต่อแหล่งข้อมูลการเรียนไม่ได้ กรุณาลองใหม่', 503);
    }
}

module.exports = { AdvisorError, DAYS, courseKey, dayName, timeMinutes, clockTime, creditValue, completeOffering,
    ORACLE_SOURCE, MIRROR_SOURCE, academicMetadata, offeringMetadata, connectAcademic, logConnectFailure, verifiedMeetingTimes };
