# [<img src="https://s3.vpndetection.io/vpndetection-public/brand/mark.svg" alt="VPNDetection" height="28"/>](https://vpndetection.io/?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin) VPNDetection Cloudflare Worker

[![release](https://img.shields.io/github/v/release/vpndetection-io/cloudflare-plugin)](CHANGELOG.md)
[![license](https://img.shields.io/github/license/vpndetection-io/cloudflare-plugin)](LICENSE)

The official [VPNDetection](https://vpndetection.io/?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin) Worker for Cloudflare blocks VPNs, proxies and Tor at Cloudflare's edge, on any plan, before a request reaches your site.

Cloudflare's own lists of VPN and anonymizer addresses come with its Enterprise plan alone. This Worker checks each visitor's address with the VPNDetection API on the Free, Pro and Business plans too, and blocks the request, asks for a Turnstile check, or passes it on marked. It works in front of any site behind Cloudflare, whatever runs it.

![The Worker deployed with the Deploy to Cloudflare button and routed in front of example.com, then a visitor on a VPN refused and let in once it's off](https://raw.githubusercontent.com/vpndetection-io/cloudflare-plugin/main/assets/demo.gif)

## Getting Started

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/vpndetection-io/cloudflare-plugin)

1. Create an API key in the [VPNDetection console](https://app.vpndetection.io/?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin). An account is free, and so is the plan it starts on.
2. Click **Deploy to Cloudflare** above. Cloudflare copies this repository into your GitHub or GitLab account, asks for your API key, and deploys the Worker.
3. Open the Worker's `workers.dev` address, which the deploy shows. The page there says whether your key works and what the Worker makes of your own connection.
4. Put the Worker in front of your site. In the Cloudflare dashboard, open **Workers & Pages**, select **vpndetection**, then **Settings** > **Domains & Routes** > **Add** > **Route**. Pick your zone, enter `example.com/*` with your own domain, and select **Add route**; a site on subdomains too takes a second route, `*.example.com/*`. The Worker sees only traffic whose DNS record is proxied through Cloudflare, the orange cloud.
5. Set each route to **Fail open**, so your site still loads as if the Worker weren't there if your account ever runs past the Workers free plan's 100,000 requests a day.

From then on every visitor to that route is checked. Out of the box the Worker refuses VPNs and Tor and lets everyone else through.

## Settings

Every setting has a default, so the deploy asks only for your API key. To change one, add it as a variable of type **Text** under **Workers & Pages** > **vpndetection** > **Settings** > **Variables and Secrets**. `wrangler.jsonc` sets `keep_vars`, so later deploys from your copy keep it. You can also set it under `vars` in `wrangler.jsonc` in your copy of the repository and push, since Cloudflare deploys every push. For routes: while `wrangler.jsonc` names no `routes`, a deploy leaves the ones you added in the dashboard as they are, and once it names some, each deploy sets exactly those.

| Variable | Default | What it does |
| --- | --- | --- |
| `BLOCK` | `vpn,tor` | What the Worker acts on, from the signals below, comma-separated |
| `ACTION` | `block` | `block` refuses a visitor who matches, `challenge` asks them for a Turnstile check, and `log` lets them through marked |
| `PROXY_MIN_HITS` | `1` | How many times an address must have been seen in a residential, mobile or datacenter proxy pool before those signals count |
| `ALLOW_IPS` | | Addresses and ranges never checked, such as `203.0.113.7, 2001:db8::/32` |
| `ALLOW_PATHS` | | Path prefixes never checked, such as `/webhooks/, /assets/, /robots.txt` |
| `BLOCK_MESSAGE` | | The sentence a refused visitor reads, in place of one naming what was found |
| `TURNSTILE_SITE_KEY` | | Your Turnstile widget's site key, for `challenge` |
| `FAIL_CLOSED` | `false` | `true` refuses visitors while a lookup fails, as when the API can't be reached or your organization's lookups with every field are used |
| `FORWARD` | `true` | Whether each answer reaches your site in the `X-VPNDetection` header |
| `TIMEOUT_MS` | `2500` | How long a lookup may hold a request before the Worker gives up on it |
| `CACHE_TTL` | `3600` | How long an answer is kept, in seconds |

Your API key is the secret `VPNDETECTION_API_KEY`. The deploy asks for it, and you can change it under **Settings** > **Variables and Secrets** in the dashboard, or with `npx wrangler secret put VPNDETECTION_API_KEY`.

## Signals

| Signal | Matches | Plan |
| --- | --- | --- |
| `vpn` | Commercial and self-hosted VPN servers | Every plan |
| `tor` | Tor nodes | Every plan |
| `relay` | iCloud Private Relay and company web gateways, mostly ordinary people | Every plan |
| `hosting` | Servers at hosting and cloud providers, where bots and scripts run | A paid plan |
| `pubproxy` | Open proxies anyone can connect through | A paid plan |
| `resproxy` | Home connections rented out as proxies | A paid plan |
| `mobproxy` | Phone connections rented out as proxies, whose addresses carriers share with ordinary customers | A paid plan |
| `dcproxy` | Proxies running in datacenters | A paid plan |
| `ispproxy` | Proxies running in datacenters on address space an internet service provider registers or announces, which look like home connections to a lookup that reads only the network | A paid plan |
| `smtp` | Addresses that run a mail server, which home and mobile connections can't | A paid plan |
| `spoofed` | A client whose `User-Agent` names a crawler, such as Googlebot, from an address that crawler doesn't use | A paid plan |

A free key, on the [free plan](https://vpndetection.io/pricing?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin), answers `vpn`, `tor` and `relay` on your organization's quota, and never the signals the table lists under a paid plan. Past the quota the API refuses each lookup until the quota resets, and the Worker counts it as failed, as [Costs and failures](#costs-and-failures) says. A privacy relay is judged as a relay alone, even where it runs on a hosting network.

**Search engines' crawlers are never refused.** On a paid plan, an address whose bot operator vouches for it, such as Googlebot's, passes whatever it matched.

**`spoofed` catches a forged crawler**, a scraper that calls itself Googlebot to get past rules that let crawlers in. It's off unless `BLOCK` names it. While it's on, a lookup also sends the visitor's `User-Agent` when it names a crawler, never a browser's. An address is looked up with at most four crawler agents an hour, or while its answers are cached when `CACHE_TTL` is longer, and a crawler it claims past those is judged spoofed if one before it was.

## Challenge instead of block

A Turnstile check lets a person on a VPN in after proving they're a person, and stops scripts.

1. In the Cloudflare dashboard, open **Turnstile** > **Add widget**, name it, add your site's hostname, and keep the **Managed** mode.
2. Set `TURNSTILE_SITE_KEY` to the widget's site key and `ACTION` to `challenge`, as [Settings](#settings) says.
3. Add the widget's secret key as the secret `TURNSTILE_SECRET_KEY`, under **Settings** > **Variables and Secrets** or with `npx wrangler secret put TURNSTILE_SECRET_KEY`.

A visitor who matches then sees the check. Passing it sets a cookie that lets that visitor's address through for 24 hours. A request that isn't a page load, such as an API call, is refused with `403` until then.

The pass holds on the hostname where the visitor got it. If your pages load files from another hostname that's on a route too, such as `static.example.com`, those are refused, so add a route for that hostname with no Worker.

## The answer at your site

With `FORWARD` on, every request the Worker checks reaches your site with the answer in the `X-VPNDetection` header, as JSON. The Worker deletes any copy of the header a visitor sends, so your site can trust it.

```json
{"ip":"185.65.134.1","matched":true,"signals":["vpn"],"result":{"ip":"185.65.134.1","is_vpn":true,"vpn":{"provider_name":"Mullvad"}}}
```

`matched` says whether the visitor matched `BLOCK`, which with `ACTION` set to `log` is all that happened. `signals` names what matched, `challenge` is `passed` once the visitor passed the Turnstile check, `exempt` is `verified-bot` for a crawler let through, `error` says why a lookup failed, and `result` is the API's answer as served. A request the Worker didn't check, such as one to an allowed path, carries no header.

```php
$lookup = json_decode($_SERVER['HTTP_X_VPNDETECTION'] ?? 'null', true);
if ($lookup && $lookup['matched']) {
    // flag the order for review
}
```

## Costs and failures

The Worker looks each address up at most once an hour in each Cloudflare data center, and every copy of the Worker there shares the answer. `OPTIONS` requests are passed on without a lookup. Images, scripts and stylesheets are checked like any page, since many apps answer a path such as `/login/x.css` with the page itself, and they use the answer the page's own lookup got while it's kept. With `CACHE_TTL` at `0`, each file is a lookup of its own. To leave a folder of files unchecked, name it in `ALLOW_PATHS`.

A path under `ALLOW_PATHS` is still checked when a server could read it as another one, as `/webhooks/..%2Fadmin` can be read as `/admin`.

Every request on the route counts against your Workers plan. To keep a path off the Worker altogether, such as `example.com/assets/*`, add a route for it with no Worker: the most specific route wins.

If the API doesn't answer within `TIMEOUT_MS`, or answers with an error, the visitor is let through and the header says why, unless `FAIL_CLOSED` is `true`. Once your organization's quota is used, the API refuses each lookup until the quota resets, and the Worker treats each refusal as failed too: the header's `error` is `quota_exceeded`, the Worker logs it at error level once a minute, and the page at its `workers.dev` address says so. A setting that's wrong stops the Worker checking anyone until it's fixed, and the page at its `workers.dev` address names the setting. Each refusal, challenge and logged match is a line in the Worker's logs, under **Workers & Pages** > **vpndetection** > **Logs**.

## Updating

Your copy of the repository doesn't follow this one, and shares none of its history. The first time you take a newer release, mark the release your copy was made from, then merge and push:

```bash
git remote add upstream https://github.com/vpndetection-io/cloudflare-plugin.git
git fetch upstream
git merge -s ours --allow-unrelated-histories -m "Track vpndetection-io/cloudflare-plugin" "v$(node -p "require('./package.json').version")"
git merge --no-edit upstream/main
git push
```

After that, `git fetch upstream`, `git merge --no-edit upstream/main` and `git push` take each release. Your Worker's name and anything you changed stay as they are.

## Deploying without the button

```bash
git clone https://github.com/vpndetection-io/cloudflare-plugin.git vpndetection-cloudflare
cd vpndetection-cloudflare
npm install
npx wrangler secret put VPNDETECTION_API_KEY
npx wrangler deploy
```

Then add the route as in steps 4 and 5, or uncomment `routes` in `wrangler.jsonc` before you deploy. `npm test` runs the Worker in Cloudflare's own runtime, and `npm run dev` serves it locally, where it shows the same page as on `workers.dev`.

## What it sends

The Worker calls the VPNDetection API at `https://api.vpndetection.io` with your API key and the visitor's IP address, at most once an hour per address in each Cloudflare data center. With `BLOCK` naming `spoofed`, it sends the visitor's `User-Agent` too when it names a crawler, for up to four such agents an hour per address. With `ACTION` set to `challenge`, it sends a Turnstile token and the visitor's address to Cloudflare's Turnstile service when a visitor submits the check.

## Other Libraries

There are official VPNDetection client libraries available for many languages including PHP, Python, Go, Java, Ruby, and many popular frameworks such as Django, Rails, and Laravel. See our GitHub at https://github.com/vpndetection-io for more.

## About VPNDetection

VPN Detection API: Accurate anonymity detection identifying VPNs, residential proxies, hosting servers, Tor nodes, CDNs, relays and more.

[<picture><source media="(prefers-color-scheme: dark)" srcset="https://s3.vpndetection.io/vpndetection-public/brand/logo-dark.svg"><img src="https://s3.vpndetection.io/vpndetection-public/brand/logo.svg" alt="VPNDetection" height="40"/></picture>](https://vpndetection.io/?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin)

## License

This project is licensed under the [MIT License](LICENSE).
