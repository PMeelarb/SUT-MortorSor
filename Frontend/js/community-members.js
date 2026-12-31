// ==========================================
// ℹ️ ระบบดูข้อมูลกลุ่ม / โปรไฟล์เพื่อน
// ==========================================
window.openGroupInfo = async function() {
    if (!currentChatRoomId) return;
    const roomName = document.getElementById('current-room-title').innerText;
    const isDM = currentActualRoomName && currentActualRoomName.startsWith('DM_');

    if (isDM) {
        // --- โหมดแชทส่วนตัว (เด้งไปหน้าข้อมูลส่วนตัวของเพื่อน) ---
        const myId = localStorage.getItem('sut_student_id');
        const ids = currentActualRoomName.replace('DM_', '').split('_');
        currentFriendIdInDM = ids[0] === myId ? ids[1] : ids[0];
        
        await viewFriendProfile(currentFriendIdInDM);
        return; // สำคัญ: หยุดการทำงานตรงนี้ เพื่อไม่ให้เปิด Modal ของกลุ่มแชท
    }

    // --- โหมดกลุ่มสาธารณะ/ส่วนตัว (เปิด Modal เหมือนเดิม) ---
    document.getElementById('info-group-name').innerText = roomName;
    document.getElementById('info-group-name').style.display = 'block';
    if(document.getElementById('input-edit-group-name')) document.getElementById('input-edit-group-name').style.display = 'none';
    if(document.getElementById('btn-save-group-name')) document.getElementById('btn-save-group-name').style.display = 'none';

    document.getElementById('info-group-type').innerHTML = currentRoomIsPrivate ? '<i class="fa-solid fa-lock"></i> กลุ่มส่วนตัว' : '<i class="fa-solid fa-globe"></i> กลุ่มสาธารณะ';
    document.getElementById('default-group-icon').className = 'fa-solid fa-users';
    showGroupInfoPicture(null);
    const pictureRoomId = currentChatRoomId;
    supabaseClient.from('chat_rooms').select('room_image').eq('id', pictureRoomId).maybeSingle().then(({ data, error }) => {
        if (error) return console.error('โหลดรูปกลุ่มไม่สำเร็จ:', error.message);
        if (pictureRoomId === currentChatRoomId) showGroupInfoPicture(data?.room_image);
    });
    const isAdmin = currentRoomRole === 'admin';
    document.getElementById('btn-edit-group-name').style.display = isAdmin ? 'block' : 'none';
    if(document.getElementById('btn-edit-group-avatar')) document.getElementById('btn-edit-group-avatar').style.display = isAdmin ? 'flex' : 'none';
    document.getElementById('section-join-requests').style.display = isAdmin && currentRoomIsPrivate ? 'block' : 'none';
    document.getElementById('btn-delete-group').style.display = isAdmin ? 'block' : 'none';
    document.getElementById('section-group-members').style.display = 'block';
    document.getElementById('btn-leave-group').style.display = 'block';
    document.getElementById('section-friend-profile').style.display = 'none';
    document.getElementById('btn-unfriend').style.display = 'none';

    await fetchGroupMembers();
    if (isAdmin && currentRoomIsPrivate) await fetchJoinRequests();
    
    openModal('modal-group-info');
};

