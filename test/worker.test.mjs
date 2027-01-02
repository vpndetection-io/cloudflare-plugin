// The built Worker in workerd, through Miniflare: every outbound request lands in a stub that plays the
// API, Turnstile and the site behind the Worker.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, test } from 'node:test';

import { convertV4MiniflareOptions, Miniflare } from 'miniflare';

const API = 'https://api.vpndetection.io';
const SITE = 'https://example.com';
const SETUP = 'https://vpndetection.someone.workers.dev';
const KEY = 'test-key';
const VPN = '185.65.134.1';
const VPN_V6 = '2a03:1b20:3:f011::a01d';
const CLEAN = '81.2.69.142';
const CRAWLER = '66.249.66.1';
const RELAY = '172.225.46.64';
const CAPPED = '45.33.32.158';
const BROWSER = { accept: 'text/html,application/xhtml+xml' };
const GOOGLEBOT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36';
const wrangler = await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
const compatibilityDate = /"compatibility_date":\s*"([^"]+)"/.exec(wrangler)[1];

// Answers as the API serves them: a paid plan's for a VPN server, and the free plan's, which has no
// is_hosting, no bot detail and no network type. Each other answer is the paid one with every flag off but its own.
const PAID = JSON.parse(await readFile(new URL('./fixtures/paid.json', import.meta.url), 'utf8'));
const FREE = JSON.parse(await readFile(new URL('./fixtures/free.json', import.meta.url), 'utf8'));
const NEUTRAL = Object.fromEntries(Object.entries(PAID).map(([k, v]) => {
    if (k.startsWith('is_')) {
        return [k, false];
    }
    return [k, Array.isArray(v) ? [] : (v !== null && typeof v === 'object' && !['location', 'asn', 'company',
        'abuse'].includes(k) ? {} : v)];
}));
const ISP_PROXY = '45.33.32.160';
const ANSWERS = {
    [VPN]: PAID,
    [CLEAN]: { ...NEUTRAL, ip: CLEAN, is_resproxy: true, resproxy: { provider: 'example', hits: 5 } },
    [CRAWLER]: {
        ...NEUTRAL, ip: CRAWLER, is_hosting: true, is_bot: true,
        bot: { provider: 'google', provider_name: 'Google', agents: ['Googlebot'], verified: true },
    },
    [RELAY]: { ...NEUTRAL, ip: RELAY, is_relay: true, is_hosting: true },
    '185.65.134.2': { ...PAID, ip: '185.65.134.2' },
    '45.33.32.156': FREE,
    // Googlebot's address as the free plan answered it until spec 2026.11.26: the network's type, no is_bot.
    '66.249.66.3': { ...FREE, ip: '66.249.66.3', asn: { ...FREE.asn, type: 'hosting' } },
    '45.33.32.157': { ...NEUTRAL, ip: '45.33.32.157', is_hosting: true },
    [ISP_PROXY]: {
        ...NEUTRAL, ip: ISP_PROXY, is_ispproxy: true,
        ispproxy: { provider: 'example', provider_name: 'Example', confidence: 'high', first_seen: '2026-11-20', last_seen: '2026-12-04' },
    },
    // An answer past the organization's lookups with every field: the basics, with no is_vpn.
    [CAPPED]: { ...Object.fromEntries(Object.entries(FREE).filter(([k]) => k !== 'is_vpn')), ip: '45.33.32.158',
        cap_reached: true },
};
ANSWERS[VPN_V6] = { ...ANSWERS[VPN], ip: VPN_V6 };
ANSWERS['81.2.69.143'] = { ...ANSWERS[CLEAN], ip: '81.2.69.143' };
ANSWERS['81.2.69.144'] = { ...ANSWERS[CLEAN], ip: '81.2.69.144' };
// Googlebot's network, vouched for, from an address the stub's agent check does not bear Googlebot out on.
ANSWERS['66.249.66.2'] = { ...ANSWERS[CRAWLER], ip: '66.249.66.2' };

// A relay whose address a proxy pool holds as well, and a crawler's address on a plan that answers is_hosting and no bot.
const POOLED_RELAY = '146.75.128.1';
ANSWERS[POOLED_RELAY] = {
    ...ANSWERS[RELAY], ip: POOLED_RELAY, is_pubproxy: true, is_resproxy: true, is_mobproxy: true, is_dcproxy: true, is_ispproxy: true,
};
const UNVOUCHED_CRAWLER = '66.249.66.4';
ANSWERS[UNVOUCHED_CRAWLER] = {
    ...Object.fromEntries(Object.entries(NEUTRAL).filter(([k]) => k !== 'bot')), ip: UNVOUCHED_CRAWLER, is_hosting: true,
};

const BUNDLE = new URL('../dist/index.js', import.meta.url).pathname;

let stub = freshStub();
function freshStub() {
    return { lookups: 0, apiStatus: 200, apiDelayMs: 0, plan: 'Starter', userAgents: [], agentsSent: [], origin: [] };
}

async function outbound(request) {
    const url = new URL(request.url);
    if (url.origin === API) {
        stub.userAgents.push(request.headers.get('User-Agent'));
        if (![`Bearer ${KEY}`, 'Bearer second-key'].includes(request.headers.get('Authorization'))) {
            return Response.json({ rc: 'BAD_API_KEY' }, { status: 401 });
        }
        if (url.pathname === '/api/v1/entitlement') {
            return Response.json({
                org_id: 'org_test',
                apikey: { id: 'key_test', allowed_cidrs: [] },
                plan: { key: 'starter', name: stub.plan, tier: 'paid' },
                usage: { requests: 12, quota: 100000, window_start: '2026-11-01T00:00:00Z',
                    window_end: '2026-12-01T00:00:00Z' },
            });
        }
        stub.lookups++;
        if (stub.apiDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, stub.apiDelayMs));
        }
        if (stub.apiStatus !== 200) {
            return Response.json({ rc: 'INTERNAL' }, { status: stub.apiStatus });
        }
        if (stub.apiBody !== undefined) {
            return new Response(stub.apiBody, { headers: { 'content-type': 'application/json' } });
        }
        const ip = decodeURIComponent(url.pathname.slice(1));
        const answer = ANSWERS[ip];
        if (answer === undefined) {
            return Response.json({ rc: 'NOT_FOUND' }, { status: 404 });
        }
        const agent = url.searchParams.get('user_agent');
        stub.agentsSent.push(agent);
        // A verdict comes with a paid answer alone, which the free one's missing is_hosting tells apart.
        if (agent === null || !('is_hosting' in answer)) {
            return Response.json(answer);
        }
        const crawler = /Googlebot|GPTBot/.test(agent);
        const verdict = crawler ? (ip === CRAWLER ? 'verified' : 'spoofed') : 'not_bot';
        return Response.json({
            ...answer,
            user_agent: { agent: crawler ? 'Googlebot' : 'Chrome', kind: crawler ? 'bot' : 'browser', verdict: verdict },
        });
    }
    if (url.href === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
        const form = new URLSearchParams(await request.text());
        const good = form.get('response') === 'good' && form.get('secret') === 'turnstile-secret';
        return Response.json({ success: good });
    }
    if (url.host === new URL(SITE).host) {
        stub.origin.push({ path: url.pathname, headers: Object.fromEntries(request.headers), body: await request.text() });
        return new Response(`origin ${url.pathname}`, { headers: { 'content-type': 'text/plain' } });
    }
    return new Response('unexpected request', { status: 599 });
}

// Each Worker ends with the test that made it, passed or failed: kept to the end of the suite, some hundred
// workerd processes ran at once.
const workers = [];
afterEach(async () => {
    await Promise.all(workers.splice(0).map((mf) => mf.dispose()));
});

// `prelude` runs in the Worker ahead of its own code.
async function worker(vars = {}, { prelude, ...options } = {}) {
    const mf = new Miniflare(convertV4MiniflareOptions({
        modules: true,
        ...(prelude === undefined
            ? { scriptPath: BUNDLE }
            : { script: `${prelude}\n${await readFile(BUNDLE, 'utf8')}` }),
        compatibilityDate: compatibilityDate,
        // A setting given as undefined is left out, as the Deploy button leaves every one but the key.
        // The lookup gets the longest wait allowed: on a busy machine a Worker's first one can take seconds, and past
        // the 2.5 s default the visitor is let through, which fails a test about something else.
        bindings: Object.fromEntries(Object.entries({
            VPNDETECTION_API_KEY: KEY, BLOCK: 'vpn,tor', ACTION: 'block', TIMEOUT_MS: '30000', ...vars,
        }).filter(([, value]) => value !== undefined)),
        outboundService: outbound,
        ...options,
    }));
    workers.push(mf);
    await mf.ready;
    return mf;
}

async function visit(mf, ip, path = '/', init = {}) {
    stub.origin = [];
    const response = await mf.dispatchFetch(`${SITE}${path}`, {
        ...init,
        headers: { 'CF-Connecting-IP': ip, ...BROWSER, ...(init.headers ?? {}) },
        redirect: 'manual',
    });
    return { response: response, body: await response.text(), origin: stub.origin.at(-1) };
}

function forwarded(origin) {
    const raw = origin?.headers['x-vpndetection'];
    return raw === undefined ? undefined : JSON.parse(raw);
}

