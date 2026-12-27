"use strict";

// ==========================================
// 1. ตั้งค่าการเชื่อมต่อ Supabase
// ==========================================
const { url: supabaseUrl, publishableKey: supabaseKey } = window.sutSupabaseConfig || {};
// 🚀 แก้ไข: เปลี่ยนชื่อเป็น supabaseClient เพื่อไม่ให้ชนกับระบบ
// ลิงก์จากอีเมล (รีเซ็ตรหัสผ่าน / ยืนยันอีเมล) ส่ง token มาใน #hash: อ่านก่อนที่ Supabase จะลบออก
const authLinkHash = new URLSearchParams(window.location.hash.slice(1));
const authLinkType = authLinkHash.get('type') || '';
const authLinkError = authLinkHash.get('error_code') || authLinkHash.get('error') || '';
// หน้าที่ลิงก์ในอีเมลพากลับมา ต้องอยู่ใน Redirect URLs ของ Supabase
const authReturnUrl = window.location.origin + window.location.pathname;
const supabaseClient = supabaseUrl && supabaseKey && window.supabase
    ? window.supabase.createClient(supabaseUrl, supabaseKey) : null;
let passwordRecoveryReady = false;
function openPasswordReset() {
    passwordRecoveryReady = true;
    switchAuthView('view-reset');
    const subtitle = document.getElementById('reset-subtitle');
    if (subtitle) subtitle.textContent = 'ตั้งรหัสผ่านใหม่สำหรับบัญชีของคุณ';
    document.querySelectorAll('#form-reset input, #form-reset button').forEach(field => { field.disabled = false; });
}
// ลงทะเบียนทันที: Supabase แจ้ง PASSWORD_RECOVERY ตอนอ่าน token จากลิงก์
supabaseClient?.auth.onAuthStateChange(event => {
    if (event === 'PASSWORD_RECOVERY') setTimeout(openPasswordReset, 0);
});

// ==========================================
// ฟังก์ชันสลับหน้าต่าง (Login / Register / Forgot)
// ==========================================
function switchAuthView(viewId) {
    const views = document.querySelectorAll('.auth-view');
    views.forEach(view => view.classList.remove('active'));
    const targetView = document.getElementById(viewId);
    if (targetView) targetView.classList.add('active');
}

// ==========================================
// ฟังก์ชันสลับการแสดงผลรหัสผ่าน (เปิด/ปิดตา)
// ==========================================
function togglePassword(inputId, iconId) {
    const passwordInput = document.getElementById(inputId);
    const toggleIcon = document.getElementById(iconId);

    if (!passwordInput || !toggleIcon) return;

    if (passwordInput.type === 'password') {
        passwordInput.type = 'text';
        toggleIcon.classList.remove('fa-eye');
        toggleIcon.classList.add('fa-eye-slash');
    } else {
        passwordInput.type = 'password';
        toggleIcon.classList.remove('fa-eye-slash');
        toggleIcon.classList.add('fa-eye');
    }
}