// ==========================================
// 👤 ระบบสลับดูข้อมูลโปรไฟล์เพื่อน (Read-only)
// ==========================================
window.viewFriendProfile = async function(friendId) {
    viewedFriendProfileId = friendId;
    setStudentProfileNotice('');
    // 1. ซ่อนทุกหน้า แล้วเปิดโชว์เฉพาะหน้า Profile
    document.querySelectorAll('.page-view').forEach(page => { page.style.display = 'none'; page.classList.remove('active'); });
    const profilePage = document.getElementById('profile') || document.querySelector('.page-view:nth-child(1)'); 
    if (profilePage) {
        profilePage.style.display = 'block';
        profilePage.classList.add('active');
    }

    // 2. เคลียร์ Active ของเมนูด้านซ้าย แล้วให้ไป Active ที่เมนูข้อมูลส่วนตัวแทน
    document.querySelectorAll('.menu-item').forEach(item => {
        item.classList.remove('active');
        item.removeAttribute('aria-current');
    });
    const profileMenu = document.querySelectorAll('.menu-item')[0];
    if (profileMenu) {
        profileMenu.classList.add('active');
        profileMenu.setAttribute('aria-current', 'page');
    }

    // 3. ปรับ Header เสกปุ่ม "กลับหน้าแชท" และซ่อนปุ่ม Save ของเดิม
    const h2Elements = profilePage.querySelectorAll('h2, .section-header');
    h2Elements.forEach(el => {
        if (el.innerText.includes('ข้อมูลส่วนตัว') || el.innerText.includes('ข้อมูลของเพื่อน')) {
            el.innerHTML = `
                <button onclick="backToChatFromProfile()" style="background: #f3f4f6; color: #4b5563; border: 1px solid #d1d5db; padding: 6px 14px; border-radius: 8px; margin-right: 15px; cursor: pointer; font-family: 'Prompt'; font-size: 14px; display: inline-flex; align-items: center; gap: 8px; transition: 0.2s;" onmouseover="this.style.background='#e5e7eb'" onmouseout="this.style.background='#f3f4f6'">
                    <i class="fa-solid fa-arrow-left"></i> กลับไปหน้าแชท
                </button>
                <span>ข้อมูลของเพื่อน</span>
                <button type="button" id="btn-unfriend-profile" onclick="unfriendUser()" style="margin-left: 15px; background: white; color: #ef4444; border: 1px solid #fecaca; padding: 6px 14px; border-radius: 8px; cursor: pointer; font-family: 'Prompt'; font-size: 14px;">
                    <i class="fa-solid fa-user-xmark" aria-hidden="true"></i> ลบเพื่อน
                </button>
            `;
        }
    });

    const saveBtn = document.getElementById('save-profile-btn');
    if (saveBtn) saveBtn.style.display = 'none';

    // ซ่อนปุ่มแก้ไขพื้นหลังและปุ่มแก้ไขรูปโปรไฟล์
    const editBgBtn = document.querySelector('.edit-bg-btn');
    const editAvatarBtn = document.querySelector('.edit-avatar-btn');
    if (editBgBtn) editBgBtn.style.display = 'none';
    if (editAvatarBtn) editAvatarBtn.style.display = 'none';

    // 🔥 เพิ่มตรงนี้: โหลดรูปพื้นหลังและรูปโปรไฟล์ของเพื่อนมาแสดง
    const bgContainer = document.getElementById('profile-bg-container');
    const friendBg = localStorage.getItem(`sut_bg_${friendId}`);
    if (bgContainer) {
        if (friendBg) {
            bgContainer.style.backgroundImage = `url(${friendBg})`;
        } else {
            bgContainer.style.backgroundImage = 'none'; // ถ้าเพื่อนไม่ได้ตั้งรูป ให้โชว์พื้นหลังว่างๆ
        }
    }

    const avatarImg = document.getElementById('profile-avatar-img');
    const defaultIcon = document.getElementById('default-avatar-icon');
    if (avatarImg && defaultIcon) {
        avatarImg.style.display = 'none';
        defaultIcon.style.display = '';
    }
        

    // 4. ล็อก Input ทั้งหมดไม่ให้แก้ไข และเปลี่ยนสีพื้นหลังให้ดูเป็น Read-only
    const inputs = ['profile-fullname', 'profile-faculty', 'profile-major', 'profile-age', 'profile-freetime', 'profile-mbti', 'profile-learning-style', 'profile-social', 'profile-year-level'];
    const displayId = document.getElementById('display-student-id');
    if (displayId) displayId.textContent = '';
    const displayName = document.getElementById('display-profile-name');
    if (displayName) displayName.textContent = '';
    
    inputs.forEach(id => {
        const el = document.getElementById(id);
        if(el) {
            el.value = '';
            el.readOnly = true;
            el.style.backgroundColor = '#f9fafb';
            el.style.color = '#6b7280';
            el.style.cursor = 'not-allowed';
            el.style.border = '1px dashed #d1d5db';
        }
    });

    const { data, error } = await supabaseClient.from('profile_directory').select('first_name,last_name,reported_student_id')
        .eq('student_id', friendId).maybeSingle();
    if (viewedFriendProfileId !== friendId) return;
    if (data) rememberStudentIds([{ student_id: friendId, ...data }]);
    const friendLabel = studentIdLabel(friendId);
    if (friendLabel) {
        document.querySelectorAll('h2 span').forEach(span => {
            if (span.textContent === 'ข้อมูลของเพื่อน') span.textContent = `ข้อมูลของเพื่อน (${friendLabel})`;
        });
    }
    if (displayId) displayId.textContent = friendLabel;
    const fullName = data ? `${data.first_name || ''} ${data.last_name || ''}`.trim() : '';
    if (displayName) displayName.textContent = fullName || friendLabel || 'ไม่ระบุชื่อ';
    const nameField = document.getElementById('profile-fullname');
    if (nameField) nameField.value = fullName;
    setStudentProfileNotice(error ? 'โหลดข้อมูลเพื่อนไม่สำเร็จ' : data
        ? 'โปรไฟล์เพื่อนแสดงเฉพาะชื่อและรหัสในรายชื่อ' : 'ไม่พบเพื่อนในรายชื่อ');
};
// ==========================================
// 🔙 ฟังก์ชันปุ่ม "กลับหน้าแชท"
// ==========================================
window.backToChatFromProfile = function() {
    // 1. คืนค่าหน้า Profile ให้เป็นข้อมูลของตัวเองเหมือนเดิม
    restoreMyProfile();

    // 2. หันเหทิศทางกลับไปที่หน้า Community Chat
    const chatMenuBtn = document.querySelector('.menu-item[onclick*="community-chat"]');
    if(chatMenuBtn) {
        switchPage('community-chat', chatMenuBtn);
    } else {
        switchPage('community-chat');
    }
};

