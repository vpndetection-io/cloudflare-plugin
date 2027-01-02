import { VPNDetection } from 'vpndetection';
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
        if (v.includes('@') && !isTaken(v)) {
            return fail('has an @ in its path, which a lookup cannot send');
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
// a path itself ends at. A NUL stands here for any control character, space, DEL or stray byte: nothing to one server and
// the end of the path to another, so any number may stand between two characters and after the last. After a lone dot it is
// no end, since `. Notes.txt` steps nowhere.
// A name that ends in two dots counts too: a server that puts a folder in the place of `/assets` opens the one above it for
// `/assets../admin`.
const DOTS = /(?:^|[/\\])\0*\.\0*(?:\.\0*(?:[/\\;?#\0]|$)|[/\\;?#]|$)|[^./\\\0]\0*\.\0*\.\0*(?:[/\\;?#]|$)/;
// Only the first segment can finish a dot that the configured prefix began.
const FIRST_DOT = /^\0*\.\0*(?:[/\\;?#]|$)/;
// A NUL that ends the path behind that same dot, or behind the two dots that end a name: `/files/.%00x`, `/assets/img..%00x`.
// It is looked for while the NUL is still escaped, since `blank` marks a space with the same byte. What a server may drop in
// between, a space, a control character or a stray byte, changes nothing. Each may be encoded more often than the next.
// None of it is a dot, or a run of `%u002e` would be gone through from each of its places.
const DOT = '(?:\\.|%(?:25)*(?:2e|u002e))';
const DROPPED = '(?:[\\0- \\x7f-\\uffff]|%(?:25)*(?:[01][0-9a-f]|20|7f|[89a-f][0-9a-f]|u(?!002e)[0-9a-f]{4}))*';
const LATER_BYTE = '(?:\\x80|%(?:25)*80)';
// Half of a character past U+FFFF, `%ude00`, is none, though its last byte is zero.
const ESCAPED_NUL = `(?:%(?:25)*(?:00|u(?!d[89a-f])[0-9a-f]{2}00)|(?:\\xc0|%(?:25)*c0)${LATER_BYTE}|(?:\\xe0|%(?:25)*e0)${LATER_BYTE}{2}`
    + `|(?:\\xf0|%(?:25)*f0)${LATER_BYTE}{3}|(?:\\xf8|%(?:25)*f8)${LATER_BYTE}{4}|(?:\\xfc|%(?:25)*fc)${LATER_BYTE}{5})`;
const CUT_DOT = new RegExp(`^${DOT}${DROPPED}${ESCAPED_NUL}`, 'i');
const CUT_NAME = new RegExp(`[^./\\\\]${DOT}${DROPPED}${DOT}${DROPPED}${ESCAPED_NUL}`, 'i');
// The dots and the NUL can also show only in the round that decodes both, as in `/assets/img%c0%ae%c0%ae%00x`, and then no one
// reading holds them for the patterns above. So two more things are asked over all of a path's readings: has any held a NUL
// that was still escaped, and has any had a dot of those end ahead of a blank. A space alone is no NUL: `/assets/hm..%20a.txt`.
const WRITTEN_NUL = /%(?:25)*\0*(?:0\0*0|u(?:\0*0){4})|(?:\xc0|%(?:25)*c0|(?:\xe0|%(?:25)*e0)(?:\x80|%(?:25)*80)|(?:\xf0|%(?:25)*f0)(?:\x80|%(?:25)*80){2})\0*(?:[\x80@]|%(?:25)*[84]0)/i;
const DOT_ENDED = /^\0*\.\0/;
const NAME_ENDED = /[^./\\\0]\0*\.\0*\.\0/;
// A step up alone, for a text read more loosely: `\xc9./x` with its stray byte out is no step in place, nor is `50%if./b`,
// where `%if` is a slash to a decoder that counts on past F.
const STEP_UP = /(?:^|[/\\])\0*\.\0*\.\0*(?:[/\\;?#\0]|$)|[^./\\\0]\0*\.\0*\.\0*(?:[/\\;?#]|$)/;
const ESCAPE = /%\0*([0-9a-f])\0*([0-9a-f])/gi;
// `%c0%qf`, as an old decoder reads it that counts on past F.
const LOOSE_ESCAPE = /%\0*([0-9a-z])\0*([0-9a-z])/gi;
// Several together, since a character past U+FFFF is written as two.
const WIDE_ESCAPES = /(?:%\0*u(?:\0*[0-9a-f]){4})+/gi;

// A character of UTF-8 past ASCII, in bytes that a NUL can stand between, and the bytes that are part of none.
const LETTER = [
    '[\\xc2-\\xdf]N[\\x80-\\xbf]', '\\xe0N[\\xa0-\\xbf]N[\\x80-\\xbf]', '\\xedN[\\x80-\\x9f]N[\\x80-\\xbf]',
    '[\\xe1-\\xec\\xee\\xef]N[\\x80-\\xbf]N[\\x80-\\xbf]', '\\xf0N[\\x90-\\xbf]N[\\x80-\\xbf]N[\\x80-\\xbf]',
    '[\\xf1-\\xf3]N[\\x80-\\xbf]N[\\x80-\\xbf]N[\\x80-\\xbf]', '\\xf4N[\\x80-\\x8f]N[\\x80-\\xbf]N[\\x80-\\xbf]',
].join('|');
const LETTERS = new RegExp(LETTER.replaceAll('N', '\\0*'), 'g');
const STRAYS = new RegExp(`(${LETTER.replaceAll('N', '')})|[\\x80-\\xff]`, 'g');
// A step up with a stray byte behind it, which a server may read the path no further than. Each is marked by its kind, since
// `.\x80.\xe9` may lose the one between its dots and end at the other: a first byte, a later one, half of a character past
// U+FFFF, a retired five- or six-byte lead, a byte that never started a character, or a lead above the Unicode limit.
const [FIRST, LATER, HALF, RETIRED, WASTE, TOO_HIGH] = ['\u0100', '\u0101', '\u0102', '\u0103', '\u0104', '\u0105'];
const MARKS = /[\u0100-\u0105]/g;
const CUT_STEP = /(^|[/\\])([\0\u0100-\u0105]*)\.([\0\u0100-\u0105]*)\.\0*([\u0100-\u0105])/g;
// The first byte of a character with another's behind it, which a server may drop: `%c0%c0%ae` is a dot too.
const LONE_LEADS = /[\xc0-\xff]\0*(?=[\xc0-\xff])/g;
// The bytes that UTF-8 never had a use for, which one may drop too: `%c0%ff%ae`. And with them those of its five and six
// byte forms, which it has no use for any more.
const UNUSED = [/[\xf5-\xf7\xfe\xff]/g, /[\xf5-\xff]/g];

// ASCII in more bytes of UTF-8 than it takes, `%c0%ae`, as a server reads it that checks neither the length nor that the
// later bytes are later bytes: `%e0%40%ae` is a dot too.
const NONE = '\\0*[\\0@\\x80\\xc0]';
const HIGH = '\\0*([\\0\\x01@A\\x80\\x81\\xc0\\xc1])';
const overlong = (none: string, high: string, last: string) => new RegExp(
    `(?:([\\xc0\\xc1])|\\xe0${high}|\\xf0${none}${high}|\\xf8(?:${none}){2}${high}|\\xfc(?:${none}){3}${high})[\\0\\u0102]*(${last})`, 'g');
const OVERLONG = overlong(NONE, HIGH, '[^\\0\\u0102]');
// Some decoders check only the final byte.
const OVERLONG_LAST = overlong(NONE, HIGH, '[\\x80-\\xbf]');
// And one that checks every later byte, so a stray `%c0` or `%e0%41` behind two dots is left for a server to end at.
const OVERLONG_ALONE = overlong('\\0*\\x80', '\\0*([\\x80\\x81])', '[\\x80-\\xbf]');

const UTF8 = new TextDecoder('utf-8', { ignoreBOM: true });
// What Windows reads as a slash or a backslash, beside what NFKC does.
const SLASHES: Record<string, string> = { '\u2044': '/', '\u2215': '/', '\u2216': '\\', '\u00a5': '\\', '\u20a9': '\\' };

// Characters that show nothing, which a server may drop.
const UNSEEN = /^[\p{Default_Ignorable_Code_Point}\x80-\x9f]$/u;

/** The ASCII that some server reads a look-alike as, the full-width dot say, or the character as it stands. */
function lookAlike(letter: string): string {
    const character = UTF8.decode(Uint8Array.from(letter.replaceAll('\0', ''), (byte) => byte.charCodeAt(0)));
    if (UNSEEN.test(character)) {
        return '\0';
    }
    const ascii = character.normalize('NFKC').replace(/[\u2044\u2215\u2216\u00a5\u20a9]/g, (slash) => SLASHES[slash] ?? slash);
    return /^[\0-\x7f]+$/.test(ascii) ? ascii : letter;
}

/** A text with each `%u002e` put as the character it stands for. */
function widen(text: string, wide: (codes: number[]) => string): string {
    return shorten(text.replace(WIDE_ESCAPES, (found) =>
        wide(found.replaceAll('\0', '').slice(2).split(/%u/i).map((hex) => parseInt(hex, 16)))));
}

/** A text as it stands, and without the bytes that a server may drop. None leaves a NUL, since what's dropped ends nothing. */
function dropped(text: string): Set<string> {
    const texts = [text, ...UNUSED.map((bytes) => text.replace(bytes, ''))];
    return new Set(texts.flatMap((each) => [each, each.replace(LONE_LEADS, '')]).map(shorten));
}

/** A text with each look-alike put as the character it is taken for. */
function fold(text: string): string {
    // A run of characters that show nothing is one of NULs by now, and OVERLONG would try each way of sharing it out.
    return shorten(text.replace(LETTERS, lookAlike));
}

/** A text with each ASCII character that is written in more bytes than it takes put as that character. */
function cutShort(text: string, overlong: RegExp): string {
    return text.replace(overlong, (_, ...found: (string | undefined)[]) => {
        const high = found.slice(0, 5).find((byte) => byte !== undefined)!;
        return String.fromCharCode((high.charCodeAt(0) & 1) << 6 | found[5]!.charCodeAt(0) & 0x3f);
    });
}

/**
 * A marked text with each cut step ended where a server may end it. A server that ends at one kind of stray byte drops none of
 * that kind, so a name whose initials are all of one, `\xc9.\xc9.\xc9tude.pdf`, is no step.
 */
function cutSteps(marked: string): string {
    return marked.replace(CUT_STEP, (found: string, slash: string, before: string, between: string, end: string) => {
        const isName = [before, between].every((part) => part.includes(end) && !/[^\0]/.test(part.replaceAll(end, '')));
        return isName ? found : `${slash}..\0`;
    });
}

/** What a stray byte is marked as, by its kind. */
function markOf(byte: string): string {
    if (byte < '\xc0') {
        return LATER;
    }
    if (byte < '\xf5') {
        return FIRST;
    }
    if (byte < '\xf8') {
        return TOO_HIGH;
    }
    return byte < '\xfe' ? RETIRED : WASTE;
}

/** Text as its bytes in UTF-8, a character each. */
function utf8(text: string): string {
    return Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join('');
}

// `%u00af`, which one server writes in UTF-8 and another cuts to a byte.
// Half of a character past U+FFFF is no letter, and one may drop it.
const paired = (codes: number[]) => String.fromCharCode(...codes).replace(/[\ud800-\udfff]/gu, '\0');
const asLetters = (codes: number[]) => utf8(paired(codes));
const asBytes = (codes: number[]) => String.fromCharCode(...codes.map((code) => code & 0xff));
const asWholeBytes = (codes: number[]) => asBytes(paired(codes).split('').map((half) => half.charCodeAt(0)));
// Where each half is decoded alone, one may mark or drop both.
const isHalf = (code: number) => code >= 0xd800 && code <= 0xdfff;
const halvesAs = (mark: string) => (codes: number[]) => codes.map((code) => isHalf(code) ? mark : asBytes([code])).join('');
const asHalfLetters = (codes: number[]) => codes.map((code) => isHalf(code) ? HALF : utf8(String.fromCharCode(code))).join('');
const asRestLetters = (codes: number[]) => asLetters(codes.filter((code) => !isHalf(code)));
const WIDE = [asLetters, asBytes, asWholeBytes, halvesAs(HALF), asHalfLetters];
const WIDE_REST = [halvesAs(''), asRestLetters];

/** Text with each control character, space and DEL as a NUL. */
function blank(text: string): string {
    return text.replace(/[\0- \x7f]/g, '\0');
}

/** No more NULs in a row than a character has bytes, or a pattern that skips them tries each way of sharing them out. */
function shorten(text: string): string {
    return text.replace(/\0{7,}/g, '\0'.repeat(6));
}

// The most of a path's readings that is gone through together, in characters, each counted as 64 at least.
const WORK = 32_768;
const ROUNDS = 6;

/**
 * Whether what follows an allowed path can lead out of it: `/webhooks/..%2Fadmin` is `/admin` to many servers, and
 * `/webhooks/..%252Fadmin` where a proxy and an app each decode it once. An escape that hides no step is let be, and so is
 * a look-alike or a stray byte in a file's name. A path with escapes that is too long or too tangled to read through counts
 * as leading out.
 */
function leadsOut(rest: string, partialSegment: boolean): boolean {
    // With nothing to decode or to fold, a path of any length reads one way.
    if (/^[!-$&-~]*$/.test(rest)) {
        return DOTS.test(rest);
    }
    if (rest.length > WORK || (partialSegment && rest.includes('\0'))) {
        return true;
    }
    // A platform hands over a path's raw bytes as they are or as characters.
    let texts: [string, RegExp][] = [...new Set([rest.replace(/[^\0-\xff]+/gu, utf8), utf8(rest)])].map((text) => [text, DOTS]);
    const seen = new Set<string>();
    let hasNul = rest.includes('\0');
    let endsThere = false;
    let work = 0;
    for (let round = 0; round < ROUNDS; round++) {
        const next: [string, RegExp][] = [];
        for (const [long, pattern] of texts) {
            const text = shorten(long);
            work += Math.max(text.length, 64);
            if (work > WORK) {
                return true;
            }
            for (const [read, step] of readings(text, pattern)) {
                hasNul ||= WRITTEN_NUL.test(read);
                endsThere ||= NAME_ENDED.test(read) || (partialSegment && DOT_ENDED.test(read));
                if (step.test(read) || CUT_NAME.test(read) || (hasNul && endsThere)
                    || (partialSegment && (FIRST_DOT.test(read) || CUT_DOT.test(read)))) {
                    return true;
                }
                // Without a percent sign, no later round reads it any other way.
                if (!read.includes('%')) {
                    continue;
                }
                for (const [digits, then] of [[ESCAPE, step], [LOOSE_ESCAPE, STEP_UP]] as const) {
                    const decoded = read.replace(digits, (_, high: string, low: string) =>
                        asBytes([parseInt(high, 36) * 16 + parseInt(low, 36)]));
                    const key = `${then === DOTS ? '1' : '2'}${decoded}`;
                    if (decoded !== text && !seen.has(key) && !seen.has(`1${decoded}`)) {
                        seen.add(key);
                        next.push([decoded, then]);
                    }
                }
            }
        }
        if (next.length === 0) {
            return false;
        }
        texts = next;
    }
    return true;
}

/**
 * The ways that servers read a text before they decode it, each with the pattern of a step out in it. One folds what the
 * next takes as it stands, or drops a byte that the next keeps. It is folded with its control characters too, since `%c1%1c`
 * is a backslash whose second byte is one, and they stay in for the next round, where the first byte may only then be
 * decoded.
 */
function readings(text: string, step: RegExp): Map<string, RegExp> {
    const keep = (target: Map<string, RegExp>, read: string, pattern: RegExp) => {
        if (!target.has(read) || pattern === DOTS) {
            target.set(read, pattern);
        }
    };
    const plain = shorten(blank(text));
    const wide = new Map<string, RegExp>([[text, step], [plain, step]]);
    for (const each of [text, plain]) {
        for (const as of WIDE) {
            keep(wide, widen(each, as), step);
        }
        for (const as of WIDE_REST) {
            keep(wide, widen(each, as), STEP_UP);
        }
    }
    const steps = new Map<string, RegExp>([[text, step], [plain, step]]);
    for (const [each, pattern] of wide) {
        for (const start of dropped(each)) {
            const folded = fold(start);
            for (const read of [folded, cutShort(folded, OVERLONG), cutShort(folded, OVERLONG_LAST),
                cutShort(folded, OVERLONG_ALONE)]) {
                keep(steps, read, pattern);
                keep(steps, shorten(blank(read)), pattern);
            }
        }
    }
    for (const read of [...steps.keys()]) {
        const marked = read.replace(STRAYS, (byte, letter?: string) => letter ?? markOf(byte));
        const strayless = shorten(cutSteps(marked).replace(MARKS, ''));
        if (!steps.has(strayless)) {
            steps.set(strayless, STEP_UP);
        }
    }
    return steps;
}

/**
 * Whether `ALLOW_IPS` or `ALLOW_PATHS` keeps a request to `url` from being looked up. A path is judged as it was sent,
 * which is how your site gets it: `/webhooks//../admin` parses to `/webhooks/admin`, and a server that merges slashes
 * first reads `/admin`. What an allowed path itself holds is the owner's word, so only what follows it is judged.
 */
export function isAllowed(
    settings: Settings,
    ip: string | undefined,
    url: string,
    headerNames: Iterable<string>,
): boolean {
    if (ip !== undefined && inRanges(ip, settings.allowIps)) {
        return true;
    }
    if (settings.allowPaths.length === 0) {
        return false;
    }
    const path = url.replace(/^[^:]+:\/\/[^/?#\\]*/, '').replace(/[?#].*$/s, '');
    // What stands behind its last slash is judged with what follows, since `/files/.` begins `/files/..%00x` too.
    const allowedPath = settings.allowPaths.some((prefix) => {
        if (!path.startsWith(prefix)) {
            return false;
        }
        const start = /^.*(?:[/\\]|%2f|%5c)/is.exec(prefix)?.[0].length ?? 0;
        // And what follows alone: to a server that puts a folder in the place of `/assets`, `../admin` is all of it.
        return !leadsOut(path.slice(prefix.length), false)
            && (start === prefix.length || !leadsOut(path.slice(start), true));
    });
    return allowedPath && !routesByHeader(headerNames);
}

/** A server can take the page it serves from these headers, and read any punctuation in their names as a dash. */
export function routesByHeader(headerNames: Iterable<string>): boolean {
    for (const name of headerNames) {
        if (/^(?:x[^a-z0-9](?:original|rewrite)[^a-z0-9]url|(?:x[^a-z0-9])?script[^a-z0-9]name|path[^a-z0-9]info)$/i.test(name)) {
            return true;
        }
    }
    return false;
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

/** Whether the VPNDetection library takes this base URL. It refuses one with an `@` past the host. */
function isTaken(baseUrl: string): boolean {
    try {
        return Boolean(new VPNDetection({ apiKey: 'unused', baseUrl: baseUrl }));
    } catch {
        return false;
    }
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
