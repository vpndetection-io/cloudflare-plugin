import { Address4, Address6 } from 'ip-address';
import * as z from 'zod/mini';

import { SEARCH_ENGINES } from './ranges.js';

/**
 * What the Worker can act on: each is one member of a lookup answer. `spoofed` is the one that sends the
 * visitor's `User-Agent` with the lookup, and only while `BLOCK` names it.
 */
export const SIGNALS = [
    'vpn', 'tor', 'pubproxy', 'resproxy', 'mobproxy', 'dcproxy', 'ispproxy', 'hosting', 'relay', 'smtp', 'spoofed',
] as const;
export type Signal = (typeof SIGNALS)[number];

export const ACTIONS = ['block', 'challenge', 'log'] as const;
export type Action = (typeof ACTIONS)[number];

/** The bindings wrangler.jsonc and the Worker's secrets give it, every one a string. */
export interface Env {
    VPNDETECTION_API_KEY?: string;
    VPNDETECTION_BASE_URL?: string;
    BLOCK?: string;
    ACTION?: string;
    PROXY_MIN_HITS?: string;
    ALLOW_IPS?: string;
    ALLOW_PATHS?: string;
    BLOCK_MESSAGE?: string;
    TURNSTILE_SITE_KEY?: string;
    TURNSTILE_SECRET_KEY?: string;
    FAIL_CLOSED?: string;
    FORWARD?: string;
    TIMEOUT_MS?: string;
    CACHE_TTL?: string;
}

export interface Settings {
    apiKey: string;
    baseUrl?: string;
    block: Signal[];
    action: Action;
    proxyMinHits: number;
    allowIps: (Address4 | Address6)[];
    allowPaths: string[];
    blockMessage?: string;
    turnstile?: { siteKey: string; secretKey: string };
    failClosed: boolean;
    forward: boolean;
    timeoutMs: number;
    cacheTtl: number;
}

export type Parsed = { ok: true; settings: Settings } | { ok: false; problems: string[] };

const schema = z.object({
    VPNDETECTION_API_KEY: field((v, fail) => {
        if (v === '') {
            return fail('is not set: add it as a secret');
        }
        return /^[!-~]+$/.test(v) ? v : fail('holds a character no key has: copy it again from the console');
    }),
    VPNDETECTION_BASE_URL: field((v, fail) => {
        if (v === '') {
            return undefined;
        }
        // The SDK refuses one as it starts, which would fail every request. Never repeated here: a page shows these words.
        if (holdsLogin(v)) {
            return fail('holds a user name or a password, which a lookup cannot send');
        }
        return /^https?:\/\/[^/\s]+/.test(v) ? v : fail(`is "${v}", not an http or https URL`);
    }),
    BLOCK: field((v, fail) => split(v).map((e) => {
        const signal = SIGNALS.find((s) => s === e.toLowerCase());
        return signal ?? fail(`names "${e}", which is none of ${SIGNALS.join(', ')}`);
    }), 'vpn,tor'),
    ACTION: field((v, fail) => {
        const action = ACTIONS.find((a) => a === (v.toLowerCase() || 'block'));
        return action ?? fail(`is "${v}", not ${ACTIONS.join(', ')}`);
    }),
    PROXY_MIN_HITS: whole(1, 1, 1000),
    ALLOW_IPS: field((v, fail) => split(v).map((e) => {
        return parseAddress(e) ?? fail(`names "${e}", which is not an address or a range`);
    })),
    ALLOW_PATHS: field((v, fail) => split(v).map((e) => {
        return e.startsWith('/') ? e : fail(`names "${e}", which does not start with a slash`);
    })),
    BLOCK_MESSAGE: field((v) => (v === '' ? undefined : v)),
    TURNSTILE_SITE_KEY: field((v) => (v === '' ? undefined : v)),
    TURNSTILE_SECRET_KEY: field((v) => (v === '' ? undefined : v)),
    FAIL_CLOSED: flag(false),
    FORWARD: flag(true),
    TIMEOUT_MS: whole(2500, 100, 30_000),
    CACHE_TTL: whole(3600, 0, 86_400),
});

/** The settings an environment holds, or every problem with them, each named by its binding. */
export function parseEnv(env: Env): Parsed {
    const parsed = schema.safeParse(env);
    if (!parsed.success) {
        return {
            ok: false,
            problems: parsed.error.issues.map((issue) => `${String(issue.path[0] ?? '')} ${issue.message}`),
        };
    }
    const v = parsed.data;
    let turnstile: Settings['turnstile'];
    if (v.ACTION === 'challenge') {
        if (v.TURNSTILE_SITE_KEY === undefined || v.TURNSTILE_SECRET_KEY === undefined) {
            return {
                ok: false,
                problems: [
                    'ACTION is challenge, which needs TURNSTILE_SITE_KEY and the TURNSTILE_SECRET_KEY secret',
                ],
            };
        }
        turnstile = { siteKey: v.TURNSTILE_SITE_KEY, secretKey: v.TURNSTILE_SECRET_KEY };
    }
    return {
        ok: true,
        settings: {
            apiKey: v.VPNDETECTION_API_KEY,
            baseUrl: v.VPNDETECTION_BASE_URL,
            block: [...new Set(v.BLOCK)],
            action: v.ACTION,
            proxyMinHits: v.PROXY_MIN_HITS,
            allowIps: v.ALLOW_IPS,
            allowPaths: v.ALLOW_PATHS,
            blockMessage: v.BLOCK_MESSAGE,
            turnstile: turnstile,
            failClosed: v.FAIL_CLOSED,
            forward: v.FORWARD,
            timeoutMs: v.TIMEOUT_MS,
            cacheTtl: v.CACHE_TTL,
        },
    };
}

