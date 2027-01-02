import { waitUntil } from 'cloudflare:workers';
import { MAX_AGENTS_PER_ADDRESS, namesCrawler } from 'vpndetection/middleware';

import { digest } from './cache.js';
import type { Claim } from './rules.js';

/**
 * The least time an address's crawler agents are kept: the hour the SDK's core keeps them in each copy of
 * the Worker, sending none past its own bound. Kept as long here, it never drops an agent the Worker sends.
 */
const AGENTS_TTL_S = 3600;

// The SDK's core reads this much of an agent, and sends none that names its crawler only past it.
const AGENT_BYTES = 1024;

// Longer than any name the SDK knows a crawler by.
const NAME_BYTES = 64;

// The crawlers whose owners publish every address they come from, as isSearchCrawler reads them.
const PUBLISHED = /googlebot|bingbot|applebot|duckduckbot/i;

// Microsoft's own AdIdxBot links to this page and is no Bingbot. Any other link is read, or a name could hide in one.
const BINGBOT_PAGE = /https?:\/\/www\.bing\.com\/bingbot\.htm(?![\w/])/gi;

function namesPublished(agent: string): boolean {
    return PUBLISHED.test(agent.replace(BINGBOT_PAGE, ''));
}

// Whether a crawler's name ends past what the core reads, one that the cut falls inside of included.
function namesCrawlerPast(bytes: Uint8Array): boolean {
    const names = (from: number, to?: number): boolean => namesCrawler(new TextDecoder().decode(bytes.subarray(from, to)));
    if (bytes.length <= AGENT_BYTES) {
        return false;
    }
    if (names(AGENT_BYTES)) {
        return true;
    }
    for (let from = AGENT_BYTES - NAME_BYTES; from < AGENT_BYTES; from++) {
        if (names(from, AGENT_BYTES + NAME_BYTES) && !names(from, AGENT_BYTES)) {
            return true;
        }
    }
    return false;
}

// What a record's read gets even where the visitor's time is up, and what one gets that no visitor waits for.
const LEAST_WAIT_MS = 50;
const NOTING_WAIT_MS = 5_000;

// How many addresses a copy of the Worker remembers itself.
const REMEMBERED = 1000;

/** What one request's `User-Agent` comes to while `BLOCK` names `spoofed`. */
export interface Planned {
    /** The agent the lookup carries, absent for a browser and past the address's bound. */
    agent?: string;
    /** What the rules judge, absent for a browser. */
    claim?: Claim;
    /** The agent's digest, kept with its address once the lookup is answered. */
    tag?: string;
    /** Whether the address's record has the agent as forged, or as judged and no forgery. */
    isForged?: boolean;
    isHonest?: boolean;
}

/** The crawler agents each address was looked up with, kept beside the answers in the data center. */
export interface Claims {
    plan(ip: string | undefined, userAgent: string | undefined): Promise<Planned>;
    note(ip: string | undefined, planned: Planned, verdict: string | undefined): Promise<void>;
    /** What a claim comes to when the SDK withheld the agent that its lookup was to carry. */
    withheld(ip: string | undefined, planned: Planned, claim: Claim, leftMs: number): Promise<Claim>;
}

interface Seen {
    agents: string[];
    /** Those of `agents` that the API judged to be no forgery, and those it ever judged to be one. */
    honest: string[];
    forged: string[];
    /** When the record is over, `ttlS` after it last gained something: a visit that adds nothing never renews it. */
    until: number;
}

const NOTHING: Seen = { agents: [], honest: [], forged: [], until: 0 };

/**
 * Only a crawler's agent rides a lookup, and one address is looked up with at most
 * {@link MAX_AGENTS_PER_ADDRESS} of them for `ttlS` seconds, an hour at least. Past that, a claim is judged
 * spoofed where one of the address's earlier ones was, or where it names a crawler that would come from a
 * published address. An agent that names its crawler only past what the core reads is never sent, and one that names
 * another there is judged by more than its verdict. A record that takes the cache longer than `waitMs` to read goes unread.
 */