// ==========================================
// ♻️ ฟังก์ชันคืนค่าหน้าโปรไฟล์กลับเป็นของตัวเอง
// ==========================================
window.restoreMyProfile = function() {
    if (!viewedFriendProfileId) return;
    viewedFriendProfileId = null;
    const profilePage = document.getElementById('profile') || document.querySelector('.page-view:nth-child(1)'); 
    if (!profilePage) return;

    // 1. คืนค่าข้อความ Header และโชว์ปุ่ม Save กลับมา
    const h2Elements = profilePage.querySelectorAll('h2, .section-header');
    h2Elements.forEach(el => {
        if (el.innerText.includes('กลับไปหน้าแชท') || el.innerText.includes('ข้อมูลของเพื่อน')) {
            el.innerHTML = 'ข้อมูลส่วนตัว';
        }
    });

    const saveBtn = document.getElementById('save-profile-btn');
    if (saveBtn) saveBtn.style.display = 'block';

    // 🔥 แสดงปุ่มแก้ไขพื้นหลังและปุ่มแก้ไขรูปโปรไฟล์กลับมา (ใช้ flex ตาม CSS เดิม)
    const editBgBtn = document.querySelector('.edit-bg-btn');
    const editAvatarBtn = document.querySelector('.edit-avatar-btn');
    if (editBgBtn) editBgBtn.style.display = 'flex';
    if (editAvatarBtn) editAvatarBtn.style.display = 'flex';

    // 2. ปลดล็อก Input ทั้งหมด ให้แก้ไขได้ตามปกติ
    const inputs = ['profile-fullname', 'profile-faculty', 'profile-major', 'profile-age', 'profile-freetime', 'profile-mbti', 'profile-learning-style', 'profile-social', 'profile-year-level'];
    inputs.forEach(id => {
        const el = document.getElementById(id);
        if(el) {
            el.value = '';
            el.readOnly = id === 'profile-year-level';
            el.style.backgroundColor = '#ffffff';
            el.style.color = '#111827';
            el.style.cursor = 'text';
            el.style.border = '1px solid #d1d5db';
        }
    });

    // โหลดโปรไฟล์ของบัญชีที่เข้าสู่ระบบกลับมาแสดง
    if (typeof fetchStudentProfileOnLogin === 'function') {
        fetchStudentProfileOnLogin();
    }
};
async function fetchFriendProfile(friendId) {
    const container = document.getElementById('friend-profile-details');
    container.textContent = 'กำลังโหลดข้อมูล...';
    const { data, error } = await supabaseClient.from('profile_directory').select('first_name,last_name,reported_student_id')
        .eq('student_id', friendId).maybeSingle();
    if (data) rememberStudentIds([{ student_id: friendId, ...data }]);
    container.textContent = error ? 'โหลดข้อมูลเพื่อนไม่สำเร็จ' : data ? personLabel(friendId) : 'ไม่พบเพื่อนในรายชื่อ';
}

