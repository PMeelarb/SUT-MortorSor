const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../../Frontend/js/site-config.js'), 'utf8');
const load = (hostname, extra = {}) => {
    const window = { location: { hostname }, ...extra };
    vm.runInNewContext(source, { window });
    return window;
};

test('the page on this computer uses the local Backend, the published page uses Render', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]']) assert.equal(load(host).aiChatConfig.apiBaseUrl, 'http://localhost:3000');
    for (const host of ['sut-mortor-sor.vercel.app', '192.168.1.20']) {
        assert.equal(load(host).aiChatConfig.apiBaseUrl, 'https://sut-mortorsor-backend.onrender.com');
    }
    assert.equal(load('sut-mortor-sor.vercel.app', { aiChatConfig: { apiBaseUrl: 'http://other.test' } }).aiChatConfig.apiBaseUrl, 'http://other.test');
});

test('only public Supabase settings are published', () => {
    const { sutSupabaseConfig } = load('localhost');
    assert.match(sutSupabaseConfig.url, /^https:\/\/[a-z0-9]+\.supabase\.co$/);
    assert.match(sutSupabaseConfig.publishableKey, /^sb_publishable_/);
    assert.doesNotMatch(source, /sb_secret_|eyJ[\w-]+\.eyJ/);
});
