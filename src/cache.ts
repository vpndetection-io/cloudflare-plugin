import { waitUntil } from 'cloudflare:workers';

// An answer marked so stays a minute at most, as the SDK's own cache keeps it: the plan behind it can change.
const SHORT_LIFE_S = 60;

// A lookup's path is the address alone, an IPv6 one's colons escaped.
const LOOKUP_PATH = /^\/(?:[0-9A-Fa-f:.]|%3A)+$/i;

/**
 * A `fetch` for the SDK client that keeps each lookup's answer in the data center's cache, which every
 * copy of the Worker there shares, for `ttlS` seconds. The client's own cache sits in front of it and
 * holds one copy's answers, sharing one request among concurrent misses for an address. Keyed by the
 * API key too, so two Workers on one zone with different keys never share an answer. A cache that fails is
 * said through `warn`, and costs a lookup its answer's keeping, never the lookup.
 */
export function edgeCachedFetch(apiKey: string, ttlS: number, warn: (message: string) => void): typeof fetch {
    let keyTag: string | undefined;
    return async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        if (ttlS === 0 || request.method !== 'GET' || !LOOKUP_PATH.test(url.pathname)) {
            return fetch(request);
        }
        keyTag ??= await digest(`${url.origin} ${apiKey}`);
        url.searchParams.set('k', keyTag);
        const cacheKey = new Request(url.toString());
        try {
            const hit = await caches.default.match(cacheKey);
            if (hit !== undefined) {
                return hit;
            }
        } catch (err) {
            warn(`could not read the data center's cache: ${String(err)}`);
        }
        const response = await fetch(request);
        if (response.status !== 200) {
            return response;
        }
        const body = await response.text();
        const lifeS = lifeSeconds(body, ttlS);
        if (lifeS !== undefined) {
            const headers = new Headers(response.headers);
            headers.set('Cache-Control', `max-age=${lifeS}`);
            headers.delete('Set-Cookie');
            waitUntil(keep(cacheKey, new Response(body, { status: 200, headers: headers }), warn));
        }
        return new Response(body, { status: 200, headers: response.headers });
    };
}

async function keep(key: Request, response: Response, warn: (message: string) => void): Promise<void> {
    try {
        await caches.default.put(key, response);
    } catch (err) {
        warn(`could not keep an answer in the data center's cache: ${String(err)}`);
    }
}

// A body without what every lookup answers is some proxy's or error page's: kept, it would answer every visit from that
// address.
function lifeSeconds(body: string, ttlS: number): number | undefined {
    let answer: unknown;
    try {
        answer = JSON.parse(body);
    } catch {
        return undefined;
    }
    if (typeof answer !== 'object' || answer === null || !('ip' in answer) || !('is_bogon' in answer)) {
        return undefined;
    }
    return 'cap_reached' in answer && answer.cap_reached === true ? Math.min(ttlS, SHORT_LIFE_S) : ttlS;
}

export async function digest(text: string): Promise<string> {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(bytes).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
