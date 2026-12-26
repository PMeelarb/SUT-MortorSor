// ==========================================
// รหัสที่แสดง: บัญชีที่สมัครเองมี key แบบ U-<Auth UID> แต่เพื่อนรู้จักจากรหัสนักศึกษาที่กรอกตอนสมัคร
// (profile_directory.reported_student_id, migration 005) รหัสนี้ยังไม่ผ่านการยืนยัน ใช้แสดงและค้นหาเท่านั้น
// ทุกการทำงาน (เพิ่มเพื่อน, DM, สมาชิกกลุ่ม) ยังใช้ student_id เดิม
// ==========================================
const studentIdLabels = new Map();
function rememberStudentIds(rows) {
    for (const row of rows || []) {
        if (row?.student_id) studentIdLabels.set(row.student_id, row.reported_student_id || row.student_id);
    }
}
function studentIdLabel(key) {
    const session = typeof verifiedStudentSession === 'undefined' ? null : verifiedStudentSession;
    if (key && key === session?.studentId && session.reportedStudentId) return session.reportedStudentId;
    return studentIdLabels.get(key) || key;
}
async function loadStudentIdLabels(keys) {
    const missing = [...new Set(keys)].filter(key => key && !studentIdLabels.has(key));
    if (!missing.length) return;
    const { data, error } = await supabaseClient.from('profile_directory')
        .select('student_id, reported_student_id').in('student_id', missing);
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