describe('blocking', () => {
    test('a VPN visitor is refused with the block page, and never reaches the site', async () => {
        stub = freshStub();
        const mf = await worker();
        const { response, body, origin } = await visit(mf, VPN);
        assert.equal(response.status, 403);
        assert.match(body, /Access denied/);
        assert.match(body, /connections through a VPN/);
        assert.match(body, new RegExp(VPN.replaceAll('.', '\\.')));
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.equal(origin, undefined);
    });

    test('with the API key its only binding, it refuses VPNs and lets everyone else through', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: undefined, ACTION: undefined });
        const vpn = await visit(mf, VPN);
        assert.equal(vpn.response.status, 403);
        assert.equal(vpn.origin, undefined);
        const clean = await visit(mf, CLEAN, '/pricing');
        assert.equal(clean.response.status, 200);
        assert.equal(forwarded(clean.origin).matched, false);
    });

    test('anything but a browser gets JSON', async () => {
        stub = freshStub();
        const mf = await worker();
        const { response, body } = await visit(mf, VPN, '/api/orders', { headers: { accept: 'application/json' } });
        assert.equal(response.status, 403);
        assert.deepEqual(JSON.parse(body), { error: 'access denied' });
    });

    test('a clean visitor reaches the site with the answer in X-VPNDetection', async () => {
        stub = freshStub();
        const mf = await worker();
        const { response, body, origin } = await visit(mf, CLEAN, '/pricing');
        assert.equal(response.status, 200);
        assert.equal(body, 'origin /pricing');
        const rec = forwarded(origin);
        assert.equal(rec.ip, CLEAN);
        assert.equal(rec.matched, false);
        assert.deepEqual(rec.signals, []);
        assert.equal(rec.result.is_resproxy, true);
    });

    test('a non-ASCII value in the answer travels as JSON escapes', async () => {
        stub = freshStub();
        const mf = await worker({ ACTION: 'log' });
        const { origin } = await visit(mf, VPN);
        assert.match(origin.headers['x-vpndetection'], /"currency_symbol":"\\u20ac"/);
        assert.equal(forwarded(origin).result.location.currency_symbol, '€');
    });

    test('a copy of X-VPNDetection the visitor sent never reaches the site', async () => {
        stub = freshStub();
        const mf = await worker({ ACTION: 'log' });
        const forged = JSON.stringify({ matched: false, signals: [] });
        const { origin } = await visit(mf, VPN, '/', { headers: { 'X-VPNDetection': forged } });
        assert.equal(forwarded(origin).matched, true);
        const allowed = await worker({ ALLOW_PATHS: '/open/' });
        const second = await visit(allowed, VPN, '/open/page', { headers: { 'X-VPNDetection': forged } });
        assert.equal(second.origin.headers['x-vpndetection'], undefined);
    });

    test('FORWARD false sends no answer to the site', async () => {
        stub = freshStub();
        const mf = await worker({ FORWARD: 'false' });
        const { origin } = await visit(mf, CLEAN);
        assert.equal(origin.headers['x-vpndetection'], undefined);
    });

    test('ACTION log lets a match through, marked', async () => {
        stub = freshStub();
        const mf = await worker({ ACTION: 'log' });
        const { response, origin } = await visit(mf, VPN);
        assert.equal(response.status, 200);
        assert.deepEqual(forwarded(origin).signals, ['vpn']);
        assert.equal(forwarded(origin).matched, true);
    });

    test('BLOCK_MESSAGE replaces the sentence a blocked visitor reads', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK_MESSAGE: 'No VPNs <here>, please.' });
        const { body } = await visit(mf, VPN);
        assert.match(body, /No VPNs &#60;here&#62;, please\./);
    });
});

