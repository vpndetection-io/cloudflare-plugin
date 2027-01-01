# [<img src="https://s3.vpndetection.io/vpndetection-public/brand/mark.svg" alt="VPNDetection" height="28"/>](https://vpndetection.io/?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin) VPNDetection Cloudflare Worker

[![release](https://img.shields.io/github/v/release/vpndetection-io/cloudflare-plugin)](CHANGELOG.md)
[![license](https://img.shields.io/github/license/vpndetection-io/cloudflare-plugin)](LICENSE)

Stop VPN, proxy and Tor visitors at Cloudflare's edge, on any plan: a Worker that refuses, challenges or marks them before your site sees them. It asks the [VPNDetection](https://vpndetection.io/?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin) API about each new visitor and works in front of any site whose traffic Cloudflare proxies, whatever the site runs on.

![A visitor on a VPN is refused at example.com by the Worker, then gets in once the VPN is off](https://raw.githubusercontent.com/vpndetection-io/cloudflare-plugin/main/assets/demo.gif)

## Getting Started

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/vpndetection-io/cloudflare-plugin)

1. [Sign up](https://app.vpndetection.io/auth/signup?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin) and copy your key from the console. It's free, without a card, and enough to recognize VPNs, Tor and privacy relays.
2. Click the button above. You end up with a copy of this repository on your own GitHub or GitLab account and a Worker named `vpndetection`, and on the way Cloudflare asks for the key.
3. Open the `workers.dev` address that the deploy shows. The page there tells you whether the key works and what would happen to you.
4. Give the Worker a route, since it does nothing without one. That's in the Cloudflare dashboard, under **Workers & Pages** > **vpndetection** > **Settings** > **Domains & Routes** > **Add** > **Route**, where you choose your zone and type `example.com/*` with your own domain. Subdomains need a second one, `*.example.com/*`. Only a DNS record with the orange cloud sends its traffic through a Worker.
5. Set each route to **Fail open**. The Workers free plan has a [daily limit on requests](https://developers.cloudflare.com/workers/platform/limits/), and past it Cloudflare shows visitors an error page in place of your site unless the route says otherwise.

The Worker now refuses VPNs and Tor with a `403` and lets everybody else by. A browser gets a short page that names the reason, anything else gets JSON, and each refusal leaves a line in the Worker's **Logs**:

```json
{"vpndetection":"block","ip":"149.102.224.43","signals":["vpn"],"path":"/"}
```

## Ask visitors instead of refusing them

Plenty of people read a site through a VPN and mean nothing by it. With `ACTION` on `challenge` they see a Turnstile check, and once they pass it that browser gets in from the same address for 24 hours, while a script stays outside.

1. Make a Turnstile widget for your site's hostname, under **Turnstile** > **Add widget**. The **Managed** mode is the one to use here.
2. Under [Settings](#settings), put the widget's site key in `TURNSTILE_SITE_KEY` and its secret key in the secret `TURNSTILE_SECRET_KEY`.
3. Set `ACTION` to `challenge` last. While either key is missing, the Worker checks nobody.

Only a page load can show the check. An API call or a form sent before it gets a `403`, so a phone app that shares the domain needs its paths in `ALLOW_PATHS`. A browser's CORS preflight goes to your site unchecked, and the answer comes back without its body. The pass also ends at the hostname. If your pages load images from `static.example.com` and that is on a route too, give it a route of its own with no Worker.

## Let your site decide

Each checked request reaches your site with an `X-VPNDetection` header, in JSON. Shortened, it looks like this:

```json
{"ip":"149.102.224.43","matched":true,"signals":["vpn"],"result":{"is_vpn":true,"is_relay":false,"location":{"country":"US"}}}
```

`matched` says whether the visitor fits `BLOCK`, and `signals` on what. `result` is the [API's answer](https://docs.vpndetection.io/api?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin). Beside them there can be `challenge` (`passed`), `exempt` (`verified-bot`, a crawler that was let through) and `error`, the reason a lookup failed. So a shop can run with `ACTION` on `log`, bother nobody who is browsing, and look twice at an order:

```python
import json
from flask import Flask, request

app = Flask(__name__)

def order_decision():
    visitor = json.loads(request.headers.get("X-VPNDetection", "{}")).get("result")
    if not visitor or visitor.get("is_relay"):
        return "allow"
    if visitor.get("is_tor") or visitor.get("is_vpn"):
        return "hold"  # a person looks before it ships
    return "allow"

@app.post("/orders")
def place_order():
    return {"status": order_decision()}
```

The Worker deletes any copy of the header that a visitor sends, on an allowed path as well. A request that never passes the Worker keeps its copy, so let your server take connections from Cloudflare alone. Past the daily limit a **Fail open** route skips the Worker too, and then anybody can write that header. So use it to look twice at somebody, never as the reason to let them in.

## Choose what it acts on

`BLOCK` takes any of these, separated by commas:

| Signal | Who comes from there | Your key |
| --- | --- | --- |
| `vpn` | people on a VPN service, and on VPN servers somebody runs for themselves | any |
| `tor` | people on Tor | any |
| `relay` | iPhone users with iCloud Private Relay, offices behind a company gateway | any |
| `hosting` | servers: scripts and bots, but also webhooks and uptime monitors | a paid plan |
| `pubproxy` | whoever uses an open proxy | a paid plan that includes it |
| `resproxy` | whoever rents a home connection as a proxy, and the home's own people | a paid plan that includes it |
| `mobproxy` | the same with a phone's connection, whose address many phones share | a paid plan that includes it |
| `dcproxy` | proxies that run in a datacenter | a paid plan that includes it |
| `ispproxy` | proxies that run in a datacenter on an internet provider's addresses, so they look like homes | a paid plan that includes it |
| `smtp` | addresses with a mail server on them, which homes and phones hardly ever have | a paid plan that includes it |
| `spoofed` | a client that claims to be Googlebot, or another crawler, from an address that crawler doesn't use | a paid plan that includes it |

[Pricing](https://vpndetection.io/pricing?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin) says which paid plan answers what. A signal your key doesn't answer never matches, and the Worker's log says so. Before you add one to `vpn` and `tor`, look at whom else it catches:

- **The proxy signals catch people on phones too.** One phone in a proxy network marks an address that thousands share, so use `challenge` when you name one. iPhone users on [iCloud Private Relay](https://docs.vpndetection.io/guides/relays?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin) aren't caught by a proxy signal or by `hosting`. For them only `relay` counts.
- **`hosting` can stop your payment provider.** Its webhooks come from a server, so name their folder in `ALLOW_PATHS`, such as `/webhooks/`.
- **`hosting` can stop AI crawlers.** Google, Bing, Apple and DuckDuckGo publish their crawlers' addresses, and the Worker lets those by whatever they matched. Any other crawler passes when its owner vouches for the address, which only an answer with the `bot` object says. If your key's answers have `is_hosting` and no `bot`, [nobody looked](https://docs.vpndetection.io/get-started/plans-and-fields?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin#a-missing-field-is-not-false).

For `spoofed` the lookup carries the visitor's `User-Agent`, but only one that names a crawler. Four of those an hour are tried for an address, and after that one more claim is refused if an earlier one was forged. Past those four, a `User-Agent` that says Googlebot, Bingbot, Applebot or DuckDuckBot is refused from any address their owners don't publish. So is one that names any crawler after its first 1,024 characters, whatever it says before.

## Settings

Nothing here has to be set. Add what you want to change under **Workers & Pages** > **vpndetection** > **Settings** > **Variables and Secrets**, as type **Text**, and later deploys keep it. You can also write it under `vars` in your copy's `wrangler.jsonc` and push. If you name `routes` in that file, each deploy sets exactly those, and drops any you added in the dashboard.

| Variable | Default | What it does |
| --- | --- | --- |
| `BLOCK` | `vpn,tor` | the signals to act on |
| `ACTION` | `block` | `block` refuses, `challenge` asks for the Turnstile check, `log` lets the visitor in and records the match |
| `ALLOW_PATHS` | | path prefixes to skip, such as `/webhooks/, /robots.txt` |
| `ALLOW_IPS` | | addresses and ranges that are never checked, such as `203.0.113.7, 2001:db8::/32` |
| `BLOCK_MESSAGE` | | your own sentence for a refused visitor |
| `PROXY_MIN_HITS` | `1` | the sightings in a proxy pool that `resproxy`, `mobproxy` and `dcproxy` wait for. Above 1 it needs a key that answers each proxy's details, or they never match |
| `TURNSTILE_SITE_KEY` | | the widget's site key |
| `FORWARD` | `true` | whether your site gets the answer in a header |
| `FAIL_CLOSED` | `false` | `true` treats everybody the Worker couldn't look up as a match, so `ACTION` decides what they get |
| `TIMEOUT_MS` | `2500` | the longest a lookup may hold up a request |
| `CACHE_TTL` | `3600` | how many seconds an answer is kept |

The key is the secret `VPNDETECTION_API_KEY`. Change it in the same place, or with `npx wrangler secret put VPNDETECTION_API_KEY`.

## Costs and failures

Each visitor costs you one lookup an hour, and one more in every other Cloudflare data center they reach you through. All that a page loads shares its answer, unless you set `CACHE_TTL` to `0`. Images and scripts are checked like pages, since many apps answer `/login/x.css` with the login page, and the only request that goes by unchecked is the `OPTIONS` one a browser sends ahead of a call to another site. Every request also counts against your Workers plan. To save those, give a folder such as `example.com/assets/*` a route with no Worker, and the more specific route wins.

`ALLOW_PATHS` looks at the path as it was sent, so `/webhooks/..%2Fadmin` is checked although it starts with an allowed prefix, and `/webhooks/group%2Fproject` isn't.

If a request carries `X-Original-URL`, `X-Rewrite-URL`, `X-Script-Name`, `SCRIPT_NAME` or `PATH_INFO`, your server may serve a different page. In that case `ALLOW_PATHS` doesn't skip the check. An address in `ALLOW_IPS` still goes through.

When there is no answer, the visitor gets in. With `FAIL_CLOSED` they meet your `ACTION` instead, so `challenge` asks everybody for the check while an outage lasts, and `block` turns everybody away. What you see of it depends on the reason:

| What happened | Where it shows |
| --- | --- |
| Your organization's [quota](https://docs.vpndetection.io/api/rate-limits?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin#past-your-quota) is used | an error in the log once a minute, `quota_exceeded` in the header, and the `workers.dev` page |
| The key was refused | an error in the log once a minute, `unauthorized` or `forbidden` in the header, and the `workers.dev` page. A key limited to certain source addresses is refused too, since a Worker has no fixed one to put on its list |
| No answer in time | a warning in the log once a minute, and `network` in the header. The visitor isn't looked up again for ten seconds, so a page full of images doesn't wait for each one |
| A setting is misspelled | the log and the `workers.dev` page name it, and nobody is checked until you correct it |

## What it sends

Each lookup takes your key and the visitor's address to `https://api.vpndetection.io`, and a crawler's `User-Agent` while `BLOCK` names `spoofed`. With `challenge`, Cloudflare's Turnstile gets the visitor's address and the token from the check. The rest of the request goes to your site alone.

## Updating

The button made your copy without this repository's history. So the first update has to tell git which release you started from:

```bash
git remote add upstream https://github.com/vpndetection-io/cloudflare-plugin.git
git fetch upstream
git merge -s ours --allow-unrelated-histories -m "Track vpndetection-io/cloudflare-plugin" "v$(node -p "require('./package.json').version")"
git merge --no-edit upstream/main
git push
```

From then on it takes `git fetch upstream`, `git merge --no-edit upstream/main` and `git push`. Your own changes stay.

## Deploying without the button

```bash
git clone https://github.com/vpndetection-io/cloudflare-plugin.git vpndetection-cloudflare
cd vpndetection-cloudflare
npm install
npx wrangler secret put VPNDETECTION_API_KEY
npx wrangler deploy
```

The route is still yours to add, as in steps 4 and 5 or under `routes` in `wrangler.jsonc`. `npm run dev` serves the Worker on your machine, with the same page as `workers.dev`, and `npm test` runs its tests in Cloudflare's runtime.

## Other Libraries

There are official VPNDetection client libraries available for many languages including PHP, Python, Go, Java, Ruby, and many popular frameworks such as Django, Rails, and Laravel. See our GitHub at https://github.com/vpndetection-io for more.

## About VPNDetection

VPN Detection API: Accurate anonymity detection identifying VPNs, residential proxies, hosting servers, Tor nodes, CDNs, relays and more.

[<picture><source media="(prefers-color-scheme: dark)" srcset="https://s3.vpndetection.io/vpndetection-public/brand/logo-dark.svg"><img src="https://s3.vpndetection.io/vpndetection-public/brand/logo.svg" alt="VPNDetection" height="40"/></picture>](https://vpndetection.io/?utm_source=readme&utm_medium=referral&utm_campaign=cloudflare-plugin)

## License

This project is licensed under the [MIT License](LICENSE).
