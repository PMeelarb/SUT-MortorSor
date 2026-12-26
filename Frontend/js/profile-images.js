// รูปโปรไฟล์และภาพพื้นหลัง: ครอปก่อน (js/image-crop.js) แล้วเก็บในเบราว์เซอร์นี้เท่านั้น
function saveProfileImage(storageKey, picture) {
    const studentId = localStorage.getItem('sut_student_id');
    if (!studentId) return;
    try {
        localStorage.setItem(`${storageKey}${studentId}`, picture);
    } catch {
        window.showAppNotice('แสดงรูปแล้ว แต่บันทึกในเบราว์เซอร์นี้ไม่สำเร็จ (พื้นที่เต็ม) เปิดหน้าใหม่รูปจะหายครับ');
    }
}

window.changeProfileBackground = async function(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = ''; // เลือกรูปเดิมซ้ำได้
    if (!file) return;
    const bgContainer = document.getElementById('profile-bg-container');
    // ครอปตามสัดส่วนแถบพื้นหลังที่เห็นอยู่ ภาพจึงตรงกับที่เลือก
    const aspectRatio = bgContainer && bgContainer.clientHeight ? bgContainer.clientWidth / bgContainer.clientHeight : 16 / 5;
    try {
        const canvas = await window.cropImageFile(file, { aspectRatio, title: 'ปรับแต่งภาพพื้นหลัง' });
        if (!canvas) return;
        const picture = window.croppedImageToJpeg(canvas, 1920, 1080, 0.8);
        if (bgContainer) {
            bgContainer.style.backgroundImage = `url(${picture})`;
            bgContainer.style.backgroundSize = 'cover';
            bgContainer.style.backgroundPosition = 'center';
        }
        saveProfileImage('sut_bg_', picture);
    } catch (error) { window.showAppNotice(error.message); }
};

window.changeProfileAvatar = async function(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    try {
        const canvas = await window.cropImageFile(file, { aspectRatio: 1, round: true, title: 'ปรับแต่งรูปโปรไฟล์' });
        if (!canvas) return;
        const picture = window.croppedImageToJpeg(canvas, 400, 400, 0.85);
        const avatarImg = document.getElementById('profile-avatar-img');
        const defaultIcon = document.getElementById('default-avatar-icon');
        if (avatarImg) {
            avatarImg.src = picture;
            avatarImg.style.display = 'block';
        }
        if (defaultIcon) defaultIcon.style.display = 'none';
        saveProfileImage('sut_avatar_', picture);
    } catch (error) { window.showAppNotice(error.message); }
};

// ปุ่มเดิมใน HTML รุ่นก่อน
window.applyBgCrop = () => window.confirmImageCrop();
