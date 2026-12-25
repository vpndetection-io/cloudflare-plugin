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

// The crawlers whose owners publish every address they come from, as isSearchCrawler reads them. A link to a page about one
// is no claim to be it: Microsoft's own AdIdxBot links to bingbot.htm.
const PUBLISHED = /googlebot|bingbot|applebot|duckduckbot/i;
const LINK = /https?:\/\/[^\s;)]+/gi;

function namesPublished(agent: string): boolean {
    return PUBLISHED.test(agent.replace(LINK, ''));
}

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
}

/** The crawler agents each address was looked up with, kept beside the answers in the data center. */
export interface Claims {
    plan(ip: string | undefined, userAgent: string | undefined): Promise<Planned>;
    note(ip: string | undefined, planned: Planned, verdict: string | undefined): Promise<void>;
    /** What a claim comes to when the SDK withheld the agent that its lookup was to carry. */
    withheld(ip: string | undefined, planned: Planned, claim: Claim): Promise<Claim>;
}

interface Seen {
    agents: string[];
    /** Those of `agents` that the API judged to be no forgery. */
    honest: string[];
    spoofed: boolean;
}

const NOTHING: Seen = { agents: [], honest: [], spoofed: false };

/**
 * Only a crawler's agent rides a lookup, and one address is looked up with at most
 * {@link MAX_AGENTS_PER_ADDRESS} of them for `ttlS` seconds, an hour at least. Past that, a claim is judged
 * spoofed where one of the address's earlier ones was, or where it names a crawler that would come from a
 * published address. An agent that names its crawler past what the core reads is never sent.
 */
export function crawlerClaims(
    apiKey: string, baseUrl: string, ttlS: number, warn: (message: string) => void,
): Claims {
    const keptS = Math.max(ttlS, AGENTS_TTL_S);
    let keyTag: string | undefined;
    const keyOf = async (ip: string): Promise<Request> => {
        keyTag ??= await digest(`${baseUrl} ${apiKey}`);
        return new Request(`${baseUrl}/__agents/${encodeURIComponent(ip)}?k=${keyTag}`);
    };
    // Beside the cache, which can lose a record, and where two answers at once would write over each other's.
    const memory = new Map<string, { until: number; seen: Seen }>();
    const recall = (ip: string, stored: Seen | undefined): Seen => {
        const own = memory.get(ip);
        if (own === undefined || own.until <= Date.now()) {
            return stored ?? NOTHING;
        }
        return {
            agents: [...new Set([...own.seen.agents, ...(stored?.agents ?? [])])],
            honest: [...new Set([...own.seen.honest, ...(stored?.honest ?? [])])],
            spoofed: own.seen.spoofed || stored?.spoofed === true,
        };
    };
    return {
        plan: async (ip, userAgent) => {
            if (userAgent === undefined || !namesCrawler(userAgent)) {
                return {};
            }
            const head = new TextDecoder().decode(new TextEncoder().encode(userAgent).subarray(0, AGENT_BYTES));
            if (!namesCrawler(head) || (namesPublished(userAgent) && !namesPublished(head))) {
                return { claim: { sent: false, spoofedBefore: false, doubted: true } };
            }
            const doubted = namesPublished(userAgent);
            if (ip === undefined) {
                return { agent: userAgent, claim: { sent: true, spoofedBefore: false, doubted: doubted } };
            }
            const tag = await digest(userAgent);
            const seen = recall(ip, await read(await keyOf(ip), warn));
            if (seen.agents.includes(tag) || seen.agents.length < MAX_AGENTS_PER_ADDRESS) {
                return { agent: userAgent, tag: tag, claim: { sent: true, spoofedBefore: seen.spoofed, doubted: doubted } };
            }
            return { claim: { sent: false, spoofedBefore: seen.spoofed, doubted: doubted } };
        },
        withheld: async (ip, planned, claim) => {
            const seen = ip === undefined ? NOTHING : recall(ip, await read(await keyOf(ip), warn));
            if (planned.tag !== undefined && seen.honest.includes(planned.tag)) {
                return { sent: false, spoofedBefore: false };
            }
            return { ...claim, sent: false, spoofedBefore: seen.spoofed };
        },
        note: async (ip, planned, verdict) => {
            if (ip === undefined || planned.tag === undefined) {
                return;
            }
            const key = await keyOf(ip);
            const stored = await read(key, warn);
            const seen = recall(ip, stored);
            const next: Seen = {
                agents: [...new Set([...seen.agents, planned.tag])],
                honest: verdict === undefined || verdict === 'spoofed' ? seen.honest : [...new Set([...seen.honest, planned.tag])],
                spoofed: seen.spoofed || verdict === 'spoofed',
            };
            if (memory.size >= REMEMBERED && !memory.has(ip)) {
                memory.clear();
            }
            memory.set(ip, { until: Date.now() + keptS * 1000, seen: next });
            // One the cache could not read is never written over, and one it holds already is left as it is.
            if (stored === undefined || (stored.spoofed === next.spoofed && stored.agents.length === next.agents.length
                && stored.honest.length === next.honest.length)) {
                return;
            }
            await caches.default.put(key, new Response(JSON.stringify(next), {
                headers: { 'Content-Type': 'application/json', 'Cache-Control': `max-age=${keptS}` },
            }));
        },
    };
}

function strings(list: unknown): string[] {
    return Array.isArray(list) ? list.filter((one) => typeof one === 'string') : [];
}

// Undefined when the cache failed, which says nothing of the address: a record is never written over one unread.
async function read(key: Request, warn: (message: string) => void): Promise<Seen | undefined> {
    let hit: Response | undefined;
    try {
        hit = await caches.default.match(key);
    } catch (err) {
        warn(`could not read the data center's cache: ${String(err)}`);
        return undefined;
    }
    if (hit === undefined) {
        return NOTHING;
    }
    try {
        const seen = await hit.json<Partial<Seen>>();
        return {
            agents: strings(seen.agents),
            honest: strings(seen.honest),
            spoofed: seen.spoofed === true,
        };
    } catch {
        return NOTHING;
    }
}
