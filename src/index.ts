import { waitUntil } from 'cloudflare:workers';
import { VPNDetection, VPNDetectionError } from 'vpndetection';
import { createCore, type Core, type Lookup } from 'vpndetection/middleware';

import pkg from '../package.json' with { type: 'json' };

import { edgeCachedFetch } from './cache.js';
import { hasPass, verify, VERIFY_PATH } from './challenge.js';
import { crawlerClaims, type Claims } from './claims.js';
import { isAllowed, parseEnv, type Env, type Settings } from './config.js';
import { challengePage, refusal, setupPage } from './pages.js';
import { judge, type Claim, type Verdict } from './rules.js';

/** The request header each answer reaches your site on. */
const RECORD_HEADER = 'X-VPNDetection';

const USER_AGENT = `vpndetection-cloudflare/${pkg.version}`;

const DEFAULT_BASE_URL = 'https://api.vpndetection.io';

// The agent each request's lookup carries, read by the core.
const sentAgents = new WeakMap<Request, string>();

/** What reaches your site in {@link RECORD_HEADER}, as JSON. */
export interface ForwardedRecord {
    ip?: string;
    /** Whether the visitor matched what the Worker acts on. On `log` that is all it did. */
    matched: boolean;
    signals: string[];
    /** `passed` once the visitor passed the Turnstile check. */
    challenge?: 'passed';
    /** Why a visitor who would have matched was let through. */
    exempt?: string;
    /** Why the lookup failed, when it did: the visitor was let through unless `FAIL_CLOSED` is true. */
    error?: string;
    /** The API's answer, as served. */
    result?: unknown;
}

export default {
    // A failure of the Worker's own never takes the site down: the visitor goes on to it. The site is asked out of the
    // catch's reach, or a request it failed on would be sent to it twice.
    fetch: async (request, env) => {
        let answer: Response | Onward;
        try {
            answer = await handle(request, env);
        } catch (err) {
            console.error('[vpndetection] letting a request through after an error:', err);
            answer = forward(request, undefined);
        }
        if (answer instanceof Response) {
            return answer;
        }
        const response = await fetch(answer.request);
        if (answer.bodyless !== true) {
            return response;
        }
        const bare = new Response(null, response);
        bare.headers.delete('Content-Length');
        return bare;
    },
} satisfies ExportedHandler<Env>;

/** A request to send on to your site, whose answer reaches the visitor without its body when `bodyless`. */
interface Onward {
    request: Request;
    bodyless?: true;
}

/** What the visitor gets: an answer of the Worker's, or your site's. */
async function handle(request: Request, env: Env): Promise<Response | Onward> {
    const runtime = runtimeFor(env);
    const url = new URL(request.url);
    if (isSetupHost(url.hostname)) {
        return setup(request, runtime);
    }
    if (!runtime.ok) {
        runtime.warn(`checking no one, until these settings are fixed: ${runtime.problems.join('; ')}`);
        return forward(request, undefined);
    }
    const { settings, warn } = runtime;
    const ip = clientIp(request);
    const turnstile = settings.action === 'challenge' ? settings.turnstile : undefined;
    const verifying = url.pathname === VERIFY_PATH && request.method === 'POST';
    if (turnstile !== undefined && verifying && ip !== undefined) {
        const outcome = await verify(request, ip, turnstile.secretKey);
        return outcome.passed ? outcome.response : challengePage(request, ip, turnstile.siteKey, outcome.back);
    }
    if (isAllowed(settings, ip, request.url, request.headers.keys())) {
        return forward(request, undefined);
    }
    if (turnstile !== undefined && isPreflight(request)) {
        return { ...forward(request, undefined), bodyless: true };
    }
    const { lookup, claim } = runtime.failures.get(ip) ?? await classify(runtime, request, ip);
    if (lookup.error !== undefined) {
        runtime.failures.keep(ip, lookup);
    }
    const verdict = judge(lookup, settings, warn, claim);
    const forwarding = settings.forward;
    if (!verdict.matched) {
        return forward(request, forwarding ? record(lookup, verdict) : undefined);
    }
    console.log(JSON.stringify({
        vpndetection: settings.action, ip: lookup.ip, signals: verdict.signals, path: url.pathname,
    }));
    if (settings.action === 'log') {
        return forward(request, forwarding ? record(lookup, verdict) : undefined);
    }
    if (turnstile !== undefined) {
        if (ip !== undefined && await hasPass(request, ip, turnstile.secretKey)) {
            return forward(request, forwarding ? record(lookup, verdict, 'passed') : undefined);
        }
        return challengePage(request, lookup.ip, turnstile.siteKey);
    }
    return refusal(request, lookup.ip, verdict.signals, settings.blockMessage);
}

