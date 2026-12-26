// ==========================================
// รหัสที่แสดง: บัญชีที่สมัครเองมี key แบบ U-<Auth UID> แต่เพื่อนรู้จักจากรหัสนักศึกษาที่กรอกตอนสมัคร
// (profile_directory.reported_student_id, migration 005) รหัสนี้ยังไม่ผ่านการยืนยัน ใช้แสดงและค้นหาเท่านั้น
// ทุกการทำงาน (เพิ่มเพื่อน, DM, สมาชิกกลุ่ม) ยังใช้ student_id เดิม
// ==========================================
// key แบบ U-... เป็นค่าภายใน ไม่แสดงให้ผู้ใช้เห็น: แสดงชื่อและรหัสนักศึกษาแทน
const studentDirectory = new Map();
const isAccountKey = key => /^U-[0-9A-F]{32}$/.test(key || '');
function rememberStudentIds(rows) {
    for (const row of rows || []) {
        if (!row?.student_id) continue;
        const known = studentDirectory.get(row.student_id) || {};
        const name = `${row.first_name || ''} ${row.last_name || ''}`.trim();
        studentDirectory.set(row.student_id, {
            id: row.reported_student_id || known.id || (isAccountKey(row.student_id) ? '' : row.student_id),
            name: name || known.name || ''
        });
    }
}
// รหัสนักศึกษาที่แสดงได้ หรือ '' ถ้าบัญชีไม่มีรหัส
function studentIdLabel(key) {
    const session = typeof verifiedStudentSession === 'undefined' ? null : verifiedStudentSession;
    if (key && key === session?.studentId && session.reportedStudentId) return session.reportedStudentId;
    return studentDirectory.get(key)?.id ?? (isAccountKey(key) ? '' : key || '');
}
function studentName(key) {
    return studentDirectory.get(key)?.name || '';
}
// ข้อความบรรทัดเดียว: "ชื่อ (รหัส)" หรือเท่าที่มี
function personLabel(key) {
    const id = studentIdLabel(key);
    const name = studentName(key);
    return name && id ? `${name} (${id})` : name || id || 'ผู้ใช้ไม่ระบุชื่อ';
}
// สองบรรทัดสำหรับการ์ด: บรรทัดแรกรหัส (ถ้ามี) บรรทัดสองชื่อ; ไม่มีรหัสก็ขึ้นชื่ออย่างเดียว
function personLines(key) {
    const id = studentIdLabel(key);
    const name = studentName(key) || 'ไม่ระบุชื่อ';
    return id ? [id, name] : [name, ''];
}
// ตัวอักษรในวงกลม: ข้ามสระหน้า (เ แ โ ใ ไ) ให้ได้พยัญชนะตัวแรก
function avatarLetter(text) {
    return String(text || '?').trim().replace(/^[เแโใไ]/, '').charAt(0).toUpperCase() || '?';
}
async function loadStudentIdLabels(keys) {
    const missing = [...new Set(keys)].filter(key => key && !studentDirectory.has(key));
    if (!missing.length) return;
    const { data, error } = await supabaseClient.from('profile_directory')
        .select('student_id, first_name, last_name, reported_student_id').in('student_id', missing);
    if (error) throw error;
    rememberStudentIds(data);
}

// ==========================================
// 2. ฟังก์ชันส่งข้อความแชทเข้าห้องรวม / ห้องส่วนตัว
// ==========================================
async function sendCommunityMessage() {
    const inputEl = document.getElementById('community-msg-input');
    if (!inputEl) return;
    
    const msg = inputEl.value.trim();
    if (!msg) return; 

    if (!currentChatRoomId) {
        window.showAppNotice('กรุณาเลือกห้องแชทเพื่อนด้านซ้ายมือก่อนส่งข้อความครับ');
        return;
    }

    const studentId = localStorage.getItem('sut_student_id');
    const originalText = inputEl.value;
    
    // เคลียร์ช่องพิมพ์ทันทีให้รู้สึกว่าส่งแล้ว
    inputEl.value = ''; 

    try {
        const { error } = await supabaseClient.from('chat_messages').insert([
            { room_id: currentChatRoomId, sender_id: studentId, message: msg }
        ]);
        
        if (error) {
            inputEl.value = originalText; // ถ้าเน็ตหลุด/ส่งไม่สำเร็จ คืนข้อความกลับมาให้
            throw error;
        }
    } catch (err) {
        console.error("Send message error:", err);
        window.showAppNotice('ส่งข้อความไม่สำเร็จ: ' + err.message);
    }
}

window.openModal = function(id) { document.getElementById(id).style.display = 'flex'; };
window.closeModal = function(id) { document.getElementById(id).style.display = 'none'; };
window.onclick = function(event) { if (event.target.classList.contains('chat-modal')) event.target.style.display = "none"; };

