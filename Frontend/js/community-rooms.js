// ==========================================
// ระบบ Community Chat
// ==========================================
let currentChatRoomId = null;
let publicRoomId = null; 
let chatSubscription = null;
let base64GroupImage = null;

document.addEventListener('DOMContentLoaded', () => {
    const commInput = document.getElementById('community-msg-input');
    const commSendBtn = document.querySelector('.send-msg-btn');
    if (commInput && commSendBtn) {
        commSendBtn.addEventListener('click', sendCommunityMessage);
        commInput.addEventListener('keypress', e => { if (e.key === 'Enter') sendCommunityMessage(); });
    }
});

// ==========================================
// 📌 ฟังก์ชันปักหมุดแชท
// ==========================================
window.togglePinChat = function(roomId, event) {
    event.stopPropagation(); // ป้องกันไม่ให้คลิกปุ่มปักหมุดแล้วเด้งเปิดห้องแชท
    const myId = localStorage.getItem('sut_student_id');
    let pinned = JSON.parse(localStorage.getItem(`pinned_chats_${myId}`) || '[]');
    
    if (pinned.includes(roomId)) {
        pinned = pinned.filter(id => id !== roomId); // เลิกปักหมุด
    } else {
        pinned.push(roomId); // ปักหมุด
    }
    
    localStorage.setItem(`pinned_chats_${myId}`, JSON.stringify(pinned));
    loadChatRooms(); // รีเฟรชรายชื่อแชทใหม่เพื่อให้ห้องปักหมุดเด้งขึ้นบนสุด
};

// ==========================================
// 🔄 โหลดรายชื่อห้องแชท (อัปเกรด UI สไตล์ Messenger + ปักหมุด)
// ==========================================
async function loadChatRooms() {
    const myId = localStorage.getItem('sut_student_id');
    const sidebarList = document.querySelector('.chat-sidebar-left') || document.querySelector('div[style*="width: 250px"]');
    if (!myId) return;

    try {
        const { data: myMemberships, error: memberErr } = await supabaseClient.from('chat_room_members').select('room_id').eq('student_id', myId).eq('status', 'joined');
        if (memberErr) throw memberErr;

        // หัวรายการ "แชท" และกล่องรายชื่อห้อง (สไตล์อยู่ใน community.css)
        if (sidebarList) {
            sidebarList.innerHTML = `
                <div class="community-pane-title">แชท</div>
                <div id="room-list-container"></div>
            `;
        }
        
        const roomContainer = document.getElementById('room-list-container');
        if (!roomContainer) return;

        if (!myMemberships || myMemberships.length === 0) {
            roomContainer.innerHTML = '<div class="community-empty">ยังไม่มีการพูดคุย</div>';
        } else {
            const roomIds = myMemberships.map(m => m.room_id);
            const { data: rooms, error: roomErr } = await supabaseClient.from('chat_rooms').select('id, name, is_private, room_image').in('id', roomIds);
            if (roomErr) throw roomErr;

            // ดึงข้อมูลการปักหมุดจากความจำเบราว์เซอร์
            let pinnedChats = JSON.parse(localStorage.getItem(`pinned_chats_${myId}`) || '[]');
            
            // จัดเรียง: ปักหมุดขึ้นก่อน ตามด้วยแชทปกติ
            let sortedRooms = rooms.sort((a, b) => {
                let aPinned = pinnedChats.includes(a.id);
                let bPinned = pinnedChats.includes(b.id);
                if (aPinned && !bPinned) return -1;
                if (!aPinned && bPinned) return 1;
                return 0;
            });

            const dmFriendIds = sortedRooms.filter(room => room.name.startsWith('DM_'))
                .map(room => room.name.replace('DM_', '').split('_').find(id => id !== myId));
            await loadStudentIdLabels(dmFriendIds);

            sortedRooms.forEach(room => {
                const isPinned = pinnedChats.includes(room.id);
                const isActive = currentChatRoomId === room.id;
                let displayName = room.name;
                let avatarClass = room.is_private ? 'room-avatar--private' : 'room-avatar--public';
                let avatarHtml = room.is_private ? '<i class="fa-solid fa-lock" aria-hidden="true"></i>' : '<i class="fa-solid fa-users" aria-hidden="true"></i>';

                if (room.name.startsWith('DM_')) {
                    const ids = room.name.replace('DM_', '').split('_');
                    const friendId = ids[0] === myId ? ids[1] : ids[0];
                    displayName = studentIdLabel(friendId);
                    avatarClass = 'room-avatar--dm';
                    avatarHtml = `${escapeCourseHTML(displayName.charAt(0).toUpperCase())}<span class="room-avatar__online"></span>`;
                } else if (isGroupPicture(room.room_image)) {
                    // isGroupPicture รับเฉพาะ data:image/jpeg;base64 ที่มีแต่ตัวอักษร base64 จึงใส่ใน src ได้ปลอดภัย
                    avatarHtml = `<img src="${room.room_image}" alt="">`;
                }

                const pinLabel = isPinned ? 'เลิกปักหมุด' : 'ปักหมุด';
                roomContainer.insertAdjacentHTML('beforeend', `
                    <div class="chat-room-item${isActive ? ' is-active' : ''}${isPinned ? ' is-pinned' : ''}">
                        <div class="room-main">
                            <div class="room-avatar ${avatarClass}">${avatarHtml}</div>
                            <div class="room-text">
                                <span class="room-name">${escapeCourseHTML(displayName)}</span>
                                <span class="room-hint">แตะเพื่อเปิดแชท...</span>
                            </div>
                        </div>
                        <button type="button" class="room-pin" title="${pinLabel}" aria-label="${pinLabel}">
                            <i class="fa-solid fa-thumbtack" aria-hidden="true"></i>
                        </button>
                    </div>
                `);
                const roomItem = roomContainer.lastElementChild;
                roomItem.addEventListener('click', () => selectChatRoom(room.id, displayName));
                roomItem.querySelector('button').addEventListener('click', event => togglePinChat(room.id, event));
            });
        }
    } catch (err) { console.error("Error loading chat rooms:", err); } 
    finally { await loadFriendsData(); }
}