type Runtime = Ready | { ok: false; problems: string[]; warn: (message: string) => void };

interface Ready {
    ok: true;
    settings: Settings;
    client: VPNDetection;
    core: Core<Request>;
    /** Present while `BLOCK` names `spoofed`. */
    claims?: Claims;
    failures: Failures;
    flights: Flights;
    warn: (message: string) => void;
}

const ENV_NAMES: (keyof Env)[] = [
    'VPNDETECTION_API_KEY', 'VPNDETECTION_BASE_URL', 'BLOCK', 'ACTION', 'PROXY_MIN_HITS', 'ALLOW_IPS',
    'ALLOW_PATHS', 'BLOCK_MESSAGE', 'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'FAIL_CLOSED', 'FORWARD',
    'TIMEOUT_MS', 'CACHE_TTL',
];

// Each file of a page is checked, so while the API is down one failed lookup stands for its address this long.
const FAILURE_LIFE_MS = 10_000;
const FAILURES_KEPT = 1000;

class Failures {
    readonly #kept = new Map<string, { until: number; lookup: Lookup }>();

    get(ip: string | undefined): { lookup: Lookup; claim?: Claim } | undefined {
        const entry = ip === undefined ? undefined : this.#kept.get(ip);
        return entry !== undefined && entry.until > Date.now() ? { lookup: entry.lookup } : undefined;
    }

    // The first failure's time stands, so an address is asked about again once it's over.
    keep(ip: string | undefined, lookup: Lookup): void {
        if (ip === undefined || this.get(ip) !== undefined) {
            return;
        }
        if (this.#kept.size >= FAILURES_KEPT) {
            this.#kept.clear();
        }
        this.#kept.set(ip, { until: Date.now() + FAILURE_LIFE_MS, lookup: lookup });
    }
}

// The lookups on their way that carry a crawler's agent, by address, each with when it is over at the latest: one whose
// request Cloudflare ended never settles.
class Flights {
    readonly #aloft = new Map<string, Map<Promise<unknown>, number>>();

    add(ip: string | undefined, asked: Promise<unknown>, timeoutMs: number): void {
        if (ip === undefined) {
            return;
        }
        const aloft = this.#aloft.get(ip) ?? new Map<Promise<unknown>, number>();
        this.#aloft.set(ip, aloft.set(asked, Date.now() + timeoutMs + 500));
        const land = (): void => {
            aloft.delete(asked);
            if (aloft.size === 0 && this.#aloft.get(ip) === aloft) {
                this.#aloft.delete(ip);
            }
        };
        asked.then(land, land);
    }

