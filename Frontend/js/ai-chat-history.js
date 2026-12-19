'use strict';
// Saved AI chat topics: list, open, start new, delete. Sending and drawing messages stay in ai-chat.js.
document.addEventListener('DOMContentLoaded', () => {
    const section = document.querySelector('.ai-chat-section');
    const header = section?.querySelector('.advisor-header');
    const panel = document.getElementById('ai-thread-panel');
    const list = document.getElementById('ai-thread-list');
    const status = document.getElementById('ai-thread-status');
    const toggle = document.getElementById('btn-ai-history');
    if (!section || !panel || !list || !status || !toggle) return;

    let threads = [];
    let loaded = false;
    let loadVersion = 0;
    let openVersion = 0;
    const busyMessage = 'รอ AI ตอบข้อความล่าสุดให้เสร็จก่อนครับ';
    const signedIn = () => typeof verifiedStudentSession !== 'undefined' && Boolean(verifiedStudentSession?.userId);
    const say = text => { status.textContent = text; };
    // Expanded on a wide screen the list is always on the left; otherwise it is a drop-down.
    const isSidebar = () => section.classList.contains('expanded') && !window.matchMedia('(max-width: 600px)').matches;

    function setOpen(open) {
        section.classList.toggle('history-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        if (open) panel.style.top = `${header?.offsetHeight ?? 64}px`;
        if (open && !loaded) load();
    }

    function closeDropDown() {
        if (!isSidebar()) setOpen(false);
    }

    function icon(className) {
        const element = document.createElement('i');
        element.className = className;
        element.setAttribute('aria-hidden', 'true');
        return element;
    }

    function render() {
        const active = window.getAIThreadId?.();
        list.replaceChildren(...threads.map(thread => {
            const item = document.createElement('li');
            item.className = 'ai-thread-item';
            item.setAttribute('aria-current', String(thread.id === active));
            const open = document.createElement('button');
            open.type = 'button';
            open.className = 'ai-thread-open';
            open.textContent = thread.title;
            open.title = thread.title;
            open.addEventListener('click', () => openThread(thread.id));
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'ai-thread-delete';
            remove.setAttribute('aria-label', `ลบหัวข้อ ${thread.title}`);
            remove.title = 'ลบหัวข้อนี้';
            remove.append(icon('fa-solid fa-trash-can'));
            remove.addEventListener('click', () => deleteThread(thread));
            item.append(open, remove);
            return item;
        }));
        if (loaded && !threads.length && !status.textContent) {
            say(signedIn() ? 'ยังไม่มีประวัติแชต เริ่มถามได้เลยครับ' : 'เข้าสู่ระบบเพื่อเก็บประวัติแชต');
        } else if (threads.length && /^(ยังไม่มีประวัติแชต|เข้าสู่ระบบเพื่อเก็บ)/.test(status.textContent)) {
            say('');
        }
    }

    async function load() {
        const version = ++loadVersion;
        if (!signedIn()) {
            threads = [];
            loaded = true;
            say('');
            render();
            return;
        }
        say('กำลังโหลดประวัติแชต…');
        try {
            const result = await window.requestAIThreads();
            if (version !== loadVersion) return;
            threads = Array.isArray(result.threads) ? result.threads : [];
            loaded = true;
            say('');
            render();
        } catch (error) {
            if (version === loadVersion) say(error.message || 'โหลดประวัติแชตไม่สำเร็จ กรุณาลองใหม่');
        }
    }

    async function openThread(id) {
        if (window.isAIChatBusy?.()) return say(busyMessage);
        const version = ++openVersion;
        say('กำลังเปิดหัวข้อ…');
        try {
            const data = await window.requestAIThread(id);
            if (version !== openVersion) return;
            if (!window.openAIThread(data)) return say(busyMessage);
            say('');
            render();
            closeDropDown();
        } catch (error) {
            if (version !== openVersion) return;
            say(error.message || 'เปิดหัวข้อไม่สำเร็จ กรุณาลองใหม่');
            // A topic deleted in another tab: refresh the list.
            if (/ไม่พบหัวข้อ/.test(error.message || '')) load();
        }
    }

    async function deleteThread(thread) {
        if (!window.confirm(`ลบหัวข้อ "${thread.title}" หรือไม่? ข้อความในหัวข้อนี้จะหายทั้งหมด`)) return;
        say('กำลังลบหัวข้อ…');
        try {
            await window.deleteAIThread(thread.id);
            threads = threads.filter(item => item.id !== thread.id);
            if (window.getAIThreadId?.() === thread.id) window.startNewAIChat();
            say('');
            render();
        } catch (error) {
            say(error.message || 'ลบหัวข้อไม่สำเร็จ กรุณาลองใหม่');
        }
    }

    function newChat() {
        if (!window.startNewAIChat()) return say(busyMessage);
        say('');
        render();
        closeDropDown();
        document.getElementById('ai-msg-input')?.focus();
    }

    // Called by ai-chat.js after each reply that was (or was meant to be) saved.
    window.onAIThreadSaved = saved => {
        if (!saved?.threadId) return render();
        if (saved.code === 'THREAD_NOT_FOUND') {
            threads = threads.filter(thread => thread.id !== saved.threadId);
            return render();
        }
        const existing = threads.find(thread => thread.id === saved.threadId);
        threads = [existing || { id: saved.threadId, title: saved.title || 'แชตใหม่' },
            ...threads.filter(thread => thread.id !== saved.threadId)];
        render();
    };
    // Another account: forget its topics; load again when the list is next shown.
    window.onAIAccountChange = () => {
        threads = [];
        loaded = false;
        loadVersion++;
        say('');
        render();
        if (isSidebar() || section.classList.contains('history-open')) load();
    };

    toggle.addEventListener('click', () => setOpen(!section.classList.contains('history-open')));
    document.getElementById('btn-ai-new-chat')?.addEventListener('click', newChat);
    document.getElementById('ai-thread-new')?.addEventListener('click', newChat);
    document.addEventListener('click', event => {
        if (section.classList.contains('history-open') && !isSidebar()
            && !panel.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && section.classList.contains('history-open') && !isSidebar()) {
            setOpen(false);
            toggle.focus();
        }
    });
    // Expanding the chat shows the list on the left, so load it then.
    new MutationObserver(() => {
        if (isSidebar() && !loaded) load();
    }).observe(section, { attributes: true, attributeFilter: ['class'] });
});