let currentRoomRole = 'member';
let currentRoomIsPrivate = false;
let currentActualRoomName = '';
let currentFriendIdInDM = '';

window.selectChatRoom = async function(roomId, roomName) {
    currentChatRoomId = roomId; 
    publicRoomId = roomId; 
    document.getElementById('current-room-title').innerText = roomName;
    
    const myId = localStorage.getItem('sut_student_id');
    const { data: memberData } = await supabaseClient.from('chat_room_members').select('role').eq('room_id', roomId).eq('student_id', myId).single();
    currentRoomRole = memberData ? memberData.role : 'member';
    
    const { data: roomData } = await supabaseClient.from('chat_rooms').select('is_private, name').eq('id', roomId).single();
    if(roomData) { currentRoomIsPrivate = roomData.is_private; currentActualRoomName = roomData.name; }

    document.getElementById('btn-group-info').style.display = 'block'; 
    await loadChatRooms(); 
    document.querySelector('.chat-history').innerHTML = `<div style="text-align:center; color:#999; margin-top:20px;">กำลังโหลดประวัติ...</div>`;
    await loadMessages(roomId);
    subscribeToChat(roomId);
};

async function loadMessages(roomId) {
    const { data: messages, error } = await supabaseClient.from('chat_messages').select('*').eq('room_id', roomId).order('created_at', { ascending: true });
    const chatBox = document.querySelector('.chat-history');
    if (chatBox) chatBox.innerHTML = ''; 
    if (messages?.length) await loadStudentIdLabels(messages.map(msg => msg.sender_id));
    if (messages && messages.length > 0) messages.forEach(msg => renderSingleMessage(msg));
}