window.unfriendUser = async function() {
    const myId = localStorage.getItem('sut_student_id');
    const friendId = currentFriendIdInDM;
    const roomId = currentChatRoomId;
    if (!await window.confirmAppAction('ต้องการลบเพื่อนคนนี้ใช่ไหมครับ', { title: 'ลบเพื่อน', confirmText: 'ลบเพื่อน', tone: 'danger' })) return;
    if (myId !== localStorage.getItem('sut_student_id') || friendId !== currentFriendIdInDM || roomId !== currentChatRoomId) return;
    try {
        const pair = `and(requester_id.eq.${myId},receiver_id.eq.${friendId}),and(requester_id.eq.${friendId},receiver_id.eq.${myId})`;
        const { error: friendError } = await supabaseClient.from('friendships').delete().or(pair);
        if (friendError) throw friendError;
        // การลบที่ไม่มีสิทธิ์จะไม่แจ้ง error จึงอ่านซ้ำก่อนบอกว่าสำเร็จ
        const { data: remaining, error: checkError } = await supabaseClient.from('friendships').select('requester_id').or(pair);
        if (checkError) throw checkError;
        if (remaining?.length) throw new Error('ระบบยังไม่ได้ลบเพื่อนคนนี้ กรุณาลองใหม่');
        const { error: memberError } = await supabaseClient.from('chat_room_members').delete().eq('room_id', roomId).eq('student_id', myId);
        clearCurrentRoomView();
        backToChatFromProfile();
        if (memberError) return window.showAppNotice('ลบเพื่อนแล้ว แต่นำห้องแชทออกจากรายการไม่สำเร็จ: ' + memberError.message);
        showSuccessModal('สำเร็จ', "ลบเพื่อนเรียบร้อยแล้ว");
    } catch (err) { window.showAppNotice("เกิดข้อผิดพลาด: " + err.message); }
};

