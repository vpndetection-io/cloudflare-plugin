import type { Result } from 'vpndetection';
import { matchesCondition, missingMembers, type BlockCondition, type Lookup } from 'vpndetection/middleware';
import * as z from 'zod/mini';

import { isSearchCrawler, type Settings, type Signal } from './config.js';

/** What the rules made of one request's lookup. */
export interface Verdict {
    /** Whether the visitor matched what the Worker acts on. */
    matched: boolean;
    /** The signals that matched, or `unavailable` when the lookup failed and the Worker fails closed. */
    signals: string[];
    /** Why a visitor that would have matched was let through. */
    exempt?: 'verified-bot';
}

/** A crawler named by the visitor's `User-Agent`, while `BLOCK` names `spoofed`. */
export interface Claim {
    /** Whether the lookup carried the agent, and so its verdict. */
    sent: boolean;
    /** Whether a claim the address was looked up with earlier read spoofed. */
    spoofedBefore: boolean;
    /** Whether an address that nothing vouches for is reason enough to call the claim forged, where its agent wasn't sent. */
    doubted?: boolean;
    /** Whether the agent names a crawler past the part the API judged, which a verdict that isn't spoofed doesn't clear. */
    hidden?: boolean;
}

// Read off the answer as served: the SDK names a member only once it is re-pinned to a spec that has it.
const botAnswer = z.object({
    bot: z.nullish(z.object({ verified: z.optional(z.boolean()) })),
});

/**
 * Judge one lookup against the settings. A verified bot, one whose operator vouches for the address, is
 * never refused for what the address is: search engines' crawlers run on hosting networks. The answer says
 * which address is vouched for on some plans only, so the search engines' own lists do too. `spoofed`, a
 * visitor whose `User-Agent` names a crawler that the address does not bear out, is judged from `claim`
 * and is never spared so.
 */
export function judge(
    lookup: Lookup, settings: Settings, warn: (message: string) => void, claim?: Claim,
): Verdict {
    const result = lookup.result;
    if (result === undefined) {
        return settings.failClosed
            ? { matched: true, signals: ['unavailable'] }
            : { matched: false, signals: [] };
    }
    const bot = botAnswer.safeParse(result.raw);
    const vouched = bot.success && bot.data.bot?.verified === true;
    // Read only where it decides something, since the search engines' lists are long.
    const published = (): boolean => lookup.ip !== undefined && isSearchCrawler(lookup.ip);
    // The plans that answer `bot` are those with a verdict on an agent, so on any other a claim that wasn't sent stays unknown.
    const doubtful = (): boolean => bot.success && (bot.data.bot ?? undefined) !== undefined && !published();
    const signals: string[] = [];
    for (const signal of settings.block) {
        if (signal === 'spoofed') {
            if (spoofed(result, claim, vouched, doubtful, warn)) {
                signals.push(signal);
            }
            continue;
        }
        const term = termFor(signal, result, settings.proxyMinHits);
        if (term === null) {
            continue;
        }
        const gaps = missingMembers(term, result);
        if (gaps.length > 0) {
            warn(`BLOCK names ${signal}, which your plan does not answer (${gaps.join(', ')}), `
                + 'so it never matches');
            continue;
        }
        if (matchesCondition(term, result)) {
            signals.push(signal);
        }
    }
    const verified = vouched || result.userAgent?.verdict === 'verified';
    if (signals.length > 0 && (verified || published())) {
        const left = signals.filter((signal) => signal === 'spoofed');
        return left.length > 0
            ? { matched: true, signals: left }
            : { matched: false, signals: [], exempt: 'verified-bot' };
    }
    return { matched: signals.length > 0, signals: signals };
}

// Whether the crawler claimed is one this address does not bear out. A verdict comes with a full answer; a
// bogon is answered locally, with none. A vouched-for address never inherits an earlier one, and a `doubted` claim that
// wasn't sent, or a `hidden` one that was, is believed of no address that is `doubtful`.
function spoofed(
    result: Result, claim: Claim | undefined, vouched: boolean, doubtful: () => boolean, warn: (message: string) => void,
): boolean {
    if (claim === undefined || result.isBogon === true) {
        return false;
    }
    if (!claim.sent) {
        return (claim.spoofedBefore || (claim.doubted === true && doubtful())) && !vouched;
    }
    if (result.userAgent === undefined) {
        warn('BLOCK names spoofed, which your plan does not answer (user_agent), so it never matches');
        return false;
    }
    return result.userAgent.verdict === 'spoofed' || (claim.hidden === true && doubtful() && !vouched);
}

// Many addresses of iCloud Private Relay and company gateways are on hosting networks or seen in proxy pools as well, so
// neither counts against a relay: `relay` alone says what becomes of its people.
const NOT_FOR_RELAYS: ReadonlySet<Signal> = new Set(['hosting', 'pubproxy', 'resproxy', 'mobproxy', 'dcproxy', 'ispproxy']);

/**
 * One signal's condition for this answer, or null where it cannot apply. Hosting is a paid answer's
 * `is_hosting` alone: the free plan answers neither it nor the network's type.
 */
function termFor(signal: Signal, result: Result, minHits: number): BlockCondition | null {
    if (result.isRelay === true && NOT_FOR_RELAYS.has(signal)) {
        return null;
    }
    switch (signal) {
    case 'vpn':
        return { isVpn: true };
    case 'tor':
        return { isTor: true };
    case 'relay':
        return { isRelay: true };
    case 'pubproxy':
        return { isPubproxy: true };
    case 'smtp':
        return { isSmtp: true };
    case 'resproxy':
        return minHits > 1 ? { isResproxy: true, resproxy: { hits: { gte: minHits } } } : { isResproxy: true };
    case 'mobproxy':
        return minHits > 1 ? { isMobproxy: true, mobproxy: { hits: { gte: minHits } } } : { isMobproxy: true };
    case 'dcproxy':
        return minHits > 1 ? { isDcproxy: true, dcproxy: { hits: { gte: minHits } } } : { isDcproxy: true };
    case 'ispproxy':
        return { isIspproxy: true };
    case 'hosting':
        return { isHosting: true };
    case 'spoofed':
        return null;
    }
}