export function crawlerClaims(
    apiKey: string, baseUrl: string, ttlS: number, waitMs: number, warn: (message: string) => void,
): Claims {
    const keptS = Math.max(ttlS, AGENTS_TTL_S);
    let keyTag: string | undefined;
    const keyOf = async (ip: string): Promise<Request> => {
        keyTag ??= await digest(`${baseUrl} ${apiKey}`);
        return new Request(`${baseUrl}/__agents/${encodeURIComponent(ip)}?k=${keyTag}`);
    };
    // Beside the cache, which can lose a record, and where two answers at once would write over each other's.
    const memory = new Map<string, Seen>();
    const judged = verdicts(keptS * 1000);
    const recall = (ip: string, stored: Seen | undefined): Seen => {
        const own = memory.get(ip) ?? NOTHING;
        return merged(own.until > Date.now() ? own : NOTHING, stored ?? NOTHING);
    };
    const remember = (ip: string, seen: Seen): void => {
        if (memory.size >= REMEMBERED && !memory.has(ip)) {
            memory.clear();
        }
        memory.set(ip, seen);
    };
    // What a read brings is this copy's from then on, since the next one can fail.
    const learn = (ip: string, stored: Seen | undefined): Seen => {
        const seen = recall(ip, stored);
        if (stored !== undefined && stored.agents.length > 0) {
            remember(ip, seen);
            // All of them, and not this visit's alone: the next one may come once the record is over.
            for (const one of seen.forged) {
                judged.note(ip, one, true);
            }
            // The honest ones are kept as long, or the address's forged one would speak for them once the record is over. One
            // that this copy knows as forged stays so, whatever another copy's record has.
            for (const one of seen.honest) {
                if (judged.of(ip).get(one)?.forged !== true) {
                    judged.note(ip, one, false);
                }
            }
        }
        return seen;
    };
    // One that takes the cache too long is waited for with no visitor.
    const consult = async (ip: string, ms: number): Promise<Seen> => {
        const key = await keyOf(ip);
        return learn(ip, await read(key, ms, warn, {
            onLate: (pending) => waitUntil(read(key, NOTING_WAIT_MS, warn, { pending: pending }).then((slow) => {
                learn(ip, slow);
            })),
        }));
    };
    const forgedAt = (ip: string, seen: Seen): boolean =>
        seen.forged.length > 0 || [...judged.of(ip).values()].some((one) => one.forged);
    return {
        plan: async (ip, userAgent) => {
            if (userAgent === undefined || !namesCrawler(userAgent)) {
                return {};
            }
            const bytes = new TextEncoder().encode(userAgent);
            const head = new TextDecoder().decode(bytes.subarray(0, AGENT_BYTES));
            if (!namesCrawler(head)) {
                return { claim: { sent: false, spoofedBefore: false, doubted: true } };
            }
            // The API judges the head alone, so its verdict says nothing of a crawler named past it.
            const hidden = namesCrawlerPast(bytes) || (namesPublished(userAgent) && !namesPublished(head));
            const claim = { doubted: hidden || namesPublished(userAgent), hidden: hidden };
            if (ip === undefined) {
                return { agent: userAgent, claim: { ...claim, sent: true, spoofedBefore: false } };
            }
            const tag = await digest(userAgent);
            const seen = await consult(ip, waitMs);
            const spoofedBefore = forgedAt(ip, seen);
            if (seen.agents.includes(tag) || seen.agents.length < MAX_AGENTS_PER_ADDRESS) {
                return {
                    agent: userAgent, tag: tag, isForged: seen.forged.includes(tag), isHonest: seen.honest.includes(tag),
                    claim: { ...claim, sent: true, spoofedBefore: spoofedBefore },
                };
            }
            // One this copy knows as honest is no forgery where the record filled up without it.
            if (!hidden && !seen.forged.includes(tag) && judged.of(ip).get(tag)?.forged === false) {
                return { claim: { sent: false, spoofedBefore: false } };
            }
            return { claim: { ...claim, sent: false, spoofedBefore: spoofedBefore } };
        },
        withheld: async (ip, planned, claim, leftMs) => {
            if (ip === undefined) {
                return { ...claim, sent: false, spoofedBefore: false };
            }
            const seen = await consult(ip, Math.max(LEAST_WAIT_MS, Math.min(waitMs, leftMs)));
            const own = planned.tag === undefined ? undefined : judged.of(ip).get(planned.tag)?.forged;
            // Another copy may have found an agent forged since this one last passed it, and this read can fail where `plan`'s didn't.
            // Nor does another copy's record clear one this copy knows as forged.
            const isHonest = planned.tag !== undefined && planned.isForged !== true && own !== true
                && !seen.forged.includes(planned.tag) && (planned.isHonest === true || seen.honest.includes(planned.tag) || own === false);
            if (isHonest && claim.hidden !== true) {
                return { sent: false, spoofedBefore: false };
            }
            return { ...claim, sent: false, spoofedBefore: claim.spoofedBefore || forgedAt(ip, seen) };
        },
        note: async (ip, planned, verdict) => {
            const tag = planned.tag;
            if (ip === undefined || tag === undefined) {
                return;
            }
            const key = await keyOf(ip);
            let late: Promise<string | undefined> | undefined;
            const stored = await read(key, waitMs, warn, { onLate: (pending) => { late = pending; } });
            const seen = recall(ip, stored);
            const forged = verdict === 'spoofed' ? [...new Set([...seen.forged, tag])] : seen.forged;
            const honest = verdict === undefined ? seen.honest : [...new Set([...seen.honest, tag])];
            const next: Seen = {
                agents: [...new Set([...seen.agents, tag])],
                honest: honest.filter((one) => !forged.includes(one)),
                forged: forged,
                until: seen.until,
            };
            if (!same(next, seen)) {
                next.until = Date.now() + keptS * 1000;
            }
            remember(ip, next);
            if (verdict !== undefined) {
                judged.note(ip, tag, forged.includes(tag));
            }
            if (stored !== undefined) {
                await save(key, next, stored);
                return;
            }
            // One the cache could not read is never written over. A slow one is waited for with no visitor, since the
            // other copies learn of this verdict from it.
            if (late !== undefined) {
                waitUntil(read(key, NOTING_WAIT_MS, warn, { pending: late }).then(async (slow) => {
                    if (slow !== undefined) {
                        // What this copy remembers can be gone by now, or have grown.
                        const whole = merged(next, recall(ip, slow));
                        if (same(whole, slow)) {
                            whole.until = slow.until;
                        }
                        remember(ip, whole);
                        if (whole.forged.includes(tag)) {
                            judged.note(ip, tag, true);
                        }
                        await save(key, whole, slow);
                    }
                }).catch((err: unknown) => {
                    warn(`could not keep the agents an address was looked up with: ${String(err)}`);
                }));
            }
        },
    };
}