async function fetchGroupMembers() {
    const listContainer = document.getElementById('list-group-members');
    listContainer.innerHTML = '<div style="text-align:center; font-size:12px; color:#999;">กำลังโหลด...</div>';
    try {
        const { data: members, error: memberError } = await supabaseClient.from('chat_room_members').select('role, student_id').eq('room_id', currentChatRoomId).eq('status', 'joined').order('role', { ascending: true });
        if (memberError) throw memberError;
        if (!members || members.length === 0) { document.getElementById('badge-member-count').innerText = `(0)`; listContainer.innerHTML = '<div style="font-size:12px; color:#999;">ไม่มีสมาชิก</div>'; return; }
        document.getElementById('badge-member-count').innerText = `(${members.length})`;

        const studentIds = members.map(m => m.student_id);
        const { data: profiles, error: directoryError } = await supabaseClient.from('profile_directory')
            .select('student_id, first_name, last_name, reported_student_id').in('student_id', studentIds);
        if (directoryError) throw directoryError;
        rememberStudentIds(profiles);
        const profileMap = new Map(profiles.map(p => [p.student_id, `${p.first_name || ''} ${p.last_name || ''}`.trim()]));

        listContainer.innerHTML = '';
        members.forEach(m => {
            const [line1, line2] = personLines(m.student_id);
            const isAdmin = m.role === 'admin';
            const roleBadge = isAdmin ? `<span style="background:#fef08a; color:#854d0e; font-size:10px; padding:2px 6px; border-radius:10px; margin-left:8px;">Admin</span>` : '';
            listContainer.innerHTML += `
                <div style="display: flex; align-items: center; gap: 12px; padding: 8px 0;">
                    <div style="width: 36px; height: 36px; background: #e5e7eb; border-radius: 50%; display: flex; align-items: center; justify-content: center; color: #6b7280; font-weight: bold; font-size: 14px;">${escapeCourseHTML(avatarLetter(line1))}</div>
                    <div><div style="font-size: 14px; font-weight: 500; color: #111;">${escapeCourseHTML(line1)} ${roleBadge}</div><div style="font-size: 12px; color: #6b7280;">${escapeCourseHTML(line2)}</div></div>
                </div>
            `;
        });
    } catch { listContainer.textContent = 'โหลดรายชื่อสมาชิกไม่สำเร็จ'; }
}

window.enableEditGroupName = function() {
    const nameText = document.getElementById('info-group-name');
    const nameInput = document.getElementById('input-edit-group-name');
    const editBtn = document.getElementById('btn-edit-group-name');
    const saveBtn = document.getElementById('btn-save-group-name');
    nameInput.value = nameText.innerText;
    nameText.style.display = 'none';
    nameInput.style.display = 'block';
    nameInput.focus();
    editBtn.style.display = 'none';
    saveBtn.style.display = 'block';
};

window.saveGroupName = async function() {
    if (!currentChatRoomId) return;
    const nameText = document.getElementById('info-group-name');
    const nameInput = document.getElementById('input-edit-group-name');
    const editBtn = document.getElementById('btn-edit-group-name');
    const saveBtn = document.getElementById('btn-save-group-name');
    const newName = nameInput.value.trim();
    const currentName = nameText.innerText;

    if (newName === "" || newName === currentName) {
        nameText.style.display = 'block'; nameInput.style.display = 'none'; editBtn.style.display = 'block'; saveBtn.style.display = 'none'; return;
    }

    saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังบันทึก...';
    saveBtn.disabled = true;

    try {
        const { error } = await supabaseClient.from('chat_rooms').update({ name: newName }).eq('id', currentChatRoomId);
        if (error) throw error;
        nameText.innerText = newName;
        document.getElementById('current-room-title').innerText = newName;
        nameText.style.display = 'block'; nameInput.style.display = 'none'; editBtn.style.display = 'block'; saveBtn.style.display = 'none';
        await loadChatRooms(); 
    } catch (error) { window.showAppNotice("เกิดข้อผิดพลาด: " + error.message); }
    finally { saveBtn.innerHTML = '<i class="fa-solid fa-check"></i> บันทึกชื่อ'; saveBtn.disabled = false; }
};