// ==========================================
// 💬 ฟังก์ชันวาดข้อความแชท (รองรับการแสดงการ์ดแชร์ตารางเรียน)
// ==========================================
function renderSingleMessage(msg) {
    const chatBox = document.querySelector('.chat-history');
    if (!chatBox) return;

    const myId = localStorage.getItem('sut_student_id');
    const isMe = msg.sender_id === myId;

    const msgDiv = document.createElement('div');
    msgDiv.className = isMe ? 'community-msg is-mine' : 'community-msg';

    // เช็คว่าข้อความนี้เป็นการแชร์ตารางเรียน (ซ่อนโค้ดไว้ใต้คำว่า SYS_SHARE)
    if (msg.message && msg.message.startsWith('SYS_SHARE:')) {
        try {
            const jsonStr = msg.message.replace('SYS_SHARE:', '');
            const payload = JSON.parse(jsonStr);
            
            const headerHtml = isMe ? '' : `<strong class="community-msg__sender"><i class="fa-solid fa-user" aria-hidden="true"></i> ${escapeCourseHTML(studentIdLabel(msg.sender_id))}</strong>`;

            msgDiv.innerHTML = `
                ${headerHtml}
                <div class="share-card">
                    <div class="share-card__icon" aria-hidden="true">📅</div>
                    <div class="share-card__title">ตารางเรียนของ${isMe ? 'ฉัน' : 'เพื่อน'}</div>
                    <div class="share-card__meta">ปี ${escapeCourseHTML(payload.year)} เทอม ${escapeCourseHTML(payload.sem)}</div>
                    <button type="button">
                        <i class="fa-solid fa-download" aria-hidden="true"></i> ${isMe ? 'เช็คข้อมูลตาราง' : 'ดึงตารางนี้ลงระบบ'}
                    </button>
                </div>
            `;
            msgDiv.querySelector('button').addEventListener('click', () => importSharedSchedule(JSON.stringify(payload.courses), payload.year, payload.sem));
        } catch(e) {
            msgDiv.innerText = "แชร์ตารางเรียน (ข้อมูลขัดข้อง)";
        }
    } else {
        // ข้อความแชทปกติ
        if (isMe) {
            msgDiv.innerText = msg.message;
        } else {
            msgDiv.innerHTML = `<strong class="community-msg__sender">${escapeCourseHTML(studentIdLabel(msg.sender_id))}</strong>${escapeCourseHTML(msg.message)}`;
        }
    }

    chatBox.appendChild(msgDiv);
    chatBox.scrollTop = chatBox.scrollHeight;
}

function subscribeToChat(roomId) {
    if (chatSubscription) supabaseClient.removeChannel(chatSubscription);
    chatSubscription = supabaseClient
        .channel('public-room')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter: `room_id=eq.${roomId}` }, payload => { renderSingleMessage(payload.new); })
        .subscribe();
}

// ==========================================
// 🖼️ รูปกลุ่ม: ย่อเป็น JPEG 160×160 ในเบราว์เซอร์ก่อนเก็บลง chat_rooms.room_image
// (ฐานข้อมูลรับเฉพาะ JPEG แบบ data URL ไม่เกิน 150,000 ตัวอักษร ตาม migration 004)
// ==========================================
const GROUP_PICTURE_SIZE = 160;
const GROUP_PICTURE_MAX_LENGTH = 150000;
const GROUP_PICTURE_MAX_FILE_BYTES = 10 * 1024 * 1024;
let pendingGroupPicture = null;

function isGroupPicture(value) {
    return typeof value === 'string' && value.length <= GROUP_PICTURE_MAX_LENGTH && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value);
}