describe('signals', () => {
    test('residential proxy sightings count from PROXY_MIN_HITS, inclusive', async () => {
        stub = freshStub();
        const at = await worker({ BLOCK: 'resproxy', PROXY_MIN_HITS: '5' });
        assert.equal((await visit(at, CLEAN)).response.status, 403);
        const above = await worker({ BLOCK: 'resproxy', PROXY_MIN_HITS: '6' });
        assert.equal((await visit(above, CLEAN)).response.status, 200);
    });

    test('an ISP proxy is its own signal, which PROXY_MIN_HITS leaves alone', async () => {
        stub = freshStub();
        const isp = await worker({ BLOCK: 'ispproxy', PROXY_MIN_HITS: '50' });
        assert.equal((await visit(isp, ISP_PROXY)).response.status, 403);
        const logged = await worker({ BLOCK: 'ispproxy', ACTION: 'log' });
        assert.deepEqual(forwarded((await visit(logged, ISP_PROXY)).origin).signals, ['ispproxy']);
        const dc = await worker({ BLOCK: 'dcproxy' });
        assert.equal((await visit(dc, ISP_PROXY)).response.status, 200);
    });

    test('a verified bot is never refused, even on a hosting network', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'hosting' });
        const { response, origin } = await visit(mf, CRAWLER);
        assert.equal(response.status, 200);
        assert.equal(forwarded(origin).exempt, 'verified-bot');
        assert.equal(forwarded(origin).matched, false);
    });

    test('a privacy relay is judged as a relay alone, not as hosting', async () => {
        stub = freshStub();
        const hosting = await worker({ BLOCK: 'hosting' });
        assert.equal((await visit(hosting, RELAY)).response.status, 200);
        const relay = await worker({ BLOCK: 'relay' });
        assert.equal((await visit(relay, RELAY)).response.status, 403);
    });

    test('hosting is a paid answer\'s: a free one never matches it, nor refuses a crawler by its network', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'hosting' });
        assert.equal((await visit(mf, '45.33.32.156')).response.status, 200);
        assert.equal((await visit(mf, '66.249.66.3', '/', { headers: { 'User-Agent': GOOGLEBOT } })).response.status, 200);
        assert.equal((await visit(mf, '45.33.32.157')).response.status, 403);
    });

    test('a privacy relay seen in a proxy pool is no proxy either', async () => {
        stub = freshStub();
        const proxies = 'hosting,pubproxy,resproxy,mobproxy,dcproxy,ispproxy';
        assert.equal((await visit(await worker({ BLOCK: proxies }), POOLED_RELAY)).response.status, 200);
        assert.equal((await visit(await worker({ BLOCK: `${proxies},relay` }), POOLED_RELAY)).response.status, 403);
    });

    test('a search engine\'s crawler passes on a plan whose answer vouches for no bot', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'hosting' });
        const { response, origin } = await visit(mf, UNVOUCHED_CRAWLER);
        assert.equal(response.status, 200);
        assert.equal(forwarded(origin).exempt, 'verified-bot');
        assert.equal((await visit(mf, '45.33.32.157')).response.status, 403);
    });

    test('a refused key is said in the log, since every visitor then goes through', async () => {
        for (const status of [401, 403]) {
            stub = freshStub();
            stub.apiStatus = status;
            const logs = [];
            const mf = await worker({}, { handleStructuredLogs: (log) => logs.push(log.message) });
            assert.equal((await visit(mf, VPN)).response.status, 200);
            assert.ok(logs.some((line) => line.includes('the API refused this API key') && line.includes('let through')),
                `${status}: ${logs.join('\n')}`);
        }
    });

    test('while the API is down, a page\'s files wait on one failed lookup and not on one each', async () => {
        stub = freshStub();
        stub.apiStatus = 500;
        const mf = await worker({});
        for (let i = 0; i < 5; i++) {
            assert.equal(forwarded((await visit(mf, VPN)).origin).error, 'server_error');
        }
        assert.equal(stub.lookups, 1);
    });

    test('a free answer without the network\'s type is still read', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn', FAIL_CLOSED: 'true' });
        const { response, origin } = await visit(mf, '45.33.32.156');
        assert.equal(response.status, 200);
        assert.equal(forwarded(origin).error, undefined);
        assert.equal(forwarded(origin).result.ip, '45.33.32.156');
    });

    test('a capped answer is a failed lookup: let through, named in the header, logged at error level', async () => {
        stub = freshStub();
        const logs = [];
        const mf = await worker({ BLOCK: 'vpn' }, { handleStructuredLogs: (log) => logs.push(log) });
        for (let i = 0; i < 2; i++) {
            const { response, origin } = await visit(mf, CAPPED);
            assert.equal(response.status, 200);
            assert.equal(forwarded(origin).error, 'quota_exceeded');
            assert.equal(forwarded(origin).result, undefined);
        }
        const errors = logs.filter((log) => log.level === 'error' && log.message.includes('quota_exceeded'));
        assert.equal(errors.length, 1, 'once a minute, not once a request');
    });

    test('FAIL_CLOSED refuses a capped lookup', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn', FAIL_CLOSED: 'true' });
        const { response, body, origin } = await visit(mf, CAPPED);
        assert.equal(response.status, 403);
        assert.match(body, /couldn&#39;t check your connection/);
        assert.equal(origin, undefined);
    });

    test('a refusal names what was found, and asks to turn off only what a visitor can', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,hosting' });
        const vpn = await visit(mf, VPN);
        assert.match(vpn.body, /connections through a VPN or from a hosting or cloud network\. Turn it off/);
        const server = await visit(mf, '45.33.32.157');
        assert.match(server.body, /connections from a hosting or cloud network\.<\/p>/);
    });

    test('spoofed refuses a client posing as a crawler, sending the agent only while BLOCK names it', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,spoofed' });
        const forged = await visit(mf, CLEAN, '/', { headers: { 'User-Agent': GOOGLEBOT } });
        assert.equal(forged.response.status, 403);
        assert.match(forged.body, /connections from a client posing as a known crawler\.<\/p>/);
        assert.deepEqual(stub.agentsSent, [GOOGLEBOT]);
        const real = await visit(mf, CRAWLER, '/', { headers: { 'User-Agent': GOOGLEBOT } });
        assert.equal(real.response.status, 200);
        assert.equal(forwarded(real.origin).result.user_agent.verdict, 'verified');
        const person = await visit(mf, CLEAN, '/', { headers: { 'User-Agent': CHROME } });
        assert.equal(person.response.status, 200);
        assert.equal(forwarded(person.origin).matched, false);
        const vpn = await visit(mf, VPN, '/', { headers: { 'User-Agent': GOOGLEBOT } });
        assert.equal(vpn.response.status, 403);

        stub = freshStub();
        const off = await worker({ BLOCK: 'vpn' });
        assert.equal((await visit(off, CLEAN, '/', { headers: { 'User-Agent': GOOGLEBOT } })).response.status, 200);
        assert.deepEqual(stub.agentsSent, [null]);
    });

    test('a verified crawler\'s address spares what the address is, never a spoofed agent', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'hosting,spoofed' });
        const verified = await visit(mf, CRAWLER, '/', { headers: { 'User-Agent': GOOGLEBOT } });
        assert.equal(verified.response.status, 200);
        assert.equal(forwarded(verified.origin).exempt, 'verified-bot');
        const posing = await visit(mf, '66.249.66.2', '/', { headers: { 'User-Agent': GOOGLEBOT } });
        assert.equal(posing.response.status, 403);
        assert.match(posing.body, /posing as a known crawler/);
    });

    test('an address costs one lookup for any number of browsers and at most four more for crawlers', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,spoofed' });
        for (let i = 0; i < 20; i++) {
            const agent = CHROME.replace('142.0', `142.0.${i}`);
            const person = await visit(mf, CLEAN, '/', { headers: { 'User-Agent': agent } });
            assert.equal(person.response.status, 200);
        }
        assert.equal(stub.lookups, 1);
        assert.deepEqual(stub.agentsSent, [null]);
        for (let i = 0; i < 20; i++) {
            const forged = await visit(mf, CLEAN, '/', { headers: { 'User-Agent': `${GOOGLEBOT} ${i}` } });
            assert.equal(forged.response.status, 403, `forged crawler ${i}`);
        }
        assert.equal(stub.lookups, 5);
    });

    test('an address is looked up with at most four crawler agents an hour, answers cached or not', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,spoofed', CACHE_TTL: '0' });
        for (let i = 0; i < 8; i++) {
            const forged = await visit(mf, CLEAN, '/', { headers: { 'User-Agent': `${GOOGLEBOT} ${i}` } });
            assert.equal(forged.response.status, 403, `forged crawler ${i}`);
        }
        assert.equal(stub.agentsSent.filter((agent) => agent !== null).length, 4);
    });

    test('a crawler\'s agent the SDK withheld is spoofed, though none before it was judged', async () => {
        const GPTBOT = 'Mozilla/5.0 (compatible; GPTBot/1.4; +https://openai.com/gptbot)';
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,spoofed' });
        stub.apiDelayMs = 300;
        const forged = (i) => visit(mf, CLEAN, '/', { headers: { 'User-Agent': `${GOOGLEBOT} ${i}` } });
        const at = await Promise.all(Array.from({ length: 8 }, (_, i) => forged(i)));
        assert.deepEqual(at.map((v) => v.response.status), Array(8).fill(403), 'eight at once');
        const other = (i) => visit(mf, '81.2.69.144', '/', { headers: { 'User-Agent': `${GPTBOT} ${i}` } });
        const others = await Promise.all(Array.from({ length: 8 }, (_, i) => other(i)));
        assert.deepEqual(others.map((v) => v.response.status), Array(8).fill(403), 'and of a crawler with no published list');
        const padded = { 'User-Agent': `${'x'.repeat(1100)} ${GOOGLEBOT}` };
        assert.equal((await visit(mf, '81.2.69.143', '/', { headers: padded })).response.status, 403);
        assert.equal((await visit(mf, CRAWLER, '/', { headers: padded })).response.status, 200, 'vouched for');
        const behind = { 'User-Agent': `x-bot ${'x'.repeat(1100)} ${GOOGLEBOT}` };
        assert.equal((await visit(mf, '81.2.69.143', '/', { headers: behind })).response.status, 403, 'behind another name');
        const decoy = { 'User-Agent': `x-bot ${'x'.repeat(1100)} ${GPTBOT}` };
        assert.equal((await visit(mf, '81.2.69.143', '/', { headers: decoy })).response.status, 403, 'and of any other crawler');
        assert.equal((await visit(mf, '45.33.32.156', '/', { headers: padded })).response.status, 200, 'a plan with no verdict');
    });

    test('a crawler\'s agent the SDK withheld passes once one of its address\'s was judged and none was spoofed', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' });
        const claims = (name) => visit(mf, CLEAN, '/', { headers: { 'User-Agent': `${name} (compatible; monitor-bot)` } });
        assert.equal((await claims('first')).response.status, 200);
        stub.apiDelayMs = 300;
        const at = await Promise.all(Array.from({ length: 8 }, (_, i) => claims(`next ${i}`)));
        assert.deepEqual(at.map((v) => v.response.status), Array(8).fill(200));
        assert.equal(stub.agentsSent.filter((agent) => agent !== null).length, 4, 'the SDK withheld the rest');
    });

    test('four harmless names buy a forged search engine\'s crawler nothing', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' });
        const claims = (agent) => visit(mf, CLEAN, '/', { headers: { 'User-Agent': agent } });
        for (const name of ['a', 'b', 'c', 'd', 'e']) {
            assert.equal((await claims(`${name}-monitor-bot`)).response.status, 200, name);
        }
        assert.equal((await claims(GOOGLEBOT)).response.status, 403);
        const ads = 'Mozilla/5.0 (compatible; adidxbot/2.0; +http://www.bing.com/bingbot.htm)';
        assert.equal((await claims(ads)).response.status, 200, 'a link to Bingbot\'s page');
        for (const link of ['http://x,Googlebot/2.1', '+http://example.com/Googlebot/2.1',
            '+http://www.bing.com/bingbot.htm/Googlebot/2.1']) {
            const hidden = `Mozilla/5.0 (compatible; ${link})`;
            assert.equal((await claims(hidden)).response.status, 403, `a name in a link: ${link}`);
        }
        assert.equal((await visit(mf, CRAWLER, '/', { headers: { 'User-Agent': GOOGLEBOT } })).response.status, 200);
    });

    test('an outage leaves no honest bot looking forged', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' });
        const claims = (i) => visit(mf, CLEAN, '/', { headers: { 'User-Agent': `reader-${i}-bot` } });
        stub.apiStatus = 500;
        await Promise.all([1, 2, 3, 4].map((i) => claims(i)));
        stub.apiStatus = 200;
        // A failed lookup stands for its address for ten seconds.
        await new Promise((resolve) => setTimeout(resolve, 10_200));
        assert.equal((await claims(5)).response.status, 200);
        assert.deepEqual(stub.agentsSent, [null], 'the SDK withheld it');
    });

    test('an honest bot isn\'t refused for a forged crawler on its address', async () => {
        // The record as other copies of the Worker left it: two bots judged and passed, one of them found forged since.
        const tagOf = (agent) => createHash('sha256').update(agent).digest('hex').slice(0, 16);
        const bot = 'uptime-monitor-bot/2.0';
        const turned = 'price-watch-bot/1.0';
        const tags = [tagOf(bot), tagOf(turned)];
        const record = JSON.stringify({ agents: tags, honest: tags, forged: [tagOf(turned)], until: Date.now() + 3_600_000 });
        const prelude = `Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => undefined,
        } } });`;
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' }, { prelude: prelude });
        const claims = (agent) => visit(mf, CLEAN, '/', { headers: { 'User-Agent': agent } });
        // At once, so each goes ahead of the others' verdicts and the SDK has counted its four.
        stub.apiDelayMs = 300;
        const forged = await Promise.all([1, 2, 3, 4].map((i) => claims(`${GOOGLEBOT} ${i}`)));
        assert.deepEqual(forged.map((v) => v.response.status), Array(4).fill(403));
        assert.equal((await claims(bot)).response.status, 200);
        assert.equal(stub.agentsSent.at(-1), null, 'the SDK withheld it');
        assert.equal((await claims(turned)).response.status, 403, 'the later verdict stands');
    });

    test('an address another copy found forging stays known where its record is read only once', async () => {
        const tag = createHash('sha256').update('GPTBot/1').digest('hex').slice(0, 16);
        const record = JSON.stringify({ agents: [tag], honest: [], forged: [tag], until: Date.now() + 3_600_000 });
        const prelude = `let reads = 0;
            const readOnce = () => ++reads > 5 ? new Promise(() => {}) : Promise.resolve(new Response('${record}'));
            Object.defineProperty(globalThis, 'caches', { value: { default: {
                match: (key) => key.url.includes('/__agents/') ? readOnce() : Promise.resolve(undefined),
                put: async () => {},
            } } });`;
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' }, { prelude: prelude });
        stub.apiDelayMs = 300;
        const at = await Promise.all([1, 2, 3, 4, 5].map((i) => (
            visit(mf, CLEAN, '/', { headers: { 'User-Agent': `reader-${i}-bot` } })
        )));
        assert.deepEqual(at.map((v) => v.response.status).sort(), [200, 200, 200, 200, 403], 'the one the SDK withheld');
    });

    test('a crawler\'s name is seen where the API stops reading the agent, and one before it keeps its verdict', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' });
        const claims = async (agent, ip = CLEAN) => (await visit(mf, ip, '/', { headers: { 'User-Agent': agent } })).response.status;
        const near = `x-bot ${'x'.repeat(1015 - 6)}robot/1.0 (${'y'.repeat(200)})`;
        assert.equal(await claims(near), 200, 'a name that ends before the cut');
        for (const [name, before] of [['GPTBot', 5], ['GPTBot', 4], ['+http://a.example', 3]]) {
            const cut = `x-bot ${'x'.repeat(1024 - 6 - before)}${name}`;
            assert.equal(await claims(cut), 403, `${before} characters of ${name} before the cut`);
        }
        // Another operator's bot, vouched for there, so nothing but the API's own verdict refuses this one.
        assert.equal(await claims(`Googlebot/2.1 ${'x'.repeat(1100)} bot`, '66.249.66.2'), 403);
    });

    test('a forged crawler\'s address stays known for as long as the SDK withholds its agents', async () => {
        // Another copy's record, over a moment after this copy has met the same four agents and gained nothing by them.
        const tagOf = (agent) => createHash('sha256').update(agent).digest('hex').slice(0, 16);
        const agents = [1, 2, 3, 4].map((i) => `GPTBot/1.${i}`);
        const tags = agents.map(tagOf);
        const until = Date.now() + 5_000;
        const record = JSON.stringify({ agents: tags, honest: [], forged: tags, until: until });
        const prelude = `Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => {},
        } } });`;
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' }, { prelude: prelude });
        const claims = (agent) => visit(mf, CLEAN, '/', { headers: { 'User-Agent': agent } });
        for (const agent of agents) {
            assert.equal((await claims(agent)).response.status, 403);
        }
        assert.ok(Date.now() < until, 'the four came while the record held');
        await new Promise((resolve) => setTimeout(resolve, until - Date.now() + 100));
        assert.equal((await claims('ClaudeBot/1.0')).response.status, 403);
        assert.equal((await claims(agents[0])).response.status, 403);
    });

    // A Worker whose clock a visit moves, since the SDK's hour starts again when an address's agents return after it.
    async function clocked(prelude = '') {
        const mf = await worker({ BLOCK: 'spoofed' }, { prelude: `const now = Date.now, get = Headers.prototype.get;
            let minutes = 0;
            Date.now = () => now() + minutes * 60_000;
            Object.defineProperty(globalThis, 'performance', { value: { now: () => Date.now() } });
            // The SDK's cache keeps the time for the millisecond this timer takes, which a request that ends first never runs.
            const later = globalThis.setTimeout;
            globalThis.setTimeout = (run, ms, ...rest) => ms === 1 ? run() : later(run, ms, ...rest);
            Headers.prototype.get = function (name) {
                minutes = Number(get.call(this, 'X-Minutes') ?? minutes);
                return get.call(this, name);
            };${prelude}` });
        return async (agent, minutes) => {
            const headers = { 'User-Agent': agent, 'X-Minutes': String(minutes) };
            return (await visit(mf, CLEAN, '/', { headers: headers })).response.status;
        };
    }

    test('a forged crawler\'s address stays known once the SDK counts its agents afresh', async () => {
        stub = freshStub();
        const claims = await clocked();
        for (const minutes of [0, 10, 20, 30]) {
            assert.equal(await claims(`GPTBot/1.${minutes}`, minutes), 403);
        }
        for (const minutes of [0, 10, 20, 30]) {
            assert.equal(await claims(`GPTBot/1.${minutes}`, 61), 403);
        }
        assert.equal(await claims('GPTBot/9', 100), 403);
    });

    test('a forged crawler that keeps coming is remembered though its address\'s record starts again', async () => {
        stub = freshStub();
        const claims = await clocked();
        assert.equal(await claims('GPTBot/1', 0), 403);
        assert.equal(await claims('GPTBot/1', 59), 403);
        for (const name of ['a', 'b', 'c', 'd']) {
            assert.equal(await claims(`${name}-monitor-bot`, 62), 200, name);
        }
        assert.equal(await claims('e-monitor-bot', 63), 403);
    });

    test('an agent another copy has found forged since is refused where this one had passed it', async () => {
        const turned = 'price-watch-bot/1.0';
        const tag = createHash('sha256').update(turned).digest('hex').slice(0, 16);
        const until = Date.now() + 24 * 3_600_000;
        const record = JSON.stringify({ agents: [tag], honest: [], forged: [tag], until: until });
        stub = freshStub();
        const claims = await clocked(`Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => minutes >= 70 && key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => {},
        } } });`);
        assert.equal(await claims(turned, 0), 200);
        assert.equal(await claims(turned, 59), 200);
        for (const name of ['a', 'b', 'c', 'd']) {
            assert.equal(await claims(`${name}-monitor-bot`, 62), 200, name);
        }
        assert.equal(await claims(turned, 70), 403);
    });

    test('and where the cache says so once and then stops answering', async () => {
        const turned = 'price-watch-bot/1.0';
        const tag = createHash('sha256').update(turned).digest('hex').slice(0, 16);
        const record = JSON.stringify({ agents: [tag], honest: [], forged: [tag], until: Date.now() + 24 * 3_600_000 });
        stub = freshStub();
        const claims = await clocked(`let late = 0;
            Object.defineProperty(globalThis, 'caches', { value: { default: {
                match: (key) => {
                    if (minutes < 70 || !key.url.includes('/__agents/')) { return Promise.resolve(undefined); }
                    return late++ === 0 ? Promise.resolve(new Response('${record}')) : new Promise(() => {});
                },
                put: async () => {},
            } } });`);
        assert.equal(await claims(turned, 0), 200);
        assert.equal(await claims(turned, 59), 200);
        for (const name of ['a', 'b', 'c', 'd']) {
            assert.equal(await claims(`${name}-monitor-bot`, 62), 200, name);
        }
        assert.equal(await claims(turned, 70), 403);
        assert.equal(await claims(turned, 71), 403, 'and goes on being known');
    });

    test('an agent another copy found honest is let in where the cache says so once and then stops answering', async () => {
        const honest = 'price-watch-bot/1.0';
        const [tag, forged] = [honest, 'GPTBot/1'].map((agent) => createHash('sha256').update(agent).digest('hex').slice(0, 16));
        const record = JSON.stringify({ agents: [tag, forged], honest: [tag], forged: [forged], until: Date.now() + 24 * 3_600_000 });
        stub = freshStub();
        const claims = await clocked(`let late = 0;
            Object.defineProperty(globalThis, 'caches', { value: { default: {
                match: (key) => {
                    if (minutes < 70 || !key.url.includes('/__agents/')) { return Promise.resolve(undefined); }
                    return late++ === 0 ? Promise.resolve(new Response('${record}')) : new Promise(() => {});
                },
                put: async () => {},
            } } });`);
        // A forger of this copy's own on the address, which refuses whatever the copy knows nothing of.
        assert.equal(await claims('GPTBot/2', 62), 403);
        for (const name of ['a', 'b', 'c', 'd']) {
            await claims(`${name}-monitor-bot`, 62);
        }
        assert.equal(await claims(honest, 70), 200);
        assert.equal(await claims(honest, 71), 200, 'and goes on being known');
    });

    test('an agent this copy knows as forged stays refused where another copy\'s record passes it', async () => {
        const agent = 'GPTBot/1';
        const tag = createHash('sha256').update(agent).digest('hex').slice(0, 16);
        const record = JSON.stringify({ agents: [tag], honest: [tag], forged: [], until: Date.now() + 24 * 3_600_000 });
        stub = freshStub();
        const claims = await clocked(`Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => minutes >= 70 && key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => {},
        } } });`);
        assert.equal(await claims(agent, 0), 403);
        assert.equal(await claims(agent, 59), 403);
        for (const name of ['a', 'b', 'c', 'd']) {
            assert.equal(await claims(`${name}-monitor-bot`, 62), 200, name);
        }
        assert.equal(await claims(agent, 70), 403);
    });

    test('an honest agent is let in once the record that had it beside a forged one is over', async () => {
        const honest = 'price-watch-bot/1.0';
        const [tag, forged] = [honest, 'GPTBot/1'].map((agent) => createHash('sha256').update(agent).digest('hex').slice(0, 16));
        const record = JSON.stringify({ agents: [tag, forged], honest: [tag], forged: [forged], until: Date.now() + 100 * 60_000 });
        stub = freshStub();
        const claims = await clocked(`Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => minutes >= 92 && key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => {},
        } } });`);
        // The SDK counts the four afresh at 61, so it withholds any other agent past this copy's own record, over at 90.
        for (const minutes of [0, 10, 20, 30]) {
            assert.equal(await claims(`${minutes}-monitor-bot`, minutes), 200);
        }
        for (const minutes of [0, 10, 20, 30]) {
            assert.equal(await claims(`${minutes}-monitor-bot`, 61), 200);
        }
        assert.equal(await claims('GPTBot/1', 93), 403);
        assert.equal(await claims(honest, 94), 200, 'while the record held');
        assert.equal(await claims(honest, 101), 200, 'once it was over');
        assert.equal(await claims('GPTBot/1', 102), 403, 'and the forged one goes on being refused');
    });

    test('what a record has of an address\'s other agents outlasts it too', async () => {
        const honest = 'price-watch-bot/1.0';
        const [tag, forged] = [honest, 'GPTBot/1'].map((agent) => createHash('sha256').update(agent).digest('hex').slice(0, 16));
        const record = JSON.stringify({ agents: [tag, forged], honest: [tag], forged: [forged], until: Date.now() + 100 * 60_000 });
        stub = freshStub();
        const claims = await clocked(`Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => minutes >= 92 && minutes < 100 && key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => {},
        } } });`);
        for (const minutes of [0, 10, 20, 30]) {
            assert.equal(await claims(`${minutes}-monitor-bot`, minutes), 200);
        }
        for (const minutes of [0, 10, 20, 30]) {
            assert.equal(await claims(`${minutes}-monitor-bot`, 61), 200);
        }
        assert.equal(await claims(honest, 93), 200);
        assert.equal(await claims('GPTBot/1', 102), 403, 'read beside the honest one alone');
    });

    test('an honest agent is let in where a new record of its address filled up without it', async () => {
        const honest = 'price-watch-bot/1.0';
        const tags = ['GPTBot/1', 'b', 'c', 'd'].map((agent) => createHash('sha256').update(agent).digest('hex').slice(0, 16));
        const record = JSON.stringify({ agents: tags, honest: tags.slice(1), forged: [tags[0]], until: Date.now() + 130 * 60_000 });
        stub = freshStub();
        const claims = await clocked(`Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => minutes >= 70 && key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => {},
        } } });`);
        assert.equal(await claims(honest, 0), 200);
        assert.equal(await claims(honest, 59), 200);
        assert.equal(await claims(honest, 70), 200, 'known as honest here');
        assert.equal(await claims('another-monitor-bot', 71), 403, 'and one that nobody judged is not');
    });

    test('another copy\'s record clears no agent that this copy found forged', async () => {
        const agent = 'GPTBot/1';
        const tag = createHash('sha256').update(agent).digest('hex').slice(0, 16);
        const record = JSON.stringify({ agents: [tag], honest: [tag], forged: [], until: Date.now() + 130 * 60_000 });
        stub = freshStub();
        const claims = await clocked(`Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => minutes >= 70 && key.url.includes('/__agents/') ? new Response('${record}') : undefined,
            put: async () => {},
        } } });`);
        assert.equal(await claims(agent, 0), 403);
        assert.equal(await claims(agent, 59), 403);
        for (const name of ['a', 'b', 'c', 'd']) {
            assert.equal(await claims(`${name}-monitor-bot`, 62), 200, name);
        }
        assert.equal(await claims(agent, 70), 403);
    });

    test('what a slow cache knows of an address is remembered once it answers', async () => {
        const tags = [1, 2, 3, 4].map((i) => createHash('sha256').update(`GPTBot/1.${i}`).digest('hex').slice(0, 16));
        const record = JSON.stringify({ agents: tags, honest: [], forged: tags, until: Date.now() + 3_600_000 });
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed', TIMEOUT_MS: '1000' }, {
            prelude: `Object.defineProperty(globalThis, 'caches', { value: { default: {
                match: (key) => key.url.includes('/__agents/')
                    ? new Promise((resolve) => setTimeout(() => resolve(new Response('${record}')), 800)) : Promise.resolve(undefined),
                put: async () => {},
            } } });`,
        });
        const claims = async (agent) => (await visit(mf, CLEAN, '/', { headers: { 'User-Agent': agent } })).response.status;
        assert.equal(await claims('first-monitor-bot'), 200, 'before the cache has answered');
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        assert.equal(await claims('second-monitor-bot'), 403, 'past the bound of an address known for forging');
    });

    test('what a read brings late is kept for an agent that is never looked up', async () => {
        const tag = createHash('sha256').update('GPTBot/1').digest('hex').slice(0, 16);
        const record = JSON.stringify({ agents: [tag], honest: [], forged: [tag], until: Date.now() + 3_600_000 });
        stub = freshStub();
        // Four agents are looked up with two reads each, the fifth's one read is slow, and every one after it hangs.
        const mf = await worker({ BLOCK: 'spoofed', TIMEOUT_MS: '1000' }, {
            prelude: `let reads = 0;
                Object.defineProperty(globalThis, 'caches', { value: { default: {
                    match: (key) => {
                        if (!key.url.includes('/__agents/') || ++reads <= 8) { return Promise.resolve(undefined); }
                        return reads === 9
                            ? new Promise((resolve) => setTimeout(() => resolve(new Response('${record}')), 600))
                            : new Promise(() => {});
                    },
                    put: async () => {},
                } } });`,
        });
        const claims = async (agent) => (await visit(mf, CLEAN, '/', { headers: { 'User-Agent': agent } })).response.status;
        for (const name of ['a', 'b', 'c', 'd', 'e']) {
            assert.equal(await claims(`${name}-monitor-bot`), 200, name);
        }
        await new Promise((resolve) => setTimeout(resolve, 1_200));
        assert.equal(await claims('f-monitor-bot'), 403, 'past the bound of an address known for forging');
    });

    test('a vouched-for crawler past its address\'s bound is still let through', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'hosting,spoofed' });
        for (let i = 0; i < 8; i++) {
            const crawler = await visit(mf, CRAWLER, '/', { headers: { 'User-Agent': `${GOOGLEBOT} ${i}` } });
            assert.equal(crawler.response.status, 200, `crawler agent ${i}`);
            assert.equal(forwarded(crawler.origin).exempt, 'verified-bot');
        }
        assert.equal(stub.lookups, 5);
    });

    test('spoofed never matches on a plan with no verdict', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed' });
        const free = await visit(mf, '45.33.32.156', '/', { headers: { 'User-Agent': GOOGLEBOT } });
        assert.equal(free.response.status, 200);
        assert.deepEqual(forwarded(free.origin).signals, []);
        assert.deepEqual(stub.agentsSent, [GOOGLEBOT]);
    });

    test('a signal the plan does not answer never matches', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'resproxy' });
        assert.equal((await visit(mf, '45.33.32.156')).response.status, 200);
    });
});

