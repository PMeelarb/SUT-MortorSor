// Public settings for the web page, loaded before every other script.
// Both Supabase values are meant to be public: the publishable key can only do
// what the database access rules allow. Never put a secret or service_role key here.
window.sutSupabaseConfig = {
    url: 'https://wgeameqajwbvnvzcnxwm.supabase.co',
    publishableKey: 'sb_publishable_-boyi5cXgE9MRC4v261MnQ_j4DCiZ3Q'
};

// Pages opened on this computer use the local Backend; the published site uses Render.
(() => {
    const onThisComputer = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
    window.aiChatConfig = Object.assign({
        apiBaseUrl: onThisComputer ? 'http://localhost:3000' : 'https://sut-mortorsor-backend.onrender.com'
    }, window.aiChatConfig);
})();