// ==========================================
// 2. ระบบดึงข้อมูล สำนัก/สาขา จาก Oracle
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
    if (!supabaseClient) return;
    const facultySelect = document.getElementById('register-faculty');
    const majorSelect = document.getElementById('register-major');
    const programGroup = document.getElementById('register-program-group');
    const programSelect = document.getElementById('register-program');
    
    let universityData = {}; 
    let programChoices = {};

    // A major with several curricula needs the exact program, or course search cannot pick one.
    const hideProgramChoice = () => {
        if (!programGroup || !programSelect) return;
        programGroup.hidden = true;
        programSelect.required = false;
        programSelect.disabled = true;
        programSelect.innerHTML = '<option value="" disabled selected>-- เลือกหลักสูตรของคุณ --</option>';
    };
    const showProgramChoice = (faculty, major) => {
        hideProgramChoice();
        const choices = programChoices[faculty]?.[major] || [];
        if (!programGroup || !programSelect || choices.length < 2) return;
        choices.forEach(choice => {
            const option = document.createElement('option');
            option.value = choice.name;
            option.textContent = choice.curriculumYear && !choice.name.includes(String(choice.curriculumYear))
                ? `${choice.name} (ปี ${choice.curriculumYear})` : choice.name;
            programSelect.appendChild(option);
        });
        programSelect.disabled = false;
        programSelect.required = true;
        programGroup.hidden = false;
    };

    if (facultySelect && majorSelect) {
        try {
            // 🔥 แก้ไข: เติม /api/programs ให้สมบูรณ์
            const response = await fetch(`${window.aiChatConfig.apiBaseUrl.replace(/\/$/, '')}/api/programs`);
            const result = await response.json();
            
            if (result.status === 'success') {
                universityData = result.data;
                programChoices = result.programs && typeof result.programs === 'object' ? result.programs : {};
                
                if (Array.isArray(universityData)) {
                    facultySelect.innerHTML = '<option value="" disabled selected>⚠️ กรุณารีสตาร์ทเซิร์ฟเวอร์ Backend ครับ!</option>';
                    return;
                }

                facultySelect.innerHTML = '<option value="" disabled selected>-- เลือกสำนักวิชาของคุณ --</option>';
                Object.keys(universityData).sort().forEach(faculty => {
                    const option = document.createElement('option');
                    option.value = faculty;
                    option.textContent = faculty;
                    facultySelect.appendChild(option);
                });

                facultySelect.addEventListener('change', function() {
                    const selectedFaculty = this.value;
                    majorSelect.disabled = false;
                    majorSelect.innerHTML = '<option value="" disabled selected>-- เลือกสาขาวิชาของคุณ --</option>';
                    hideProgramChoice();
                    
                    const majors = universityData[selectedFaculty] || [];
                    majors.forEach(major => {
                        const option = document.createElement('option');
                        option.value = major;
                        option.textContent = major;
                        majorSelect.appendChild(option);
                    });
                });

                majorSelect.addEventListener('change', () => showProgramChoice(facultySelect.value, majorSelect.value));
            } else {
                facultySelect.innerHTML = `<option value="" disabled selected>❌ ${String(result.error).replace(/&/g, '&amp;').replace(/</g, '&lt;')}</option>`;
            }
        } catch (error) {
            console.error("Error loading programs:", error);
            facultySelect.innerHTML = '<option value="" disabled selected>❌ โหลดข้อมูลล้มเหลว โปรดตรวจสอบ Backend</option>';
        }
    }
});