describe('what is never checked', () => {
    test('ALLOW_IPS takes addresses and ranges, v4 and v6', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_IPS: '10.0.0.1, 185.65.134.0/24, 2001:db8::/32' });
        const { response } = await visit(mf, VPN);
        assert.equal(response.status, 200);
        assert.equal(stub.lookups, 0);
    });

    test('a header that can change the path leaves only the address exemption', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/webhooks/', ALLOW_IPS: '185.65.134.2' });
        for (const name of ['X-Original-URL', 'X-Rewrite-Url', 'X_Original_Url', 'x.rewrite.url',
            'X-Script-Name', 'x_script.name', 'Script-Name', 'SCRIPT_NAME', 'PATH_INFO', 'Path-Info']) {
            const init = { headers: { [name]: '/status' } };
            assert.equal((await visit(mf, VPN, '/webhooks/live', init)).response.status, 403, name);
            assert.equal((await visit(mf, '185.65.134.2', '/webhooks/live', init)).response.status, 200, name);
        }
        const passed = await visit(mf, CLEAN, '/webhooks/live', { headers: { SCRIPT_NAME: '/status' } });
        assert.equal(passed.origin?.headers.script_name, '/status', 'and your site still gets the header');
    });

    test('ALLOW_PATHS and preflights cost no lookup', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/webhooks/, /assets/' });
        assert.equal((await visit(mf, VPN, '/webhooks/stripe', { method: 'POST', body: '{}' })).response.status, 200);
        assert.equal((await visit(mf, VPN, '/assets/site.css')).response.status, 200);
        const preflight = { Origin: 'https://app.example', 'Access-Control-Request-Method': 'POST' };
        const asking = await worker({ ACTION: 'challenge', TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'turnstile-secret' });
        const passed = await visit(asking, VPN, '/', { method: 'OPTIONS', headers: preflight });
        assert.deepEqual([passed.response.status, passed.body, passed.origin.path], [200, '', '/'], 'a page stays behind');
        assert.equal(stub.lookups, 0);
        assert.equal((await visit(asking, VPN, '/', { method: 'OPTIONS' })).response.status, 403, 'no preflight: a visit');
        assert.equal((await visit(mf, VPN, '/', { method: 'OPTIONS', headers: preflight })).response.status, 403,
            'no challenge to pass: a visitor can write one too');
    });

    test('a request your site fails on is sent to it once', async () => {
        stub = freshStub();
        const prelude = `const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const answer = await real(request);
    if (new URL(request.url).pathname === '/drops') {
        throw new Error('the site hung up');
    }
    return answer;
};`;
        const mf = await worker({}, { prelude: prelude });
        const outcome = await visit(mf, '45.33.32.156', '/drops').then((v) => v.response.status, () => 'failed');
        assert.notEqual(outcome, 200);
        assert.equal(stub.origin.length, 1);
    });

    test('no copy of the header a visitor sends reaches the site, spelled as a server might read it', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/open/' });
        const forged = { 'X-VPNDetection': '{}', X_VPNDetection: '{}', 'x.vpndetection': '{}', 'x~vpndetection': '{}' };
        const { origin } = await visit(mf, VPN, '/open/', { headers: forged });
        assert.deepEqual(Object.keys(origin.headers).filter((name) => name.includes('vpndetection')), []);
    });

    test('an IPv6 visitor is judged by their own address where Pseudo IPv4 overwrites it', async () => {
        stub = freshStub();
        const mf = await worker();
        const own = { 'CF-Connecting-IPv6': VPN_V6 };
        assert.equal((await visit(mf, '240.16.0.1', '/', { headers: own })).response.status, 403);
        assert.equal((await visit(mf, CLEAN, '/', { headers: own })).response.status, 200, 'a forged one beside a real address');
    });

    test('a key with a stray character is named on the setup page', async () => {
        stub = freshStub();
        const mf = await worker({ VPNDETECTION_API_KEY: 'id_test\u200b' });
        const response = await mf.dispatchFetch(`${SETUP}/`, { headers: { 'CF-Connecting-IP': CLEAN, ...BROWSER } });
        assert.match(await response.text(), /VPNDETECTION_API_KEY.*copy it again/);
    });

    test('a path that ends like a static file is checked, since a site can answer it with a page', async () => {
        stub = freshStub();
        const mf = await worker();
        for (const path of ['/site.css', '/index.php/x.css', '/login;x.css', '/account/x.js']) {
            const { response, origin } = await visit(mf, VPN, path);
            assert.equal(response.status, 403, path);
            assert.equal(origin, undefined, path);
        }
    });

    test('a path that a server could read as another one is no match for ALLOW_PATHS', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/webhooks/' });
        for (const path of [
            '/webhooks/..%2Fadmin', '/webhooks/..%2fadmin', '/webhooks/..;/admin', '/webhooks/..%5Cadmin',
            '/webhooks/%2e%2e%2Fadmin', '/webhooks/..%3B/admin', '/webhooks/../admin', '/webhooks/..%252Fadmin',
            '/webhooks/%2e%09%2e/admin', '/webhooks/..%00/admin', '/webhooks/..%00x', '/webhooks/.%09.%00x', '/webhooks/..%3f',
            '/webhooks/%252e%252e%00x', '/webhooks/%2%00e%2%00e%00x', '/webhooks/..%20x', '/webhooks/..%7f/admin',
            '/webhooks/%u002e%u002e/admin', '/webhooks/%c0%ae%c0%ae/admin', '/webhooks/%e0%80%ae%e0%80%ae/admin',
            '/webhooks/%f0%80%80%ae%f0%80%80%ae/admin', '/webhooks/..%c0%afadmin', '/webhooks/..%c1%9cadmin',
            '/webhooks/..%u2215admin', '/webhooks/%25c0%25ae%25c0%25ae/admin', '/webhooks/%%75002e%%75002e/admin',
            '/webhooks/%c%000%ae%c0%09%ae/admin', '/webhooks/%u%00002e./admin',
            '/webhooks/%f8%80%80%80%ae%f8%80%80%80%ae/admin', '/webhooks/%fc%80%80%80%80%ae./admin',
            '/webhooks/%25e0%80%ae%25e0%80%ae/admin', '/webhooks/%e0%2580%25ae./admin', '/webhooks/%f0%2580%2580%25ae./admin',
            '/webhooks/%ef%bc%8e%ef%bc%8e/admin', '/webhooks/..%ef%bc%8fadmin', '/webhooks/%e0%40%ae%e0%40%ae/admin',
            '/webhooks/%e2%80%a5/admin', '/webhooks/..%e2%88%95admin', '/webhooks/%ef%b9%92%ef%b9%92/admin', '/webhooks/..%ef%bc%852fadmin',
            '/webhooks/%ef%b8%b0/admin', '/webhooks/%25%ef%bc%92e%25%ef%bc%92e/admin', '/webhooks/..%c2%a5admin',
            '/webhooks/..%ef%bc%9b/admin', '/webhooks/..%cd%be/admin', '/webhooks/%e0%00%ae%e0%00%ae/admin',
            '/webhooks/..%uff0fadmin', '/webhooks/..%e0%2580%25afadmin', '/webhooks/..%25e0%80%afadmin',
            '/webhooks/..%f8%80%80%80%afadmin', '/webhooks/..%fc%80%80%80%80%afadmin', '/webhooks/%c%000%ae%c0%ae/admin',
            '/webhooks/..%c1%1cadmin', '/webhooks/x%c1%1c..%c1%1c..%c1%1cadmin', '/webhooks/%f0%00%00%ae%f0%00%00%ae/admin',
            '/webhooks/%e0%00%80%ae%e0%00%80%ae/admin', '/webhooks/.%ff./admin', '/webhooks/..%ff/admin', '/webhooks/.%c2./admin',
            '/webhooks/..%ef%00%bc%8fadmin', '/webhooks/..%u00a5admin', '/webhooks/..%c0%qfadmin', '/webhooks/%c0%qe%c0%qe/admin',
            '/webhooks/..%ef%b8%94/admin', '/webhooks/%25%c2%b2e%25%c2%b2e/admin', '/webhooks/%ef%bc%85u002e%ef%bc%85u002e/admin',
            '/webhooks/..%ef%bf%a5admin', '/webhooks/%252525252e%252525252e/admin',
            '/webhooks/..%u00c0%u00afadmin', '/webhooks/..%u012fadmin', '/webhooks/..%e0%80%qfadmin', '/webhooks/%1u%1u/admin',
            '/webhooks/.%ed%a0%80./admin', '/webhooks/.%f4%90%80%80./admin', '/webhooks/.%c2%00%af./admin', '/webhooks/.%e2%80%8b./admin', '/webhooks/.%c2%ad./admin',
            // A run of invisible characters, a control byte decoded before the byte in front of it, a first byte with
            // another's behind it, and look-alikes of the letters an old decoder counts on to.
            `/webhooks/..%fc${'%c2%ad'.repeat(200)}/admin`, '/webhooks/x%25c1%1c..%25c1%1c..%25c1%1cadmin',
            '/webhooks/%c0%c0%ae%c0%c0%ae/admin', '/webhooks/.%ef%b8%8f./admin', '/webhooks/..%25%e2%91%b3/admin',
            '/webhooks/%c0%25%ef%bd%91e%c0%25%ef%bd%91e/admin', '/webhooks/%e2%85%9f../admin',
            '/webhooks/.%udb40%udc01./admin', '/webhooks/%c0%ff%ae%c0%ff%ae/admin', `/webhooks/%20${'a'.repeat(20_000)}`,
            // Half of a character past U+FFFF, both kinds of byte that a server may drop, and one it reads the path no further than.
            '/webhooks/.%ud841./admin', '/webhooks/%c0%c0%ff%ae%c0%c0%ff%ae/admin', '/webhooks/%c0%f8%ae%c0%f8%ae/admin',
            '/webhooks/%u00c0%u00c0%u00ae%u00c0%u00c0%u00ae/admin', '/webhooks/..%E9admin',
            '/webhooks/%u00c0%ud841%u00ae%u00c0%ud841%u00ae/admin', '/webhooks/%u00c0%u00ae%u00c0%u00ae%ud841x',
            '/webhooks/.%80.%E9admin', '/webhooks/%80..%E9admin', '/webhooks/..%80admin',
            '/webhooks/%E9.%E9.%FFadmin', '/webhooks/%FF.%FF.%E9admin',
            '/webhooks/%F8.%F8.%FFadmin',
            '/webhooks/%e0%40%ae%e0%40%ae%c0admin', '/webhooks/%F8.%F8.%F5admin',
            '/webhooks/%F5.%F5.%FFadmin',
            '/webhooks/%c0%ae%c0%ae%c0%c0admin',
            '/webhooks/%c0%ae%c0%ae%e0%41%a1admin',
            '/webhooks/%u00ef%ud841%udc41%u00bc%u008e%u00ef%ud841%udc41%u00bc%u008e/admin',
            '/webhooks/%uff0e%ud83d%ude00%uff0e/admin',
            '/webhooks/%uff0e%uff0e%ud83d%ude00admin',
            '/webhooks/.%C2.%E9admin', '/webhooks/%E9..%E9admin', '/webhooks/.%E2%80.%E9admin', '/webhooks/%80.%80.%E9admin',
            '/webhooks/.%ud841%udc41./admin', '/webhooks/..%ud83d%ude00admin',
            '/webhooks/%u00c0%ud841%udc41%u00ae%u00c0%ud841%udc41%u00ae/admin',
        ]) {
            const { response, origin } = await visit(mf, VPN, path);
            assert.equal(response.status, 403, path);
            assert.equal(origin, undefined, path);
        }
        assert.equal((await visit(mf, VPN, '/webhooks/v1.2/a..b')).response.status, 200, 'dots inside a name are fine');
        for (const path of [
            '/webhooks/group%2Fproject/trigger', '/webhooks/50%25-off.png', '/webhooks/100%', '/webhooks/a%3Bb',
            '/webhooks/caf%C3%A9', '/webhooks/%e0%a4%b9', '/webhooks/%f0%9f%98%80', '/webhooks/%D0%81%D0%84',
            '/webhooks/10%25de.png', '/webhooks/100%25%20des.pdf', '/webhooks/%e2%80%a6',
            '/webhooks/50%ef%bc%85.pdf', '/webhooks/2026%ef%bc%8f12.pdf', '/webhooks/1%e2%81%842.png',
            '/webhooks/%ef%bc%91%ef%bc%8e%e3%81%af.pdf', '/webhooks/f%FCr', '/webhooks/voil%E0', '/webhooks/sch%f6n',
            '/webhooks/100%25%20feedback.pdf', '/webhooks/5%c2%a5.html',
            '/webhooks/%c2%bd.pdf', '/webhooks/%E0%20la%20carte.pdf', '/webhooks/%C0%20propos.pdf',
            '/webhooks/.well-known/x', '/webhooks/r%25C3%25A9sum%25C3%25A9.pdf', '/webhooks/caf%25E9.pdf',
            '/webhooks/l%25u2019%25E9t%25E9.pdf', '/webhooks/x%25E9y%25z%u00e9w.pdf', '/webhooks/x%25y%u00e9z%C0w.pdf',
            '/webhooks/d%25E9j%25E0%2520vu%2520%25u20AC%2520no%25EBl.pdf',
            `/webhooks/${'a'.repeat(5000)}`,
            '/webhooks/.%E9t%E9/x.pdf', '/webhooks/%C9.%20Dupont.pdf', '/webhooks/50%25if.%20b.pdf',
            '/webhooks/%C0.%C1.%C8.pdf', '/webhooks/%C9.%C9.%C9tude.pdf', '/webhooks/%FF.%FF.%FFx.pdf',
            '/webhooks/%ud83d%ude00.%ud83d%ude00.%ud83d%ude00x.pdf',
            '/webhooks/%ud83d%ude00.%ud83d%ude00', '/webhooks/%ud83d%ude00./x.pdf', '/webhooks/a/.%ud83d%ude00/x',
            '/webhooks/%8A.%8A.%8Akoda.pdf', '/webhooks/%B2.%B2.%B2%E2%E0%ED.pdf',
            '/webhooks/5%C2%A5.%20Sale.pdf', '/webhooks/.%20notes.txt', '/webhooks/%u042E%u0410%u0420.pdf',
            `/webhooks/${'aB3-'.repeat(1500)}%3D%3D`,
            `/webhooks/${'d%25E9j%25E0%2520vu%2520%25u20AC%2520'.repeat(12)}.pdf`,
        ]) {
            assert.equal((await visit(mf, VPN, path)).response.status, 200, `${path} leads nowhere else`);
        }
    });

    test('a step out right behind an ALLOW_PATHS entry that ends in a name is no match', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/assets' });
        for (const path of [
            '/assets../admin', '/assets..%2Fadmin', '/assets%2e%2e/admin', '/assets..', '/assets-v2../admin',
            '/assets/img../admin', '/assets/img%2e%2e/admin', '/assets/img..;/admin',
            '/assets/img..%E9/admin', '/assets-v2..%80/admin', '/assets/img..%00x', '/assets/img.%20.%00x', '/assets/img%2e%2e%2500x',
            '/assets/img%c0%ae%c0%ae%00x', '/assets/img%ef%bc%8e%ef%bc%8e%00x', '/assets/img%e2%80%a5%00x', '/assets/img%c0%ae%c0%ae%c0%40x',
        ]) {
            assert.equal((await visit(mf, VPN, path)).response.status, 403, path);
        }
        for (const path of [
            '/assets', '/assets/app.js', '/assets-v2/app.js', '/assets.json', '/assets/caf%C3%A9.png', '/assets/wait.../a',
            '/assets/hm..%20a.txt', '/assets/a..b/c', '/assets/a%00b', '/assets/hm..%20a%u4e00.txt',
        ]) {
            assert.equal((await visit(mf, VPN, path)).response.status, 200, path);
        }
    });

    test('an ALLOW_PATHS entry that ends in a dot begins no step out', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/files/., /files/%u002e, /files/v1.' });
        for (const path of [
            '/files/%u002e%ud83d%ude00/secret', '/files/.%ud83d%ude00/secret', '/files/..%00x', '/files/..%20x',
            '/files/..%2Fadmin', '/files/.%00x', '/files/.%2500x', '/files/.%20%00x', '/files/.%80%00x', '/files/.%C0%80x',
            '/files/.%20%2500x', '/files/.%2520%00x', '/files/.%F0%80%80%80x', '/files/.%C0%2580x',
        ]) {
            assert.equal((await visit(mf, VPN, path)).response.status, 403, path);
        }
        for (const path of [
            '/files/.a/%C9./x.pdf', '/files/v1.2/%C9./x.pdf', '/files/.htaccess', '/files/.%20notes.txt', '/files/.%20off%25.txt',
            '/files/...x',
        ]) {
            assert.equal((await visit(mf, VPN, path)).response.status, 200, path);
        }
    });

    test('an ALLOW_PATHS entry with an escape of its own still matches', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/projects/group%2Fproject/' });
        assert.equal((await visit(mf, VPN, '/projects/group%2Fproject/trigger')).response.status, 200);
        assert.equal((await visit(mf, VPN, '/projects/group%2Fproject/..%2Fadmin')).response.status, 403);
    });

    test('ALLOW_PATHS judges the path as it was sent, which is how the site gets it', async () => {
        stub = freshStub();
        const mf = await worker({ ALLOW_PATHS: '/webhooks/' }, { unsafeDirectSockets: [{ host: '127.0.0.1', port: 0 }] });
        const { hostname, port } = await mf.unsafeGetDirectURL();
        // A client library would resolve the path before sending it.
        const sent = (path) => new Promise((resolve, reject) => {
            const lines = [`GET ${path} HTTP/1.1`, 'Host: example.com', `CF-Connecting-IP: ${VPN}`, 'Connection: close'];
            const socket = connect(Number(port), hostname, () => socket.write(`${lines.join('\r\n')}\r\n\r\n`));
            let answer = '';
            socket.on('data', (data) => {
                answer += data;
            });
            socket.on('close', () => resolve(Number(answer.split(' ')[1])));
            socket.on('error', reject);
        });
        for (const path of ['/webhooks//../admin', '/webhooks//%2e%2e/admin', '/webhooks/../admin']) {
            assert.equal(await sent(path), 403, path);
        }
        assert.equal(stub.lookups, 1);
        assert.equal(await sent('/webhooks/stripe?next=/../x'), 200);
    });
});