    /** Waits for an address's, each another request's, for `ms` at most. */
    async landed(ip: string | undefined, ms: number): Promise<void> {
        const aloft = [...(ip === undefined ? undefined : this.#aloft.get(ip)) ?? []]
            .filter(([, over]) => over > Date.now()).map(([asked]) => asked);
        if (aloft.length === 0 || ms <= 0) {
            return;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms);
        });
        await Promise.race([Promise.allSettled(aloft), late]);
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

let memo: { key: string; runtime: Runtime } | undefined;

// One client per copy of the Worker, kept while its settings stay the same: its cache lives in it.
function runtimeFor(env: Env): Runtime {
    const key = JSON.stringify(ENV_NAMES.map((name) => env[name] ?? null));
    if (memo?.key === key) {
        return memo.runtime;
    }
    const warn = onceEach((message) => console.warn(`[vpndetection] ${message}`));
    const parsed = parseEnv(env);
    let runtime: Runtime;
    if (!parsed.ok) {
        runtime = { ok: false, problems: parsed.problems, warn: warn };
    } else {
        const settings = parsed.settings;
        const client = new VPNDetection({
            apiKey: settings.apiKey,
            baseUrl: settings.baseUrl,
            cache: settings.cacheTtl === 0 ? false : { ttlMs: settings.cacheTtl * 1000 },
            fetch: tagged(edgeCachedFetch(settings.apiKey, settings.cacheTtl, warn)),
            retries: 0,
            timeoutMs: settings.timeoutMs,
        });
        // allowBots is what sends the agent; the rules judge the verdict, and warn of a plan without one.
        const spoofed = settings.block.includes('spoofed');
        const core = createCore<Request>({
            client: client, timeoutMs: settings.timeoutMs, retries: 0,
            // The core logs a failed lookup, a refused key and a used-up quota, each at most once a minute, and says
            // what became of the visitor, which failClosed decides here as judge does below.
            failClosed: settings.failClosed, onWarn: (message) => console.warn(message),
            onError: (message) => console.error(message),
            allowBots: spoofed, onMissingField: 'ignore',
        }, clientIp, (request) => sentAgents.get(request));
        const claims = spoofed
            ? crawlerClaims(settings.apiKey, settings.baseUrl ?? DEFAULT_BASE_URL, settings.cacheTtl, settings.timeoutMs / 4, warn)
            : undefined;
        runtime = {
            ok: true, settings: settings, client: client, core: core, failures: new Failures(),
            flights: new Flights(), warn: warn,
            ...(claims === undefined ? {} : { claims: claims }),
        };
    }
    memo = { key: key, runtime: runtime };
    return runtime;
}

/**
 * Look the visitor up, its agent riding the lookup where `BLOCK` names `spoofed` and the agent names a
 * crawler its address is not past its bound of.
 */
async function classify(
    runtime: Ready, request: Request, ip: string | undefined,
): Promise<{ lookup: Lookup; claim?: Claim }> {
    const { claims, core, settings, warn } = runtime;
    if (claims === undefined) {
        return { lookup: await evaluate(core, request, settings.timeoutMs) };
    }
    const by = Date.now() + settings.timeoutMs;
    const planned = await claims.plan(ip, userAgent(request));
    if (planned.agent !== undefined) {
        sentAgents.set(request, planned.agent);
    }
    const asked = evaluate(core, request, settings.timeoutMs, async (answered) => {
        // Where the API judged no agent, none is counted against the address.
        if (answered.error !== undefined || answered.agentWithheld === true) {
            return;
        }
        try {
            await claims.note(ip, planned, answered.result?.userAgent?.verdict);
        } catch (err) {
            warn(`could not keep the agents an address was looked up with: ${String(err)}`);
        }
    }, by - Date.now());
    if (planned.agent !== undefined) {
        runtime.flights.add(ip, asked, settings.timeoutMs);
    }
    const lookup = await asked;
    if (lookup.error !== undefined || lookup.agentWithheld !== true || planned.claim?.sent !== true) {
        return planned.claim === undefined ? { lookup: lookup } : { lookup: lookup, claim: planned.claim };
    }
    // The core counts an agent before its lookup and the record after, so many at once, or some that failed, leave it
    // withholding one the record has room for. The others' verdicts, on their way until now, say what this one is.
    await runtime.flights.landed(ip, by - Date.now());
    return { lookup: lookup, claim: await claims.withheld(ip, planned, planned.claim, by - Date.now()) };
}

/**
 * Classify the visitor. Another request can await the lookup this one starts, so it runs to its end, `answered`
 * included, though this visitor goes away, and the wait for it is bounded here too, by what is `leftMs` of the visitor's time.
 */
async function evaluate(
    core: Core<Request>, request: Request, timeoutMs: number,
    answered: (lookup: Lookup) => Promise<void> = () => Promise.resolve(), leftMs = timeoutMs,
): Promise<Lookup> {
    const found = core.evaluate(request).then((lookup) => lookup ?? { blocked: false });
    const noted = found.then(answered);
    waitUntil(noted.catch(() => undefined));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<Lookup>((resolve) => {
        timer = setTimeout(() => resolve({
            ip: clientIp(request),
            error: new VPNDetectionError('network', `no answer within ${timeoutMs}ms`),
            blocked: false,
        }), leftMs + 250);
    });
    try {
        const lookup = await Promise.race([found, late]);
        if (lookup.error === undefined) {
            await Promise.race([noted, late]);
        }
        return lookup;
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

async function setup(request: Request, runtime: Runtime): Promise<Response> {
    if (!runtime.ok) {
        return setupPage({ problems: runtime.problems });
    }
    const { settings, client, warn } = runtime;
    const [plan, { lookup, claim }] = await Promise.all([
        client.myEntitlement({ timeoutMs: settings.timeoutMs, retries: 0 }).then(
            (entitlement) => ({ name: entitlement.plan.name }),
            (err: unknown) => ({ error: describe(err) }),
        ),
        classify(runtime, request, clientIp(request)),
    ]);
    const verdict = judge(lookup, settings, warn, claim);
    return setupPage({
        problems: [],
        plan: 'name' in plan ? plan.name : undefined,
        keyError: 'error' in plan ? plan.error : undefined,
        ip: lookup.ip,
        ...(lookup.error === undefined ? {} : { lookupError: describe(lookup.error) }),
        signals: verdict.signals,
        outcome: outcome(verdict, settings),
    });
}

function outcome(verdict: Verdict, settings: Settings): string {
    if (verdict.exempt === 'verified-bot') {
        return 'let you through, as a verified bot';
    }
    if (!verdict.matched) {
        return 'let you through';
    }
    switch (settings.action) {
    case 'block':
        return 'refuse you';
    case 'challenge':
        return 'ask you to pass a Turnstile check';
    case 'log':
        return 'let you through and log it';
    }
}

function describe(err: unknown): string {
    if (err instanceof VPNDetectionError) {
        switch (err.kind) {
        case 'unauthorized':
        case 'forbidden':
            return 'the API refused the key';
        case 'network':
            return 'the API could not be reached';
        case 'quota_exceeded':
            return 'your organization\'s quota is used, and lookups are refused until it resets';
        default:
            return err.message;
        }
    }
    return String(err);
}

function record(lookup: Lookup, verdict: Verdict, challenge?: 'passed'): ForwardedRecord {
    return {
        ...(lookup.ip === undefined ? {} : { ip: lookup.ip }),
        matched: verdict.matched,
        signals: verdict.signals,
        ...(challenge === undefined ? {} : { challenge: challenge }),
        ...(verdict.exempt === undefined ? {} : { exempt: verdict.exempt }),
        ...(lookup.error === undefined ? {} : { error: lookup.error.kind }),
        ...(lookup.result === undefined ? {} : { result: lookup.result.raw }),
    };
}

/**
 * On to your site, carrying the answer. **Any copy of the header the visitor sent is deleted first**, in any spelling a
 * server reads as the same name (PHP reads `_` and `.` as `-`, and lighttpd every mark), which is what lets your site trust
 * it: otherwise a visitor could say what they liked about themselves.
 */
function forward(request: Request, rec: ForwardedRecord | undefined): Onward {
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
        if (name.toLowerCase().replace(/[^a-z0-9]/g, '-') === RECORD_HEADER.toLowerCase()) {
            headers.delete(name);
        }
    }
    if (rec !== undefined) {
        headers.set(RECORD_HEADER, asciiJson(rec));
    }
    return { request: new Request(request, { headers: headers }) };
}

// A header value is bytes, so a city or a company named in another script travels as JSON's own escapes.
function asciiJson(value: ForwardedRecord): string {
    const json = JSON.stringify(value);
    let out = '';
    for (let i = 0; i < json.length; i++) {
        const code = json.charCodeAt(i);
        out += code > 0x7e ? `\\u${code.toString(16).padStart(4, '0')}` : json.charAt(i);
    }
    return out;
}

// The edge sets CF-Connecting-IP itself, replacing any a visitor sends. A zone whose Pseudo IPv4 setting overwrites headers
// gets an IPv6 visitor's there as an address of 240.0.0.0/4, which nobody connects from, and their own beside it.
function clientIp(request: Request): string | undefined {
    const ip = request.headers.get('CF-Connecting-IP')?.trim() ?? '';
    const own = /^2(?:4\d|5[0-5])\./.test(ip) ? request.headers.get('CF-Connecting-IPv6')?.trim() ?? '' : '';
    return own || ip || undefined;
}

// What a browser asks before a cross-origin request. It carries no cookie, so a visitor who passed a challenge would be
// challenged again. A visitor can write one too, and a site can answer it with the page. So with no challenge it is judged
// as any request, and under one its answer goes back without a body, which no browser reads.
function isPreflight(request: Request): boolean {
    return request.method === 'OPTIONS' && request.headers.has('Origin')
        && request.headers.has('Access-Control-Request-Method');
}

function userAgent(request: Request): string | undefined {
    return request.headers.get('User-Agent') || undefined;
}

// Its own workers.dev address and local development, where no site stands behind the Worker.
function isSetupHost(hostname: string): boolean {
    return hostname.endsWith('.workers.dev') || ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

// Each API request names this Worker and its version ahead of the SDK's own.
function tagged(inner: typeof fetch): typeof fetch {
    return (input, init) => {
        const request = new Request(input, init);
        const sdk = request.headers.get('User-Agent');
        request.headers.set('User-Agent', sdk === null ? USER_AGENT : `${USER_AGENT} ${sdk}`);
        return inner(request);
    };
}

// A misconfiguration is the same on every request: said once per copy of the Worker, not once per request.
function onceEach(sink: (message: string) => void): (message: string) => void {
    const seen = new Set<string>();
    return (message) => {
        if (!seen.has(message)) {
            seen.add(message);
            sink(message);
        }
    };
}
