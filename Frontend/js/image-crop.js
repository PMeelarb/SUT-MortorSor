// ==========================================
// ✂️ ครอปรูปก่อนใช้งาน (รูปโปรไฟล์, ภาพพื้นหลัง, รูปกลุ่ม)
// ใช้ Cropper.js ที่ index.html โหลดไว้แล้ว และหน้าต่าง #crop-bg-modal
// cropImageFile(file, options) คืน canvas ของส่วนที่เลือก หรือ null ถ้าผู้ใช้ยกเลิก
// ==========================================
const IMAGE_CROP_MAX_FILE_BYTES = 10 * 1024 * 1024;
const IMAGE_CROP_MAX_SIDE = 2400; // ไม่เก็บรูปใหญ่เกินจำเป็น
let imageCropper = null;
let imageCropFinish = null;

function finishImageCrop(result) {
    const finish = imageCropFinish;
    imageCropFinish = null;
    if (imageCropper) {
        imageCropper.destroy();
        imageCropper = null;
    }
    const modal = document.getElementById('crop-bg-modal');
    if (modal) {
        modal.style.display = 'none';
        modal.classList.remove('is-round');
    }
    const target = document.getElementById('crop-image-target');
    if (target?.src.startsWith('blob:')) URL.revokeObjectURL(target.src);
    if (target) target.removeAttribute('src');
    if (finish) finish(result);
}

window.cropImageFile = function(file, { aspectRatio = NaN, round = false, title = 'ปรับแต่งรูปภาพ' } = {}) {
    if (!file || !String(file.type).startsWith('image/')) return Promise.reject(new Error('กรุณาเลือกไฟล์รูปภาพครับ'));
    if (file.size > IMAGE_CROP_MAX_FILE_BYTES) return Promise.reject(new Error('รูปใหญ่เกิน 10 MB ครับ'));
    if (typeof Cropper !== 'function') return Promise.reject(new Error('เครื่องมือครอปรูปโหลดไม่สำเร็จ กรุณารีเฟรชหน้าแล้วลองใหม่ครับ'));
    const modal = document.getElementById('crop-bg-modal');
    const target = document.getElementById('crop-image-target');
    if (!modal || !target) return Promise.reject(new Error('ไม่พบหน้าต่างครอปรูป'));
    if (imageCropFinish) finishImageCrop(null); // เปิดซ้อน: ยกเลิกอันเก่า

    return new Promise((resolve, reject) => {
        imageCropFinish = resolve;
        const titleEl = document.getElementById('crop-modal-title');
        if (titleEl) titleEl.textContent = title;
        modal.classList.toggle('is-round', round);
        target.onerror = () => {
            finishImageCrop(null);
            reject(new Error('เปิดไฟล์รูปนี้ไม่ได้ กรุณาลองรูปอื่นครับ'));
        };
        target.onload = () => {
            target.onload = null;
            imageCropper = new Cropper(target, {
                aspectRatio, viewMode: 1, autoCropArea: 1, dragMode: 'move',
                background: false, responsive: true, guides: !round
            });
        };
        modal.style.display = 'flex';
        target.src = URL.createObjectURL(file);
    });
};

// คลิกพื้นหลังหรือกด Esc = ยกเลิก (ปิดเฉย ๆ จะทิ้งงานครอปค้างไว้)
document.addEventListener('click', event => {
    if (imageCropFinish && event.target?.id === 'crop-bg-modal') window.cancelImageCrop();
});
document.addEventListener('keydown', event => {
    if (imageCropFinish && event.key === 'Escape') window.cancelImageCrop();
});

window.confirmImageCrop = function() {
    if (!imageCropper) return;
    const data = imageCropper.getData(true);
    const scale = Math.min(1, IMAGE_CROP_MAX_SIDE / Math.max(data.width, data.height, 1));
    const canvas = imageCropper.getCroppedCanvas({
        width: Math.round(data.width * scale), height: Math.round(data.height * scale),
        fillColor: '#ffffff', imageSmoothingEnabled: true, imageSmoothingQuality: 'high'
    });
    finishImageCrop(canvas || null);
};

window.cancelImageCrop = function() {
    finishImageCrop(null);
};

// ย่อ canvas ให้อยู่ในขนาดที่กำหนด แล้วคืนเป็น JPEG data URL
window.croppedImageToJpeg = function(canvas, maxWidth, maxHeight, quality) {
    const scale = Math.min(1, maxWidth / canvas.width, maxHeight / canvas.height);
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(canvas.width * scale));
    output.height = Math.max(1, Math.round(canvas.height * scale));
    const context = output.getContext('2d');
    context.fillStyle = '#ffffff'; // พื้นโปร่งใสของ PNG จะเป็นสีขาวแทนสีดำ
    context.fillRect(0, 0, output.width, output.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(canvas, 0, 0, output.width, output.height);
    return output.toDataURL('image/jpeg', quality);
};