function merged(...records: Seen[]): Seen {
    const forged = [...new Set(records.flatMap((seen) => seen.forged))];
    return {
        agents: [...new Set(records.flatMap((seen) => seen.agents))],
        honest: [...new Set(records.flatMap((seen) => seen.honest))].filter((tag) => !forged.includes(tag)),
        forged: forged,
        until: Math.max(...records.map((seen) => seen.until)),
    };
}

// A record the cache holds already is left as it is.
async function save(key: Request, next: Seen, stored: Seen): Promise<void> {
    if (same(next, stored)) {
        return;
    }
    await caches.default.put(key, new Response(JSON.stringify(next), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${Math.ceil((next.until - Date.now()) / 1000)}` },
    }));
}

interface Judged {
    forged: boolean;
    until: number;
}

/**
 * What the API made of each agent this copy of the Worker looked an address up with, for `lifeMs` past its last answer.
 * The copy's core can withhold the address's agents that long, which outlasts the record: its hour starts whenever it
 * first counts one.
 */
function verdicts(lifeMs: number): {
    of(ip: string): Map<string, Judged>;
    note(ip: string, tag: string, forged: boolean): void;
} {
    const known = new Map<string, Map<string, Judged>>();
    const live = (ip: string): Map<string, Judged> => {
        const now = Date.now();
        return new Map([...known.get(ip) ?? []].filter(([, one]) => one.until > now));
    };
    return {
        of: live,
        note: (ip, tag, forged) => {
            if (known.size >= REMEMBERED && !known.has(ip)) {
                known.clear();
            }
            known.set(ip, live(ip).set(tag, { forged: forged, until: Date.now() + lifeMs }));
        },
    };
}

// Each list only grows, `honest` aside, which loses a tag only to `forged`.
function same(one: Seen, other: Seen): boolean {
    return one.agents.length === other.agents.length && one.honest.length === other.honest.length
        && one.forged.length === other.forged.length;
}

function strings(list: unknown): string[] {
    return Array.isArray(list) ? list.filter((one) => typeof one === 'string') : [];
}

async function stored(key: Request): Promise<string | undefined> {
    return (await caches.default.match(key))?.text();
}

// Undefined when the cache failed, which says nothing of the address: a record is never written over one unread.
// `pending` is a read begun before, and `onLate` gets the one that outlasted `waitMs`.
async function read(
    key: Request, waitMs: number, warn: (message: string) => void,
    { pending = stored(key), onLate }: { pending?: Promise<string | undefined>; onLate?: (pending: Promise<string | undefined>) => void } = {},
): Promise<Seen | undefined> {
    let text: string | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            onLate?.(pending);
            reject(new Error(`no answer within ${waitMs}ms`));
        }, waitMs);
    });
    try {
        text = await Promise.race([pending, late]);
    } catch (err) {
        warn(`could not read the data center's cache: ${String(err)}`);
        return undefined;
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
    if (text === undefined) {
        return NOTHING;
    }
    try {
        const seen = JSON.parse(text) as Partial<Seen>;
        if (typeof seen.until !== 'number' || seen.until <= Date.now()) {
            return NOTHING;
        }
        return {
            agents: strings(seen.agents),
            honest: strings(seen.honest),
            forged: strings(seen.forged),
            until: seen.until,
        };
    } catch {
        return NOTHING;
    }
}