async function fetchJoinRequests() {
    const listContainer = document.getElementById('list-join-requests');
    const { data: requests } = await supabaseClient.from('chat_room_members').select(`student_id`).eq('room_id', currentChatRoomId).eq('status', 'pending');
    document.getElementById('badge-request-count').innerText = requests ? requests.length : 0;
    listContainer.innerHTML = '';
    if (!requests || requests.length === 0) { listContainer.innerHTML = '<div style="font-size:12px; color:#9ca3af;">ไม่มีคำขอใหม่</div>'; return; }
    await loadStudentIdLabels(requests.map(req => req.student_id));
    requests.forEach(req => {
        listContainer.insertAdjacentHTML('beforeend', `
            <div style="display: flex; align-items: center; justify-content: space-between; padding: 10px; background: #f9fafb; border: 1px solid #e5e7eb; border-radius: 8px;">
                <div style="font-size: 14px; font-weight: 500;">${escapeCourseHTML(personLabel(req.student_id))}</div>
                <div style="display: flex; gap: 5px;">
                    <button style="background:#10b981; color:white; border:none; padding:4px 10px; border-radius:4px; font-size:12px; cursor:pointer;">รับ</button>
                    <button style="background:#ef4444; color:white; border:none; padding:4px 10px; border-radius:4px; font-size:12px; cursor:pointer;">ปฎิเสธ</button>
                </div>
            </div>
        `);
        const [accept, reject] = listContainer.lastElementChild.querySelectorAll('button');
        accept.addEventListener('click', () => handleJoinRequest(req.student_id, 'joined'));
        reject.addEventListener('click', () => handleJoinRequest(req.student_id, 'rejected'));
    });
}

window.handleJoinRequest = async function(targetId, newStatus) {
    if (newStatus === 'rejected') await supabaseClient.from('chat_room_members').delete().eq('room_id', currentChatRoomId).eq('student_id', targetId);
    else await supabaseClient.from('chat_room_members').update({ status: 'joined' }).eq('room_id', currentChatRoomId).eq('student_id', targetId);
    fetchJoinRequests(); 
    fetchGroupMembers(); 
};

function showGroupInfoPicture(picture) {
    const image = document.getElementById('group-avatar-img');
    const icon = document.getElementById('default-group-icon');
    if (!image || !icon) return;
    if (isGroupPicture(picture)) {
        image.src = picture;
        image.style.display = 'block';
        icon.style.display = 'none';
    } else {
        image.removeAttribute('src');
        image.style.display = 'none';
        icon.style.display = '';
    }
}

// แอดมินเปลี่ยนรูปกลุ่ม (สิทธิ์จริงตรวจที่ฐานข้อมูล: chat_rooms_rename + GRANT UPDATE (room_image))
window.changeGroupAvatar = async function(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = '';
    const roomId = currentChatRoomId;
    if (!file || !roomId) return;
    if (currentRoomRole !== 'admin') return window.showAppNotice('เฉพาะแอดมินของกลุ่มเท่านั้นที่เปลี่ยนรูปได้ครับ');
    try {
        const picture = await makeGroupPicture(file);
        if (!picture || roomId !== currentChatRoomId) return;
        const { data, error } = await supabaseClient.from('chat_rooms').update({ room_image: picture }).eq('id', roomId).select('id');
        if (error) throw error;
        if (!data || data.length === 0) throw new Error('คุณไม่มีสิทธิ์เปลี่ยนรูปกลุ่มนี้');
        if (roomId === currentChatRoomId) showGroupInfoPicture(picture);
        await loadChatRooms();
    } catch (error) { window.showAppNotice('เปลี่ยนรูปกลุ่มไม่สำเร็จ: ' + error.message); }
};

function clearCurrentRoomView() {
    currentChatRoomId = null; // ไม่ให้ข้อความถัดไปถูกส่งเข้าห้องที่ออกหรือลบไปแล้ว
    closeModal('modal-group-info');
    document.querySelector('.chat-history').innerHTML = `<div class="community-empty community-empty--chat"><i class="fa-solid fa-comments" aria-hidden="true"></i>เลือกกลุ่มแชทด้านซ้ายเพื่อเริ่มพูดคุย</div>`;
    document.getElementById('current-room-title').innerText = "ยังไม่ได้เลือกกลุ่ม";
    document.getElementById('btn-group-info').style.display = 'none';
    loadChatRooms();
}