// A step up or in place, with either slash, with the semicolon a Java server ends a part of a path at, and with the marks
// a path itself ends at. A NUL stands for any control character or space here, which is nothing to one server and the end
// of the path to another, so it may stand between any two characters and after the last.
const DOTS = /(?:^|[/\\])\0?\.\0?\.?\0?(?:[/\\;?#\0]|$)/;
const ESCAPE = /%\0?([0-9a-f])\0?([0-9a-f])/gi;
// A character, a dot or a slash among them, in a spelling no browser sends and some older servers still read: `%u002e`,
// or UTF-8 longer than it has to be. The first byte of `e0` and `f0` may have been decoded a round before the second. No
// `i` flag, under which `\xf0` would match the first byte of a Cyrillic letter too.
const ODD = new RegExp([
    /%\0?(?:[uU](?:\0?[\da-fA-F]){4}|[cC]\0?[01]|[fF]\0?[89a-dA-D])/,
    /(?:%\0?[eE]\0?0|\xe0)\0?(?:%\0?[89]|[\x80-\x9f])/,
    /(?:%\0?[fF]\0?0|\xf0)\0?(?:%\0?8|[\x80-\x8f])/,
].map((one) => one.source).join('|'));

/**
 * Whether what follows an allowed path can lead out of it: `/webhooks/..%2Fadmin` is `/admin` to many servers, and
 * `/webhooks/..%252Fadmin` where a proxy and an app each decode it once. An escape that hides no step is let be.
 */
function leadsOut(rest: string): boolean {
    let text = rest;
    for (let round = 0; round < 4; round++) {
        text = text.replace(/[\0- \x7f]+/g, '\0');
        if (DOTS.test(text) || ODD.test(text)) {
            return true;
        }
        const decoded = text.replace(ESCAPE, (_, high: string, low: string) => String.fromCharCode(parseInt(high + low, 16)));
        if (decoded === text) {
            return false;
        }
        text = decoded;
    }
    return true;
}

/**
 * Whether `ALLOW_IPS` or `ALLOW_PATHS` keeps a request to `url` from being looked up. A path is judged as it was sent,
 * which is how your site gets it: `/webhooks//../admin` parses to `/webhooks/admin`, and a server that merges slashes
 * first reads `/admin`. What an allowed path itself holds is the owner's word, so only what follows it is judged.
 */
export function isAllowed(settings: Settings, ip: string | undefined, url: string): boolean {
    const path = url.replace(/^[^:]+:\/\/[^/?#\\]*/, '').replace(/[?#].*$/s, '');
    return settings.allowPaths.some((prefix) => path.startsWith(prefix) && !leadsOut(path.slice(prefix.length)))
        || (ip !== undefined && inRanges(ip, settings.allowIps));
}

let searchEngines: (Address4 | Address6)[] | undefined;

/** Whether Google, Bing, Apple or DuckDuckGo publishes the address as one of its crawlers'. */
export function isSearchCrawler(ip: string): boolean {
    searchEngines ??= SEARCH_ENGINES.flatMap((block) => parseAddress(block) ?? []);
    return inRanges(ip, searchEngines);
}

/** Whether an address is one of the ranges, or addresses, given. */
function inRanges(ip: string, ranges: (Address4 | Address6)[]): boolean {
    if (ranges.length === 0) {
        return false;
    }
    const address = parseAddress(ip);
    if (address === undefined) {
        return false;
    }
    return ranges.some((range) => {
        if (range instanceof Address4) {
            return address instanceof Address4 && address.isInSubnet(range);
        }
        return address instanceof Address6 && address.isInSubnet(range);
    });
}

// An IPv4-mapped IPv6 address is judged as the IPv4 address it carries.
function parseAddress(text: string): Address4 | Address6 | undefined {
    if (Address4.isValid(text)) {
        return new Address4(text);
    }
    if (Address6.isValid(text)) {
        const v6 = new Address6(text);
        return v6.is4() ? v6.to4() : v6;
    }
    return undefined;
}

// One binding: its text, trimmed, parsed by `parse`, which reports a problem through `fail`. A binding
// that is not set at all reads as `unset`: the Deploy button sets none of them.
function field<T>(parse: (value: string, fail: (message: string) => never) => T, unset = '') {
    return z.pipe(z.optional(z.string()), z.transform((raw: string | undefined, ctx) => {
        const fail = (message: string): never => {
            ctx.issues.push({ code: 'custom', input: raw, message: message });
            return z.NEVER;
        };
        return parse((raw ?? unset).trim(), fail);
    }));
}

// A login in a base URL, with a slash in its password or no scheme in front too, so that no message repeats one. An `@` in a
// URL's path is none.
function holdsLogin(baseUrl: string): boolean {
    if (!baseUrl.includes('@')) {
        return false;
    }
    try {
        const url = new URL(baseUrl);
        return !/^https?:$/.test(url.protocol) || url.username !== '' || url.password !== '';
    } catch {
        return true;
    }
}

function flag(fallback: boolean) {
    return field((v, fail) => {
        const lower = v.toLowerCase();
        if (lower === '') {
            return fallback;
        }
        return lower === 'true' || lower === 'false' ? lower === 'true' : fail(`is "${v}", not true or false`);
    });
}

function whole(fallback: number, min: number, max: number) {
    return field((v, fail) => {
        if (v === '') {
            return fallback;
        }
        const n = Number(v);
        return Number.isInteger(n) && n >= min && n <= max
            ? n
            : fail(`is "${v}", not a whole number from ${min} to ${max}`);
    });
}

function split(text: string): string[] {
    return text.split(/[\s,]+/).map((e) => e.trim()).filter((e) => e !== '');
}