describe('failures', () => {
    test('an API error lets the visitor through, saying why', async () => {
        stub = freshStub();
        stub.apiStatus = 500;
        const mf = await worker();
        const { response, origin } = await visit(mf, VPN);
        assert.equal(response.status, 200);
        assert.equal(forwarded(origin).error, 'server_error');
    });

    test('a slow API lets the visitor through at TIMEOUT_MS', async () => {
        stub = freshStub();
        stub.apiDelayMs = 1500;
        const mf = await worker({ TIMEOUT_MS: '300' });
        const started = Date.now();
        const { response, origin } = await visit(mf, VPN);
        assert.equal(response.status, 200);
        assert.equal(forwarded(origin).error, 'network');
        assert.ok(Date.now() - started < 1400, `took ${Date.now() - started}ms`);
    });

    test('FAIL_CLOSED refuses while the API fails', async () => {
        stub = freshStub();
        stub.apiStatus = 500;
        for (const message of ['', 'No VPNs, please.']) {
            const mf = await worker({ FAIL_CLOSED: 'true', BLOCK_MESSAGE: message });
            const { response, body } = await visit(mf, CLEAN);
            assert.equal(response.status, 403);
            assert.match(body, /couldn&#39;t check your connection/, 'your own sentence is for whoever matched');
        }
    });

    test('a key the API refuses fails open', async () => {
        stub = freshStub();
        const mf = await worker({ VPNDETECTION_API_KEY: 'wrong' });
        const { response, origin } = await visit(mf, VPN);
        assert.equal(response.status, 200);
        assert.equal(forwarded(origin).error, 'unauthorized');
    });

    test('settings that are wrong check no one, and strip the header', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,everything', ACTION: 'challenge' });
        const forged = JSON.stringify({ matched: false });
        const { response, origin } = await visit(mf, VPN, '/', { headers: { 'X-VPNDetection': forged } });
        assert.equal(response.status, 200);
        assert.equal(origin.headers['x-vpndetection'], undefined);
        assert.equal(stub.lookups, 0);
    });
});