// แอดมินลบกลุ่ม: ฟังก์ชัน delete_my_group ในฐานข้อมูลลบข้อความ สมาชิก และห้องพร้อมกัน
window.deleteCurrentGroup = async function() {
    const roomId = currentChatRoomId;
    if (!roomId || (currentActualRoomName || '').startsWith('DM_')) return;
    if (currentRoomRole !== 'admin') return window.showAppNotice('เฉพาะแอดมินของกลุ่มเท่านั้นที่ลบกลุ่มได้ครับ');
    const groupName = document.getElementById('info-group-name').innerText;
    if (!await window.confirmAppAction(`ต้องการลบกลุ่ม "${groupName}" ใช่ไหมครับ ข้อความและสมาชิกทั้งหมดจะหายไป และกู้คืนไม่ได้`, { title: 'ลบกลุ่ม', confirmText: 'ลบกลุ่ม', tone: 'danger' })) return;
    if (roomId !== currentChatRoomId) return;
    const { error } = await supabaseClient.rpc('delete_my_group', { target_room: roomId });
    if (error) return window.showAppNotice('ลบกลุ่มไม่สำเร็จ: ' + error.message);
    clearCurrentRoomView();
    showSuccessModal('สำเร็จ!', `ลบกลุ่ม "${groupName}" เรียบร้อยแล้วครับ`);
};

window.leaveCurrentGroup = async function() {
    const myId = localStorage.getItem('sut_student_id');
    const roomId = currentChatRoomId;
    if (!await window.confirmAppAction('ต้องการออกจากกลุ่มนี้ใช่ไหมครับ', { title: 'ออกจากกลุ่ม', confirmText: 'ออกจากกลุ่ม' })) return;
    if (myId !== localStorage.getItem('sut_student_id') || roomId !== currentChatRoomId) return;
    const { error } = await supabaseClient.from('chat_room_members').delete().eq('room_id', roomId).eq('student_id', myId);
    if (error) return window.showAppNotice('ออกจากกลุ่มไม่สำเร็จ กรุณาลองใหม่ครับ');
    clearCurrentRoomView();
};