function makeGroupPicture(file) {
    return new Promise((resolve, reject) => {
        if (!file || !String(file.type).startsWith('image/')) return reject(new Error('กรุณาเลือกไฟล์รูปภาพครับ'));
        if (file.size > GROUP_PICTURE_MAX_FILE_BYTES) return reject(new Error('รูปใหญ่เกิน 10 MB ครับ'));
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => {
            URL.revokeObjectURL(url);
            const side = Math.min(image.naturalWidth, image.naturalHeight);
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = GROUP_PICTURE_SIZE;
            const context = canvas.getContext('2d');
            context.fillStyle = '#ffffff'; // พื้นโปร่งใสของ PNG จะเป็นสีขาวแทนสีดำ
            context.fillRect(0, 0, GROUP_PICTURE_SIZE, GROUP_PICTURE_SIZE);
            context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side, 0, 0, GROUP_PICTURE_SIZE, GROUP_PICTURE_SIZE);
            const picture = canvas.toDataURL('image/jpeg', 0.82);
            if (!isGroupPicture(picture)) return reject(new Error('แปลงรูปไม่สำเร็จ กรุณาลองรูปอื่นครับ'));
            resolve(picture);
        };
        image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('เปิดไฟล์รูปนี้ไม่ได้ กรุณาลองรูปอื่นครับ')); };
        image.src = url;
    });
}

function showNewGroupPicturePreview() {
    const preview = document.getElementById('group-image-preview');
    if (!preview) return;
    const icon = preview.querySelector('i');
    let image = preview.querySelector('img');
    if (!pendingGroupPicture) {
        image?.remove();
        if (icon) icon.style.display = '';
        return;
    }
    if (!image) {
        image = document.createElement('img');
        image.alt = '';
        image.style.cssText = 'width: 100%; height: 100%; object-fit: cover;';
        preview.appendChild(image);
    }
    image.src = pendingGroupPicture;
    if (icon) icon.style.display = 'none';
}

window.previewGroupImage = async function(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = ''; // เลือกรูปเดิมซ้ำได้
    if (!file) return;
    try {
        pendingGroupPicture = await makeGroupPicture(file);
        showNewGroupPicturePreview();
    } catch (error) { window.showAppNotice(error.message); }
};

window.createNewGroup = async function() {
    const nameInput = document.getElementById('new-group-name');
    const typeSelect = document.getElementById('new-group-type');
    if (!nameInput || nameInput.value.trim() === '') { window.showAppNotice('⚠️ กรุณากรอกชื่อกลุ่มครับ'); return; }

    const groupName = nameInput.value.trim();
    const isPrivate = typeSelect ? typeSelect.value === 'private' : false; 
    const studentId = localStorage.getItem('sut_student_id');

    try {
        const { data: newRoom, error: roomError } = await supabaseClient.from('chat_rooms').insert([{ name: groupName, is_private: isPrivate, created_by: studentId, room_image: pendingGroupPicture }]).select().single();
        if (roomError) throw roomError;
        const { error: memberError } = await supabaseClient.from('chat_room_members').insert([{ room_id: newRoom.id, student_id: studentId, role: 'admin', status: 'joined' }]);
        if (memberError) throw memberError;

        showSuccessModal('สำเร็จ!', `สร้างกลุ่ม "${groupName}" สำเร็จ!`);
        document.getElementById('modal-create-group').style.display = 'none';
        nameInput.value = '';
        pendingGroupPicture = null;
        showNewGroupPicturePreview();
        loadChatRooms();
    } catch (error) { window.showAppNotice("เกิดข้อผิดพลาดในการสร้างกลุ่ม: " + error.message); }
};