// ==========================================
// 3. ระบบสมัครสมาชิก & เข้าสู่ระบบ
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    const loginForm = document.getElementById('form-login');
    const registerForm = document.getElementById('form-register');
    const forgotForm = document.getElementById('form-forgot');
    if (!supabaseClient) {
        for (const form of [loginForm, registerForm, forgotForm]) {
            const submit = form?.querySelector('button[type="submit"]');
            if (submit) submit.disabled = true;
        }
        window.showAppNotice('กรุณาตั้งค่า Frontend/js/site-config.js และลองโหลดหน้าใหม่', { title: 'ระบบบัญชียังไม่พร้อม' });
        return;
    }
    
    if (loginForm) {
        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const button = loginForm.querySelector('button[type="submit"]');
            if (button.disabled) return;
            const email = document.getElementById('login-email').value.trim();
            const password = document.getElementById('login-password');
            const label = button.textContent;
            button.disabled = true;
            button.textContent = 'กำลังเข้าสู่ระบบ…';
            try {
                const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password: password.value });
                if (error || !data?.session) {
                    window.showAppNotice(error?.code === 'email_not_confirmed'
                        ? 'กรุณายืนยันอีเมลจากข้อความที่ Supabase ส่งให้ก่อนเข้าสู่ระบบครับ'
                        : 'เข้าสู่ระบบไม่สำเร็จ กรุณาตรวจอีเมลและรหัสผ่านแล้วลองใหม่ครับ');
                    return;
                }
                const identity = studentSessionIdentity(data.user);
                if (!identity) {
                    window.showAppNotice('ยืนยันบัญชีนักศึกษาไม่สำเร็จ กรุณาเข้าสู่ระบบใหม่ครับ');
                    return;
                }
                localStorage.setItem('sut_student_id', identity.studentId);
                window.location.replace('index.html');
            } catch {
                window.showAppNotice('ติดต่อระบบเข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่ครับ');
            } finally {
                password.value = '';
                button.textContent = label;
                button.disabled = false;
            }
        });
    }
    
    // 🚀 ระบบสมัครสมาชิก (เชื่อมต่อ Supabase จริง!)
    if (registerForm) {
        registerForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            
            const submitBtn = registerForm.querySelector('button[type="submit"]');
            if (submitBtn.disabled) return;
            const originalText = submitBtn.innerText;
            submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังสร้างบัญชี...';
            submitBtn.disabled = true;

            const studentId = document.getElementById('reg-studentid').value.trim().toUpperCase();
            const firstName = document.getElementById('reg-firstname').value.trim();
            const lastName = document.getElementById('reg-lastname').value.trim();
            const email = document.getElementById('reg-email').value.trim();
            const password = document.getElementById('reg-password');
            const faculty = document.getElementById('register-faculty').value;
            const programSelect = document.getElementById('register-program');
            // Save the exact program when the major has several, so search finds one curriculum.
            const major = programSelect && !programSelect.disabled && programSelect.value
                ? programSelect.value : document.getElementById('register-major').value;

            let notice;
            try {
                if (!/^[A-Z0-9-]{1,32}$/.test(studentId)) {
                    window.showAppNotice('กรุณาตรวจรูปแบบรหัสนักศึกษาแล้วลองใหม่ครับ');
                    return;
                }
                const { data: authData, error: authError } = await supabaseClient.auth.signUp({
                    email,
                    password: password.value,
                    options: { emailRedirectTo: authReturnUrl, data: { student_profile: {
                        reported_student_id: studentId, first_name: firstName, last_name: lastName, faculty, major
                    } } }
                });
                if (authError && !['user_already_exists', 'email_exists'].includes(authError.code)) {
                    window.showAppNotice('สร้างบัญชีไม่สำเร็จ กรุณาตรวจอีเมลและข้อกำหนดรหัสผ่าน แล้วลองใหม่ครับ');
                    return;
                }
                if (authError || authData?.user?.identities?.length === 0) {
                    notice = 'หากมีบัญชีด้วยอีเมลนี้แล้ว ให้ตรวจอีเมลยืนยันหรือกลับไปเข้าสู่ระบบด้วยบัญชีเดิมครับ';
                } else if (authData?.session) {
                    const identity = studentSessionIdentity(authData.user);
                    if (!identity) throw new Error('Missing Auth identity');
                    localStorage.setItem('sut_student_id', identity.studentId);
                    window.location.replace('index.html');
                    return;
                } else {
                    if (!authData?.user?.id) throw new Error('Missing Auth user');
                    notice = 'สร้างบัญชีแล้ว โปรเจกต์ Supabase นี้กำหนดให้ยืนยันอีเมล เมื่อยืนยันแล้วเข้าสู่ระบบได้เลยครับ';
                }
            } catch {
                window.showAppNotice('ติดต่อระบบสมัครสมาชิกไม่สำเร็จ กรุณาลองใหม่ครับ');
                return;
            } finally {
                password.value = '';
                submitBtn.innerText = originalText;
                submitBtn.disabled = false;
            }
            await Swal.fire({ icon: 'info', title: 'สถานะการสมัครสมาชิก', text: notice });
            registerForm.reset();
            document.getElementById('login-email').value = email;
            switchAuthView('view-login');
        });
    }
    
    // ลืมรหัสผ่าน: Supabase ส่งลิงก์ไปที่อีเมล ลิงก์พากลับมาหน้านี้ที่ view-reset
    if (forgotForm) {
        forgotForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const button = forgotForm.querySelector('button[type="submit"]');
            if (button.disabled) return;
            const email = document.getElementById('forgot-email').value.trim();
            const label = button.textContent;
            button.disabled = true;
            button.textContent = 'กำลังส่งลิงก์…';
            let cooldown = false;
            try {
                const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo: authReturnUrl });
                if (error) {
                    window.showAppNotice(error.status === 429 || /rate limit/i.test(error.message || '')
                        ? 'ขอลิงก์บ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่ครับ'
                        : 'ส่งลิงก์รีเซ็ตรหัสผ่านไม่สำเร็จ กรุณาตรวจอีเมลแล้วลองใหม่ครับ');
                    return;
                }
                // ไม่บอกว่ามีบัญชีหรือไม่ เพื่อไม่ให้ใช้ตรวจอีเมลของคนอื่นได้
                cooldown = true;
                window.showAppNotice('ถ้าอีเมลนี้มีบัญชีอยู่ ระบบส่งลิงก์ตั้งรหัสผ่านใหม่ไปแล้ว กรุณาตรวจกล่องจดหมายและโฟลเดอร์สแปมครับ', { title: 'ส่งลิงก์แล้ว' });
            } catch {
                window.showAppNotice('ติดต่อระบบไม่สำเร็จ กรุณาลองใหม่ครับ');
            } finally {
                if (!cooldown) {
                    button.textContent = label;
                    button.disabled = false;
                } else {
                    // กันกดซ้ำ: Supabase จำกัดจำนวนอีเมลต่อชั่วโมง
                    let left = 60;
                    const tick = () => {
                        if (left <= 0) { button.textContent = label; button.disabled = false; return; }
                        button.textContent = `ส่งอีกครั้งได้ใน ${left--} วินาที`;
                        setTimeout(tick, 1000);
                    };
                    tick();
                }
            }
        });
    }

    // ตั้งรหัสผ่านใหม่หลังเปิดลิงก์จากอีเมล
    const resetForm = document.getElementById('form-reset');
    if (resetForm) {
        resetForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const button = resetForm.querySelector('button[type="submit"]');
            if (button.disabled || !passwordRecoveryReady) return;
            const password = document.getElementById('reset-password');
            const confirm = document.getElementById('reset-password-confirm');
            if (password.value !== confirm.value) {
                window.showAppNotice('รหัสผ่านทั้งสองช่องไม่ตรงกันครับ');
                return;
            }
            const label = button.textContent;
            button.disabled = true;
            button.textContent = 'กำลังบันทึก…';
            let done = false;
            try {
                const { data, error } = await supabaseClient.auth.updateUser({ password: password.value });
                if (error) {
                    window.showAppNotice(error.code === 'same_password'
                        ? 'รหัสผ่านใหม่ต้องไม่ซ้ำกับรหัสเดิมครับ'
                        : error.code === 'weak_password'
                            ? 'รหัสผ่านง่ายเกินไป กรุณาตั้งให้ยาวขึ้นหรือผสมตัวเลขและตัวอักษรครับ'
                            : error.code === 'session_not_found' || error.status === 401 || error.status === 403
                                ? 'ลิงก์หมดอายุแล้ว กรุณาขอลิงก์ใหม่ครับ'
                                : 'บันทึกรหัสผ่านใหม่ไม่สำเร็จ กรุณาลองใหม่ครับ');
                    return;
                }
                done = true;
                const email = data?.user?.email || '';
                const { error: signOutError } = await supabaseClient.auth.signOut({ scope: 'local' });
                if (signOutError) throw signOutError;
                passwordRecoveryReady = false;
                resetForm.reset();
                document.getElementById('login-email').value = email;
                switchAuthView('view-login');
                window.showAppNotice('ตั้งรหัสผ่านใหม่แล้ว เข้าสู่ระบบด้วยรหัสผ่านใหม่ได้เลยครับ', { title: 'สำเร็จ' });
            } catch {
                window.showAppNotice(done
                    ? 'ตั้งรหัสผ่านใหม่แล้ว แต่ออกจากระบบชั่วคราวไม่สำเร็จ กรุณาโหลดหน้าใหม่แล้วเข้าสู่ระบบครับ'
                    : 'ติดต่อระบบไม่สำเร็จ กรุณาลองใหม่ครับ');
            } finally {
                password.value = '';
                confirm.value = '';
                button.textContent = label;
                button.disabled = !passwordRecoveryReady;
            }
        });
    }

    // เปิดหน้านี้จากลิงก์ในอีเมล
    if (authLinkError) {
        history.replaceState(null, '', authReturnUrl);
        switchAuthView(authLinkType === 'recovery' || authLinkError === 'otp_expired' ? 'view-forgot' : 'view-login');
        window.showAppNotice(authLinkError === 'otp_expired'
            ? 'ลิงก์ในอีเมลหมดอายุหรือถูกใช้ไปแล้ว กรุณาขอลิงก์ใหม่ครับ'
            : 'ลิงก์ในอีเมลใช้ไม่ได้ กรุณาลองใหม่ครับ');
    } else if (authLinkType === 'recovery') {
        switchAuthView('view-reset');
        supabaseClient.auth.getSession().then(({ data, error }) => {
            if (passwordRecoveryReady) return;
            if (!error && data?.session) openPasswordReset();
            else {
                switchAuthView('view-forgot');
                window.showAppNotice('ลิงก์ในอีเมลหมดอายุหรือถูกใช้ไปแล้ว กรุณาขอลิงก์ใหม่ครับ');
            }
        }).catch(() => window.showAppNotice('ติดต่อระบบไม่สำเร็จ กรุณาโหลดหน้าใหม่ครับ'));
    } else if (authLinkType === 'signup' || authLinkType === 'email_change') {
        // ยืนยันอีเมลแล้ว: Supabase สร้าง session ให้ เข้าใช้งานต่อได้เลย
        supabaseClient.auth.getSession().then(({ data }) => {
            const identity = data?.session ? studentSessionIdentity(data.session.user) : null;
            if (identity) {
                localStorage.setItem('sut_student_id', identity.studentId);
                window.location.replace('index.html');
            } else {
                history.replaceState(null, '', authReturnUrl);
                window.showAppNotice('ยืนยันอีเมลแล้ว เข้าสู่ระบบได้เลยครับ', { title: 'สำเร็จ' });
            }
        }).catch(() => window.showAppNotice('ติดต่อระบบไม่สำเร็จ กรุณาโหลดหน้าใหม่ครับ'));
    }
});