async function loadFriendsData() {
    const myId = localStorage.getItem('sut_student_id');
    const friendsContainer = document.getElementById('friends-list');
    const reqContainer = document.getElementById('friend-requests-list');
    const reqSection = document.getElementById('friend-requests-section');
    if (!myId || !friendsContainer || !reqContainer || !reqSection) return;

    try {
        const { data: pendingReqs } = await supabaseClient.from('friendships').select('*').eq('receiver_id', myId).eq('status', 'pending');
        const { data: acceptedFriends } = await supabaseClient.from('friendships').select('*').or(`requester_id.eq.${myId},receiver_id.eq.${myId}`).eq('status', 'accepted');

        let targetIds = [];
        if (pendingReqs) pendingReqs.forEach(r => targetIds.push(r.requester_id));
        if (acceptedFriends) acceptedFriends.forEach(r => { targetIds.push(r.requester_id === myId ? r.receiver_id : r.requester_id); });
        targetIds = [...new Set(targetIds)];

        const profileMap = new Map();
        if (targetIds.length > 0) {
            const { data: profiles, error } = await supabaseClient.from('profile_directory')
                .select('student_id, first_name, last_name, reported_student_id').in('student_id', targetIds);
            if (error) throw error;
            rememberStudentIds(profiles);
            profiles.forEach(p => { profileMap.set(p.student_id, `${p.first_name || ''} ${p.last_name || ''}`.trim()); });
        }

        if (pendingReqs && pendingReqs.length > 0) {
            reqSection.style.display = 'block';
            document.getElementById('friend-request-count').innerText = pendingReqs.length;
            reqContainer.innerHTML = '';
            pendingReqs.forEach(req => {
                const [line1, line2] = personLines(req.requester_id);
                reqContainer.insertAdjacentHTML('beforeend', `
                    <div class="friend-request">
                        <div class="friend-card__id">${escapeCourseHTML(line1)}</div>
                        <div class="friend-card__name">${escapeCourseHTML(line2)}</div>
                        <div class="friend-request__actions">
                            <button type="button">รับแอด</button>
                            <button type="button">ลบ</button>
                        </div>
                    </div>`);
                const [accept, reject] = reqContainer.lastElementChild.querySelectorAll('button');
                accept.addEventListener('click', () => handleFriendRequest(req.requester_id, 'accepted'));
                reject.addEventListener('click', () => handleFriendRequest(req.requester_id, 'rejected'));
            });
        } else { reqSection.style.display = 'none'; }

        document.getElementById('friends-count').innerText = `(${acceptedFriends ? acceptedFriends.length : 0})`;
        friendsContainer.innerHTML = '';
        if (!acceptedFriends || acceptedFriends.length === 0) { friendsContainer.innerHTML = '<div class="community-empty">ยังไม่มีเพื่อนในระบบ</div>'; } 
        else {
            acceptedFriends.forEach(f => {
                const friendId = f.requester_id === myId ? f.receiver_id : f.requester_id;
                const name = profileMap.get(friendId) || 'ไม่ระบุชื่อ';
                const [line1, line2] = personLines(friendId);
                friendsContainer.insertAdjacentHTML('beforeend', `
                    <div class="friend-card">
                        <div class="friend-card__avatar">${escapeCourseHTML(avatarLetter(line1))}</div>
                        <div class="friend-card__text">
                            <div class="friend-card__id">${escapeCourseHTML(line1)}</div>
                            <div class="friend-card__name">${escapeCourseHTML(line2)}</div>
                        </div>
                        <i class="fa-solid fa-comment-dots" aria-hidden="true"></i>
                    </div>`);
                friendsContainer.lastElementChild.addEventListener('click', () => openDirectMessage(friendId, name));
            });
        }
    } catch {
        friendsContainer.textContent = 'โหลดรายชื่อเพื่อนไม่สำเร็จ';
        reqSection.style.display = 'none';
    }
}

window.openDirectMessage = async function(friendId, friendName) {
    const myId = localStorage.getItem('sut_student_id');
    if (!myId) return;
    const ids = [myId, friendId].sort();
    const dmRoomName = `DM_${ids[0]}_${ids[1]}`;
    const displayRoomName = studentIdLabel(friendId) ? `${friendName} (${studentIdLabel(friendId)})` : friendName; 
    try {
        const { data: existingRooms, error: searchError } = await supabaseClient.from('chat_rooms').select('id').eq('name', dmRoomName).eq('is_private', true);
        if (searchError) throw searchError;

        let roomId;
        if (existingRooms && existingRooms.length > 0) {
            roomId = existingRooms[0].id;
            // Unfriending removes my membership but keeps the room. Join again to read it.
            const { error: rejoinError } = await supabaseClient.from('chat_room_members').upsert([{ room_id: roomId, student_id: myId, role: 'member', status: 'joined' }], { onConflict: 'room_id,student_id', ignoreDuplicates: true });
            if (rejoinError) throw rejoinError;
        }
        else {
            const { data: newRoom, error: createError } = await supabaseClient.from('chat_rooms').insert([{ name: dmRoomName, is_private: true, created_by: myId }]).select().single();
            if (createError) throw createError;
            roomId = newRoom.id;
            const membersToInsert = [{ room_id: roomId, student_id: myId, role: 'member', status: 'joined' }, { room_id: roomId, student_id: friendId, role: 'member', status: 'joined' }];
            const { error: memberError } = await supabaseClient.from('chat_room_members').insert(membersToInsert);
            if (memberError) throw memberError;
        }
        await selectChatRoom(roomId, displayRoomName);
    } catch (error) { window.showAppNotice("ไม่สามารถสร้างห้องแชทได้: " + error.message); }
};