window.searchCommunity = async function() {
    const searchInput = document.getElementById('search-community-input');
    const resultsContainer = document.getElementById('search-community-results');
    const searchBtn = document.getElementById('btn-run-search');
    
    if (!searchInput || !resultsContainer) return;
    const keyword = searchInput.value.trim();
if (!keyword) { 
    showErrorModal('ข้อมูลไม่ครบถ้วน', 'กรุณาพิมพ์รหัสนักศึกษาหรือชื่อกลุ่มในช่องค้นหาครับ');
    return; 
}
    const myStudentId = localStorage.getItem('sut_student_id');
    const originalText = searchBtn.innerText;
    searchBtn.innerText = 'กำลังค้นหา...';
    searchBtn.disabled = true;

    try {
        const pattern = JSON.stringify(`%${keyword.replace(/[\\%_]/g, '\\$&')}%`);
        const { data: users, error: userError } = await supabaseClient.from('profile_directory')
            .select('student_id, first_name, last_name, reported_student_id').neq('student_id', myStudentId)
            .or(`student_id.ilike.${pattern},reported_student_id.ilike.${pattern},first_name.ilike.${pattern},last_name.ilike.${pattern}`).limit(10);
        if (userError) throw userError;
        rememberStudentIds(users);

        const { data: rooms, error: roomError } = await supabaseClient.from('chat_rooms').select('id, name, is_private').ilike('name', `%${keyword}%`).limit(10);
        if (roomError) throw roomError;

        renderSearchResults(users || [], rooms || []);
    } catch { resultsContainer.textContent = 'ค้นหาข้อมูลชุมชนไม่สำเร็จ'; }
    finally { searchBtn.innerText = originalText; searchBtn.disabled = false; }
};

function renderSearchResults(users, rooms) {
    const container = document.getElementById('search-community-results');
    if (!container) return;
    container.innerHTML = '';

    if (users.length === 0 && rooms.length === 0) {
        container.innerHTML = '<div style="text-align: center; color: #9ca3af; padding: 30px 0;">ไม่พบข้อมูลที่ค้นหา</div>';
        return;
    }

    const userSection = document.createElement('div');
    userSection.innerHTML = `<div style="font-size: 13px; font-weight: 600; color: #6b7280; margin-bottom: 8px;"><i class="fa-solid fa-user"></i> เพื่อน (${users.length})</div>`;
    if (users.length === 0) { userSection.innerHTML += `<div style="font-size: 12px; color: #9ca3af; padding: 6px 10px;">ไม่พบรายชื่อเพื่อน</div>`; } 
    else {
        users.forEach(u => {
            const name = `${u.first_name || ''} ${u.last_name || ''}`.trim() || 'ไม่ระบุชื่อ';
            const item = document.createElement('div');
            item.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 10px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; margin-bottom: 6px;';
            item.innerHTML = `
                <div><div style="font-weight: 600; font-size: 14px; color: #1f2937;">${escapeCourseHTML(studentIdLabel(u.student_id))}</div><div style="font-size: 12px; color: #6b7280;">${escapeCourseHTML(name)}</div></div>
                <button style="background: #10b981; color: white; border: none; padding: 6px 12px; border-radius: 6px; font-size: 12px; cursor: pointer; font-family: 'Prompt', sans-serif;"><i class="fa-solid fa-user-plus"></i> เพิ่มเพื่อน</button>
            `;
            item.querySelector('button').addEventListener('click', () => sendFriendRequest(u.student_id));
            userSection.appendChild(item);
        });
    }
    container.appendChild(userSection);

    const roomSection = document.createElement('div');
    roomSection.innerHTML = `<div style="font-size: 13px; font-weight: 600; color: #6b7280; margin-bottom: 8px;"><i class="fa-solid fa-users"></i> กลุ่มแชท (${rooms.length})</div>`;
    if (rooms.length === 0) { roomSection.innerHTML += `<div style="font-size: 12px; color: #9ca3af; padding: 6px 10px;">ไม่พบกลุ่มแชท</div>`; } 
    else {
        rooms.forEach(r => {
            const badge = r.is_private ? `<span style="background: #f3f4f6; color: #4b5563; font-size: 11px; padding: 2px 8px; border-radius: 12px;"><i class="fa-solid fa-lock"></i> ส่วนตัว</span>` : `<span style="background: #ecfdf5; color: #059669; font-size: 11px; padding: 2px 8px; border-radius: 12px;"><i class="fa-solid fa-globe"></i> สาธารณะ</span>`;
            const btnAction = r.is_private ? `<button style="background: #6366f1; color: white; border: none; padding: 6px 12px; border-radius: 6px; font-size: 12px; cursor: pointer; font-family: 'Prompt', sans-serif;"><i class="fa-solid fa-paper-plane"></i> ขอเข้าร่วม</button>` : `<button style="background: #F05A28; color: white; border: none; padding: 6px 12px; border-radius: 6px; font-size: 12px; cursor: pointer; font-family: 'Prompt', sans-serif;"><i class="fa-solid fa-arrow-right-to-bracket"></i> เข้ากลุ่ม</button>`;
            const item = document.createElement('div');
            item.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 10px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px; margin-bottom: 6px;';
            item.innerHTML = `<div><div style="font-weight: 600; font-size: 14px; color: #1f2937; display: flex; align-items: center; gap: 6px;">${escapeCourseHTML(r.name)} ${badge}</div></div>${btnAction}`;
            item.querySelector('button').addEventListener('click', () => r.is_private
                ? requestJoinPrivateGroup(r.id, r.name) : joinPublicGroupDirect(r.id, r.name));
            roomSection.appendChild(item);
        });
    }
    container.appendChild(roomSection);
}

