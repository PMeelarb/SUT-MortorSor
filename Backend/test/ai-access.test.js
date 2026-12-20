const test = require('node:test');
const assert = require('node:assert/strict');
const { signInProblem, createRateLimiter, aiLimits, allowedOrigins } = require('../src/services/aiAccess');
const { createAdvisorProfileReader } = require('../src/services/advisorProfile');
const { createAIChatController } = require('../src/controllers/aiChatController');
const { createTranscribeHandler } = require('../src/services/speechToText');

const response = () => ({ statusCode: 200, headers: {}, set(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });

test('only a sign-in confirmed by Supabase opens the AI', async () => {
    const id = '40400000-0000-4000-a000-000000000001';
    const reader = (auth, profiles) => createAdvisorProfileReader({ url: 'https://fixture.supabase.co', publicKey: 'sb_publishable_fixture',
        fetcher: async url => (url.pathname === '/auth/v1/user' ? auth() : profiles()) });
    const user = () => Response.json({ id });
    const cases = [
        [user, () => Response.json([]), null],
        [user, () => Response.json({}, { status: 503 }), null],
        [user, () => { throw new Error('timeout'); }, null],
        [() => Response.json({ id, is_anonymous: true }), () => Response.json([]), 401],
        [() => Response.json({}, { status: 401 }), () => Response.json([]), 401],
        [() => Response.json({}, { status: 503 }), () => Response.json([]), 503],
        [() => { throw new Error('timeout'); }, () => Response.json([]), 503]
    ];
    for (const [auth, profiles, expected] of cases) {
        const identity = await reader(auth, profiles)('Bearer fixture');
        assert.equal(signInProblem(identity, ' AI')?.status ?? null, expected, JSON.stringify(identity));
    }
    assert.equal(signInProblem(undefined, ' AI').status, 503);
});

test('limits count each student alone and open again when the window ends', () => {
    let time = 0;
    const limit = createRateLimiter({ perMinute: 2, perDay: 3, now: () => time });
    assert.equal(limit('a'), null);
    time = 1000;
    assert.equal(limit('a'), null);
    const fast = limit('a');
    assert.equal(fast.status, 429);
    assert.equal(fast.retryAfter, 59);
    assert.match(fast.error, /59 วินาที/);
    assert.equal(limit('b'), null, 'another student is not affected');
    time = 60000;
    assert.equal(limit('a'), null, 'refused requests were not counted');
    time = 120000;
    assert.match(limit('a').error, /ครบ 3 ครั้ง/);
    time = 24 * 60 * 60 * 1000;
    assert.equal(limit('a'), null);
});

test('chat and microphone stop before the model when the limit is reached', async () => {
    const identity = async () => ({ status: 'verified', userId: 'u', profile: {} });
    let chats = 0;
    const controller = createAIChatController({ chat: async () => { chats++; return { reply: 'ok' }; } }, identity,
        { limit: createRateLimiter({ perMinute: 1, perDay: 9 }) });
    let voices = 0;
    const voice = createTranscribeHandler(identity, async () => { voices++; return 'ok'; }, createRateLimiter({ perMinute: 1, perDay: 9 }));
    const audio = { get: name => (name === 'Content-Type' ? 'audio/webm' : 'Bearer x'), body: Buffer.from('a') };
    for (const run of [res => controller.chat({ headers: {}, body: { message: 'q' } }, res), res => voice(audio, res)]) {
        const first = response();
        await run(first);
        assert.equal(first.statusCode, 200);
        const second = response();
        await run(second);
        assert.equal(second.statusCode, 429);
        assert.equal(second.body.code, 'RATE_LIMITED');
        assert.ok(Number(second.headers['Retry-After']) > 0);
    }
    assert.deepEqual([chats, voices], [1, 1]);
});

test('limits and allowed web pages come from the environment and bad values stop startup', () => {
    assert.deepEqual(aiLimits({}), { perMinute: 10, perDay: 200 });
    assert.deepEqual(aiLimits({ AI_LIMIT_PER_MINUTE: '5', AI_LIMIT_PER_DAY: '50' }), { perMinute: 5, perDay: 50 });
    for (const value of ['0', '-1', 'many', '1.5']) assert.throws(() => aiLimits({ AI_LIMIT_PER_DAY: value }), /AI_LIMIT_PER_DAY/);
    assert.deepEqual(allowedOrigins({ ALLOWED_ORIGINS: 'https://a.example/, http://localhost:5500' }), ['https://a.example', 'http://localhost:5500']);
    for (const value of ['*', 'a.example', 'https://a.example/page']) assert.throws(() => allowedOrigins({ ALLOWED_ORIGINS: value }), /ALLOWED_ORIGINS/);
});