describe('caching', () => {
    test('concurrent visits from one address share one lookup', async () => {
        stub = freshStub();
        stub.apiDelayMs = 200;
        const mf = await worker();
        const visits = await Promise.all(Array.from({ length: 8 }, () => mf.dispatchFetch(`${SITE}/`, {
            headers: { 'CF-Connecting-IP': VPN, ...BROWSER },
        })));
        assert.deepEqual(visits.map((r) => r.status), Array(8).fill(403));
        await Promise.all(visits.map((r) => r.text()));
        assert.equal(stub.lookups, 1);
    });

    test('a fresh copy of the Worker answers from the data center cache', async () => {
        stub = freshStub();
        const dir = await mkdtemp(join(tmpdir(), 'cf-cache-'));
        try {
            const first = await worker({}, { resourcePersistencePath: dir });
            await visit(first, VPN);
            const second = await worker({}, { resourcePersistencePath: dir });
            assert.equal((await visit(second, VPN)).response.status, 403);
            assert.equal(stub.lookups, 1);
            const otherKey = await worker({ VPNDETECTION_API_KEY: 'second-key' }, { resourcePersistencePath: dir });
            await visit(otherKey, VPN);
            assert.equal(stub.lookups, 2, 'another key shares no answer');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('an IPv6 visitor\'s answer is kept in the data center cache too', async () => {
        stub = freshStub();
        const dir = await mkdtemp(join(tmpdir(), 'cf-cache-'));
        try {
            const first = await worker({}, { resourcePersistencePath: dir });
            assert.equal((await visit(first, VPN_V6)).response.status, 403);
            const second = await worker({}, { resourcePersistencePath: dir });
            assert.equal((await visit(second, VPN_V6)).response.status, 403);
            assert.equal(stub.lookups, 1);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    test('a 200 that is no lookup\'s answer is never kept', async () => {
        for (const bad of ['<html>maintenance</html>', 'null', '{"message":"maintenance"}']) {
            stub = freshStub();
            stub.apiBody = bad;
            const dir = await mkdtemp(join(tmpdir(), 'cf-cache-'));
            try {
                const first = await worker({}, { resourcePersistencePath: dir });
                assert.notEqual(forwarded((await visit(first, VPN)).origin).error, undefined, bad);
                stub.apiBody = undefined;
                const second = await worker({}, { resourcePersistencePath: dir });
                assert.equal((await visit(second, VPN)).response.status, 403, bad);
            } finally {
                await rm(dir, { recursive: true, force: true });
            }
        }
    });

    test('a cache that throws fails no lookup, a crawler\'s included', async () => {
        const broken = `Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async () => { throw new Error('cache down'); }, put: async () => { throw new Error('cache down'); },
        } } });`;
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,spoofed' }, { prelude: broken });
        assert.equal((await visit(mf, VPN)).response.status, 403);
        const forged = await visit(mf, CLEAN, '/', { headers: { 'User-Agent': GOOGLEBOT } });
        assert.equal(forged.response.status, 403);
        const clean = await visit(mf, '81.2.69.143');
        assert.equal(clean.response.status, 200);
        assert.equal(forwarded(clean.origin).error, undefined);
    });

    test('a crawler record is never written over one the cache failed to read', async () => {
        // The second visit's second read of the record fails, so it writes none. The Worker remembers that visit's agent
        // itself, and the third visit's record has all three.
        const failing = `const kept = new Map(); let reads = 0;
        Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async (key) => {
                if (key.url.includes('/__agents/') && ++reads === 4) { throw new Error('cache down'); }
                return kept.has(key.url) ? new Response(kept.get(key.url)) : undefined;
            },
            put: async (key, response) => {
                kept.set(key.url, await response.text());
                if (key.url.includes('/__agents/')) { console.log('record ' + kept.get(key.url)); }
            },
        } } });`;
        stub = freshStub();
        const records = [];
        const mf = await worker({ BLOCK: 'vpn,spoofed' }, {
            prelude: failing,
            handleStructuredLogs: ({ message }) => {
                if (message.startsWith('record ')) {
                    records.push(JSON.parse(message.slice('record '.length)));
                }
            },
        });
        for (let i = 0; i < 3; i++) {
            await visit(mf, CLEAN, '/', { headers: { 'User-Agent': `${GOOGLEBOT} ${i}` } });
        }
        assert.deepEqual(records.map((record) => record.agents.length), [1, 3]);
    });

    test('a visit that adds nothing to an address\'s crawler record never renews it', async () => {
        // A cache that loses every record, so each visit writes what the Worker remembers.
        const losing = `Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async () => undefined,
            put: async (key, response) => {
                if (key.url.includes('/__agents/')) { console.log('record ' + await response.text()); }
            },
        } } });`;
        stub = freshStub();
        const records = [];
        const mf = await worker({ BLOCK: 'spoofed' }, {
            prelude: losing,
            handleStructuredLogs: ({ message }) => {
                if (message.startsWith('record ')) {
                    records.push(JSON.parse(message.slice('record '.length)));
                }
            },
        });
        for (const agent of [GOOGLEBOT, GOOGLEBOT, GOOGLEBOT, `${GOOGLEBOT} 2`]) {
            await visit(mf, CLEAN, '/', { headers: { 'User-Agent': agent } });
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const [first, second, third, grown] = records.map((record) => record.until);
        assert.deepEqual([second, third], [first, first]);
        assert.ok(grown > first, 'a new agent does');
    });

    test('a cache that never answers holds no visitor past the time limit', async () => {
        const stalled = `Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: async () => undefined,
            put: (key) => key.url.includes('/__agents/') ? new Promise(() => {}) : Promise.resolve(),
        } } });`;
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed', TIMEOUT_MS: '3000' }, { prelude: stalled });
        const forged = await Promise.race([
            visit(mf, CLEAN, '/', { headers: { 'User-Agent': GOOGLEBOT } }),
            new Promise((resolve) => setTimeout(() => resolve(undefined), 15_000)),
        ]);
        assert.equal(forged?.response.status, 403);
    });

    test('a crawler record that is never read holds no visitor past the time limit', async () => {
        for (const answer of ['new Promise(() => {})', 'Promise.resolve(new Response(new ReadableStream()))']) {
            const stalled = `Object.defineProperty(globalThis, 'caches', { value: { default: {
                match: (key) => key.url.includes('/__agents/') ? ${answer} : Promise.resolve(undefined),
                put: async () => {},
            } } });`;
            stub = freshStub();
            const mf = await worker({ BLOCK: 'spoofed', TIMEOUT_MS: '2000' }, { prelude: stalled });
            const forged = await Promise.race([
                visit(mf, CLEAN, '/', { headers: { 'User-Agent': GOOGLEBOT } }).catch(() => undefined),
                new Promise((resolve) => setTimeout(() => resolve(undefined), 8_000)),
            ]);
            assert.equal(forged?.response.status, 403, answer);
        }
    });

    test('a crawler\'s verdict is saved for the other copies by a slow cache, with no visitor waiting for it', async () => {
        const slow = `Object.defineProperty(globalThis, 'caches', { value: { default: {
            match: (key) => key.url.includes('/__agents/')
                ? new Promise((resolve) => setTimeout(() => resolve(undefined), 3000)) : Promise.resolve(undefined),
            put: async (key, record) => {
                if (key.url.includes('/__agents/')) {
                    await fetch('${SITE}/saved', { method: 'POST', body: await record.text() });
                }
            },
        } } });`;
        stub = freshStub();
        const mf = await worker({ BLOCK: 'spoofed', TIMEOUT_MS: '4000' }, { prelude: slow });
        await visit(mf, VPN);
        const from = Date.now();
        const { response } = await visit(mf, CLEAN, '/', { headers: { 'User-Agent': GOOGLEBOT } });
        // A quarter of the limit for each of the two reads, and well short of the cache's three seconds after them.
        assert.ok(Date.now() - from < 3_500, `${Date.now() - from} ms`);
        assert.equal(response.status, 403);
        const saved = () => stub.origin.find((one) => one.path === '/saved');
        for (const until = Date.now() + 10_000; saved() === undefined && Date.now() < until;) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert.equal(JSON.parse(saved().body).forged.length, 1);
    });

    test('each API request names the Worker and its version', async () => {
        stub = freshStub();
        const mf = await worker();
        await visit(mf, CLEAN);
        const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
        const version = pkg.version.replaceAll('.', '\\.');
        assert.match(stub.userAgents[0], new RegExp(`^vpndetection-cloudflare/${version}( |$)`));
    });
});

describe('challenge', () => {
    const CHALLENGE = {
        ACTION: 'challenge', TURNSTILE_SITE_KEY: 'site-key', TURNSTILE_SECRET_KEY: 'turnstile-secret',
    };

    async function solve(mf, ip, token, back = '/account?tab=1') {
        return mf.dispatchFetch(`${SITE}/__vpndetection/verify`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': ip, 'content-type': 'application/x-www-form-urlencoded', ...BROWSER },
            body: new URLSearchParams({ 'cf-turnstile-response': token, 'return': back }).toString(),
            redirect: 'manual',
        });
    }

    test('a match gets the Turnstile check, which posts back to the Worker', async () => {
        stub = freshStub();
        const mf = await worker(CHALLENGE);
        const { response, body, origin } = await visit(mf, VPN, '/account?tab=1');
        assert.equal(response.status, 403);
        assert.match(body, /data-sitekey="site-key"/);
        assert.match(body, /action="\/__vpndetection\/verify"/);
        assert.match(body, /name="return" value="\/account\?tab=1"/);
        assert.equal(origin, undefined);
    });

    test('a passed check returns the visitor with a pass bound to their address', async () => {
        stub = freshStub();
        const mf = await worker(CHALLENGE);
        const passed = await solve(mf, VPN, 'good');
        assert.equal(passed.status, 303);
        assert.equal(passed.headers.get('location'), '/account?tab=1');
        const cookie = passed.headers.get('set-cookie').split(';')[0];
        assert.match(passed.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Secure/);
        const back = await visit(mf, VPN, '/account', { headers: { cookie: cookie } });
        assert.equal(back.response.status, 200);
        assert.equal(forwarded(back.origin).challenge, 'passed');
        const elsewhere = await visit(mf, '185.65.134.2', '/account', { headers: { cookie: cookie } });
        assert.equal(elsewhere.response.status, 403, 'a pass is for the address it was earned on');
    });

    test('a failed check shows the check again, and a return path off the site goes home', async () => {
        stub = freshStub();
        const mf = await worker(CHALLENGE);
        const failed = await solve(mf, VPN, 'bad');
        assert.equal(failed.status, 403);
        assert.match(await failed.text(), /didn't pass/);
        // A browser drops the tab and reads the backslash as a slash, and the dot goes when the path is resolved.
        for (const back of ['//evil.example/', '/\\evil.example/', '/\t/evil.example/', '/.//evil.example/']) {
            const offsite = await solve(mf, VPN, 'good', back);
            assert.equal(offsite.headers.get('location'), '/', JSON.stringify(back));
        }
    });

    test('a forged pass is refused', async () => {
        stub = freshStub();
        const mf = await worker(CHALLENGE);
        const forged = `__vpndetection_pass=${Math.floor(Date.now() / 1000) + 3600}.${'0'.repeat(64)}`;
        const { response } = await visit(mf, VPN, '/', { headers: { cookie: forged } });
        assert.equal(response.status, 403);
    });
});

describe('setup page', () => {
    test('on workers.dev the Worker says whether its key works and what it makes of the reader', async () => {
        stub = freshStub();
        const mf = await worker();
        const response = await mf.dispatchFetch(`${SETUP}/`, { headers: { 'CF-Connecting-IP': VPN, ...BROWSER } });
        const body = await response.text();
        assert.equal(response.status, 200);
        assert.match(body, /Accepted, on the Starter plan\./);
        assert.match(body, /matched vpn, so on your site\s+the Worker would refuse you/);
    });

    test('a base URL with a login in it is named without the login', async () => {
        stub = freshStub();
        for (const url of ['https://user:secret@example.com', 'user:secret@example.com']) {
            const mf = await worker({ VPNDETECTION_BASE_URL: url });
            const body = await (await mf.dispatchFetch(`${SETUP}/`, { headers: BROWSER })).text();
            assert.match(body, /VPNDETECTION_BASE_URL holds a user name or a password/, url);
            assert.doesNotMatch(body, /secret/, url);
        }
    });

    test('a base URL with an @ in its path is named, since the client refuses it and every visitor would pass', async () => {
        stub = freshStub();
        const mf = await worker({ VPNDETECTION_BASE_URL: 'https://example.com/@us/api' });
        const body = await (await mf.dispatchFetch(`${SETUP}/`, { headers: BROWSER })).text();
        assert.match(body, /VPNDETECTION_BASE_URL has an @ in its path/);
    });

    test('it says why the reader\'s lookup failed when the organization\'s full lookups are used', async () => {
        stub = freshStub();
        const mf = await worker();
        const response = await mf.dispatchFetch(`${SETUP}/`, { headers: { 'CF-Connecting-IP': CAPPED, ...BROWSER } });
        const body = await response.text();
        assert.match(body, /couldn't be looked up: your organization&#39;s quota is used, and lookups are refused/);
        assert.match(body, /the Worker would let you through/);
    });

    test('it names every setting that is wrong', async () => {
        stub = freshStub();
        const mf = await worker({ BLOCK: 'vpn,everything', PROXY_MIN_HITS: 'lots' });
        const body = await (await mf.dispatchFetch(`${SETUP}/`, { headers: BROWSER })).text();
        assert.match(body, /BLOCK names &#34;everything&#34;/);
        assert.match(body, /PROXY_MIN_HITS is &#34;lots&#34;/);
    });
});