window.sendFriendRequest = async function(targetStudentId) {
    const myStudentId = localStorage.getItem('sut_student_id');
    try {
        const { data: existing } = await supabaseClient.from('friendships').select('*').or(`and(requester_id.eq.${myStudentId},receiver_id.eq.${targetStudentId}),and(requester_id.eq.${targetStudentId},receiver_id.eq.${myStudentId})`);
        if (existing && existing.length > 0) return window.showAppNotice('คุณและผู้ใช้นี้มีความสัมพันธ์หรือส่งคำขอกันอยู่แล้วครับ');
        const { error } = await supabaseClient.from('friendships').insert([{ requester_id: myStudentId, receiver_id: targetStudentId, status: 'pending' }]);
        if (error) throw error;
        showSuccessModal('สำเร็จ!', `ส่งคำขอเป็นเพื่อนกับ ${studentIdLabel(targetStudentId)} แล้ว!`);
    } catch (err) { window.showAppNotice('เกิดข้อผิดพลาดในการส่งคำขอ: ' + err.message); }
};

window.joinPublicGroupDirect = async function(roomId, roomName) {
    const myStudentId = localStorage.getItem('sut_student_id');
    try {
        // Keep an existing membership as it is, so an admin who joins again stays admin.
        const { error } = await supabaseClient.from('chat_room_members').upsert([{ room_id: roomId, student_id: myStudentId, role: 'member', status: 'joined' }], { onConflict: 'room_id,student_id', ignoreDuplicates: true });
        if (error) throw error;
        closeModal('modal-add-friend');
        await loadChatRooms();
        selectChatRoom(roomId, roomName);
    } catch (err) { window.showAppNotice('ไม่สามารถเข้ากลุ่มได้: ' + err.message); }
};

window.requestJoinPrivateGroup = async function(roomId, roomName) {
    const myStudentId = localStorage.getItem('sut_student_id');
    try {
        const { error } = await supabaseClient.from('chat_room_members').insert([{ room_id: roomId, student_id: myStudentId, role: 'member', status: 'pending' }]);
        if (error) throw error;
        showSuccessModal('สำเร็จ!', `ส่งคำขอเข้าร่วมกลุ่ม "${roomName}" แล้ว รอแอดมินอนุมัติครับ`);
    } catch (err) { window.showAppNotice('ส่งคำขอไม่สำเร็จ หรือคุณเคยส่งคำขอไปแล้ว: ' + err.message); }
};

