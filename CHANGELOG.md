# Changelog

What each release changed for you, newest first. Each line is a commit's summary, linked to its full description and diff.

## 1.5.18 - 2027-01-02

### Fixes

- Check visitors who ask for `/assets/img%c0%ae%c0%ae%00x` when `ALLOW_PATHS` names `/assets`. Some older servers read that as the folder above, and it skipped the check, as it did with full-width dots. ([`415196c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/415196c2d0044a2284145dc22761d51b62fcdb4f))
- Go on refusing a forged crawler after another copy of the Worker has forgotten it, and let one that is known to be honest back in where its address sent others since ([`50adaa7`](https://github.com/vpndetection-io/cloudflare-plugin/commit/50adaa7e52063be57dc988784f25687d079d7029))

## 1.5.17 - 2027-01-02

### Fixes

- Check visitors who ask for `/assets../admin` when `ALLOW_PATHS` names `/assets`. A server that maps the path to a folder can open the one above it. A folder name further down that ends in two dots counts too, and so do more ways to end a path early, such as `/files/.%00x`. ([`42b4c5f`](https://github.com/vpndetection-io/cloudflare-plugin/commit/42b4c5fbf1b67eccc761b2a6fdcc923549d865b3)) ([`d95b34f`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d95b34fbe846f292c28cd529a7a3e25ded6e23e1))
- Let an honest crawler back in where its address had also sent a forged one. Another copy of the Worker could go on refusing it for up to an hour. ([`fc9f108`](https://github.com/vpndetection-io/cloudflare-plugin/commit/fc9f108bca1d61006e9133ce5f3fa6faa99f61d7))

## 1.5.16 - 2027-01-01

### Fixes

- Check visitors on a path in `ALLOW_PATHS` when the request carries `X-Script-Name`, `SCRIPT_NAME` or `PATH_INFO`, which can send your site to another page. More ways to write a path that leaves an allowed folder are checked too. ([`c827aa1`](https://github.com/vpndetection-io/cloudflare-plugin/commit/c827aa185db0f525330c7ee2c1f7982c9686a569))

## 1.5.15 - 2026-12-31

### Fixes

- Check visitors even on a path in `ALLOW_PATHS` when `X-Original-URL` or `X-Rewrite-URL` can send them to another page. The check also covers more ways to write a path that can leave the allowed folder ([`50638ad`](https://github.com/vpndetection-io/cloudflare-plugin/commit/50638ad43f13379f57143a17e2fc9b96b38b913e)). ([`eab721f`](https://github.com/vpndetection-io/cloudflare-plugin/commit/eab721fa0de7ed85014daffad97abadadd70d313))

## 1.5.14 - 2026-12-31

### Fixes

- Look up one more spelling of a path that can step out of `ALLOW_PATHS`, such as `/webhooks/%E9.%E9.%FFadmin`. It was let through with no lookup, though some servers read the parent folder in it. A file name whose initials are written in KOI8-R can be looked up now too ([`9ebcb24`](https://github.com/vpndetection-io/cloudflare-plugin/commit/9ebcb24760560441511d17df10f9e100a194a945))

## 1.5.13 - 2026-12-30

### Fixes

- Look up three more spellings of a path that can step out of `ALLOW_PATHS`, such as `/webhooks/.%80.%E9admin`. They were let through with no lookup, though some servers read the parent folder in them ([`00b5821`](https://github.com/vpndetection-io/cloudflare-plugin/commit/00b58214393de32df5805a6c14d5104bbbf757fb), [`656dff8`](https://github.com/vpndetection-io/cloudflare-plugin/commit/656dff8f8e5ba50189f1ab36f0a39e60f698b6fa))
- Leave names of emoji written as `%ud83d%ude00` alone under `ALLOW_PATHS`. One such as `😀.😀.😀x.pdf` was looked up, and its visitor could be refused ([`00b5821`](https://github.com/vpndetection-io/cloudflare-plugin/commit/00b58214393de32df5805a6c14d5104bbbf757fb), [`656dff8`](https://github.com/vpndetection-io/cloudflare-plugin/commit/656dff8f8e5ba50189f1ab36f0a39e60f698b6fa))
- Take a `VPNDETECTION_BASE_URL` with an empty login, such as `https://@api.example.com`. It was refused as one with an `@` in its path ([`00b5821`](https://github.com/vpndetection-io/cloudflare-plugin/commit/00b58214393de32df5805a6c14d5104bbbf757fb), [`656dff8`](https://github.com/vpndetection-io/cloudflare-plugin/commit/656dff8f8e5ba50189f1ab36f0a39e60f698b6fa))

## 1.5.12 - 2026-12-30

### Fixes

- Take wrangler 4.177.0, which installs 34 packages fewer ([`08f8c07`](https://github.com/vpndetection-io/cloudflare-plugin/commit/08f8c07eb488535761f885c10dccba6b96d3093b))

## 1.5.11 - 2026-12-30

### Fixes

- Look up more paths that can step out of `ALLOW_PATHS`, such as `/webhooks/..%E9admin`. They were let through with no lookup, though some servers read `/admin` or its parent folder in them ([`29b0119`](https://github.com/vpndetection-io/cloudflare-plugin/commit/29b0119478da817a3c7ce97c2b1b81d2fabcf82d), [`83bff6d`](https://github.com/vpndetection-io/cloudflare-plugin/commit/83bff6d7f05051daeaa19876811344425204cf1f), [`d6c83c1`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d6c83c10374000236a66af0fc2927ffc0247f5e9))
- Leave more ordinary names alone under `ALLOW_PATHS`. One such as `. notes.txt` or `5¥. Sale.pdf` was looked up, and its visitor could be refused ([`29b0119`](https://github.com/vpndetection-io/cloudflare-plugin/commit/29b0119478da817a3c7ce97c2b1b81d2fabcf82d), [`83bff6d`](https://github.com/vpndetection-io/cloudflare-plugin/commit/83bff6d7f05051daeaa19876811344425204cf1f), [`d6c83c1`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d6c83c10374000236a66af0fc2927ffc0247f5e9))

## 1.5.10 - 2026-12-29

### Fixes

- Check more paths that can step out of `ALLOW_PATHS`, such as `/webhooks/..%ff/admin` or one with an invisible character between its dots. They were let through with no lookup, though some servers read `/admin` in them ([`33278e1`](https://github.com/vpndetection-io/cloudflare-plugin/commit/33278e16fcb30a773df5adc65d552c90595f1bc0)) ([`fe0c819`](https://github.com/vpndetection-io/cloudflare-plugin/commit/fe0c81970ca10aa1a9b0c16e8a13bd664e3bb577)) ([`d3b6da5`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d3b6da51ea4d615c8f010919b59653b726047c38))
- Name a `VPNDETECTION_BASE_URL` with an `@` in its path as a wrong setting. The vpndetection library refuses one since 6.5.1, which the last release took, and no visitor was checked ([`33278e1`](https://github.com/vpndetection-io/cloudflare-plugin/commit/33278e16fcb30a773df5adc65d552c90595f1bc0))

## 1.5.9 - 2026-12-29

### Fixes

- Take vpndetection 6.5.1, which refuses a base URL that has an `@` past its host ([`ceb20ee`](https://github.com/vpndetection-io/cloudflare-plugin/commit/ceb20ee5c062292ba58cc5330e1207677906585d))

## 1.5.8 - 2026-12-28

### Fixes

- Check a path under an `ALLOW_PATHS` prefix that spells a dot or a slash with a look-alike, such as `/webhooks/%e2%80%a5/admin` or one with full-width dots: it was let through with no lookup, though some servers read `/admin` in it ([`602e3fd`](https://github.com/vpndetection-io/cloudflare-plugin/commit/602e3fd78f04a08faf2d8a84ccfb63a4d0376a98)), ([`f1dd477`](https://github.com/vpndetection-io/cloudflare-plugin/commit/f1dd4772de293dd0eaf2ae82644bdbb569add4d7))

## 1.5.7 - 2026-12-28

### Fixes

- Check a path that steps out of `ALLOW_PATHS` with a dot or a slash spelled the way some older servers still read, such as `/webhooks/%c0%ae%c0%ae/admin` or `/webhooks/%u002e%u002e/admin`: it was let through with no lookup ([`2f6f790`](https://github.com/vpndetection-io/cloudflare-plugin/commit/2f6f7907a54ee86fcb1187d561017e19e37d841c)), ([`86c27a2`](https://github.com/vpndetection-io/cloudflare-plugin/commit/86c27a29014d7b2540875ff007417a614349d66f))
- With `spoofed` in `BLOCK`, keep what the data center's cache said about an address for the next request. With the cache slow again, a forged crawler could get in, or a genuine one be refused ([`2f6f790`](https://github.com/vpndetection-io/cloudflare-plugin/commit/2f6f7907a54ee86fcb1187d561017e19e37d841c))
- Take vpndetection 6.5.0, which recognizes five more crawlers. The answer passed to your site also says how a residential or mobile proxy address matched ([`eaaa92d`](https://github.com/vpndetection-io/cloudflare-plugin/commit/eaaa92d373c39eed04f6d8d99386c3d06c7ea61d))

## 1.5.6 - 2026-12-28

### Fixes

- Check a path that steps out of `ALLOW_PATHS` behind an encoded tab, space, NUL or `?`, such as `/webhooks/%2e%09%2e/admin`: it was let through with no lookup ([`d5948ed`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d5948ed68edf8c6e997c411ec6d52c4ec66339c7))
- Tell a visitor who couldn't be looked up, with `FAIL_CLOSED` on, to try again in a minute. They read your `BLOCK_MESSAGE`, which is for the visitors you refuse ([`d5948ed`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d5948ed68edf8c6e997c411ec6d52c4ec66339c7))
- Remember an address found forging a crawler, and a crawler found genuine, where the data center's cache is slow or stops answering ([`d5948ed`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d5948ed68edf8c6e997c411ec6d52c4ec66339c7)) ([`13e1716`](https://github.com/vpndetection-io/cloudflare-plugin/commit/13e17162c529e5627c7a2bc0de43291ff40ae6e5))
- Never show a login typed into `VPNDETECTION_BASE_URL` on the setup page ([`d5948ed`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d5948ed68edf8c6e997c411ec6d52c4ec66339c7))

## 1.5.5 - 2026-12-27

### Fixes

- Wait no longer than `TIMEOUT_MS` when Cloudflare's own cache starts an answer and never ends it ([`ac0fe8f`](https://github.com/vpndetection-io/cloudflare-plugin/commit/ac0fe8f649345221c743c6c8cf8b8576ab02cd95))
- With `spoofed` in `BLOCK`, share what one copy of the Worker learned about a crawler with the others when that cache is slow. Each of them had to find out for itself ([`ac0fe8f`](https://github.com/vpndetection-io/cloudflare-plugin/commit/ac0fe8f649345221c743c6c8cf8b8576ab02cd95)), ([`abf0c7c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/abf0c7c6a17e1522279fb03c3124153fd2b77f99))
- Take vpndetection 6.4.2: a visitor's answer is kept for its set time and no longer, and four more crawlers are known ([`21260f6`](https://github.com/vpndetection-io/cloudflare-plugin/commit/21260f65d468ebdbb85558182a5af20af53778fa))

## 1.5.4 - 2026-12-26

### Fixes

- Take vpndetection 6.4.1, which knows eight more crawlers ([`0e6163c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/0e6163c4ace3a1f54027df65c838ed00bf055a0b))

## 1.5.3 - 2026-12-26

### Fixes

- With `spoofed` in `BLOCK`, go on refusing a forged crawler's address for an hour past its last visit. After the first hour a new forged name got in ([`2e7f9f8`](https://github.com/vpndetection-io/cloudflare-plugin/commit/2e7f9f854823cd66cecd02c38da9c51a0ee395b1)), ([`290441b`](https://github.com/vpndetection-io/cloudflare-plugin/commit/290441b308dd18edcbe271192e5399fd0fcd3b05))
- Refuse an agent that another copy of the Worker has found forged since this one passed it ([`290441b`](https://github.com/vpndetection-io/cloudflare-plugin/commit/290441b308dd18edcbe271192e5399fd0fcd3b05))
- Wait no longer than `TIMEOUT_MS` when Cloudflare's own cache doesn't answer a read either ([`290441b`](https://github.com/vpndetection-io/cloudflare-plugin/commit/290441b308dd18edcbe271192e5399fd0fcd3b05))

## 1.5.2 - 2026-12-25

### Fixes

- With `spoofed` in `BLOCK`, see a crawler's name that a client hides inside a link, as in `http://x,Googlebot/2.1` ([`db8b0df`](https://github.com/vpndetection-io/cloudflare-plugin/commit/db8b0df464a247519f4351d66d1d4de645a6a0c0))
- See any crawler named after the first 1,024 characters of a `User-Agent`, whatever name comes first, and one that starts just before them ([`db8b0df`](https://github.com/vpndetection-io/cloudflare-plugin/commit/db8b0df464a247519f4351d66d1d4de645a6a0c0)), ([`b5c953a`](https://github.com/vpndetection-io/cloudflare-plugin/commit/b5c953a27c04edc8a05009feb3864584f1dfcc20))
- Stop counting a forged crawler against every new bot on its address for as long as another bot keeps visiting from there. It ends an hour after the last new one ([`db8b0df`](https://github.com/vpndetection-io/cloudflare-plugin/commit/db8b0df464a247519f4351d66d1d4de645a6a0c0)), ([`b5c953a`](https://github.com/vpndetection-io/cloudflare-plugin/commit/b5c953a27c04edc8a05009feb3864584f1dfcc20))
- Refuse an agent the API first passed and later found forged ([`db8b0df`](https://github.com/vpndetection-io/cloudflare-plugin/commit/db8b0df464a247519f4351d66d1d4de645a6a0c0))
- Wait no longer than `TIMEOUT_MS` when Cloudflare's own cache doesn't answer: a crawler's request was held open ([`db8b0df`](https://github.com/vpndetection-io/cloudflare-plugin/commit/db8b0df464a247519f4351d66d1d4de645a6a0c0))

## 1.5.1 - 2026-12-25

### Fixes

- With `spoofed` in `BLOCK`, refuse each forged crawler of several that arrive at once from one address: past the first four they got in ([`4ef643c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4ef643c2b8d220c78660a2d7c518b66d6c25d49d))
- Refuse a client that says Googlebot, Bingbot, Applebot or DuckDuckBot from an address their owners don't publish, once its address has used its four lookups with a crawler's name. Four harmless names used to let the fifth, a forged Googlebot, in ([`4ef643c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4ef643c2b8d220c78660a2d7c518b66d6c25d49d))
- Refuse a `User-Agent` that hides its crawler's name after 1,024 other characters ([`4ef643c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4ef643c2b8d220c78660a2d7c518b66d6c25d49d)), ([`b411daa`](https://github.com/vpndetection-io/cloudflare-plugin/commit/b411daaf9a07152ebce04d1f9eadbbf9cfba55df))
- Keep an honest bot in when it shares its address with a forged one ([`b411daa`](https://github.com/vpndetection-io/cloudflare-plugin/commit/b411daaf9a07152ebce04d1f9eadbbf9cfba55df))
- Send your site's answer to a CORS preflight back without its body. With `ACTION` on `challenge` a preflight isn't checked, and a visitor who writes one could read a page ([`4ef643c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4ef643c2b8d220c78660a2d7c518b66d6c25d49d))
- Drop a visitor's own `X-VPNDetection` header however it's spelled, as in `X~VPNDetection`, which lighttpd reads as the same name ([`4ef643c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4ef643c2b8d220c78660a2d7c518b66d6c25d49d))
- Build with `vpndetection` 6.4.0 and wrangler 4.176.0 ([`4ef643c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4ef643c2b8d220c78660a2d7c518b66d6c25d49d))

## 1.5.0 - 2026-12-24

### Features

- Let the crawlers of Google, Bing, Apple and DuckDuckGo by on every plan, from the addresses they publish: `hosting` refused Googlebot on a plan whose answers vouch for no bot ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))

### Fixes

- Judge a privacy relay by `relay` alone: people on iCloud Private Relay were refused as a proxy ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))
- Send a request your site fails on to it once, not twice ([`8408eea`](https://github.com/vpndetection-io/cloudflare-plugin/commit/8408eeab420a6e36e37b3194020db86d5ea5f042))
- Check an IPv6 visitor by their own address where the zone's Pseudo IPv4 setting overwrites it, which let them all by ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))
- Check an `OPTIONS` request, which a site can answer with its page. Only a CORS preflight passes, and only with `ACTION` set to `challenge` ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52)), ([`8408eea`](https://github.com/vpndetection-io/cloudflare-plugin/commit/8408eeab420a6e36e37b3194020db86d5ea5f042))
- Drop a visitor's own `X_VPNDetection` header too, which PHP and other CGI-style servers read as `X-VPNDetection` ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))
- While the API is down, wait on one lookup for an address every ten seconds, not on one for each file of a page ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))
- Let an escape in an allowed path by when it leads nowhere else, as in `/webhooks/group%2Fproject` ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))
- Keep only a lookup's answer in the cache: an error page sent as JSON left its address unchecked for an hour ([`8408eea`](https://github.com/vpndetection-io/cloudflare-plugin/commit/8408eeab420a6e36e37b3194020db86d5ea5f042))
- Name an API key with a stray character on the setup page, where it stopped every check without a word ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))
- Log a refused key and a failed lookup, once a minute each, and say whether the visitor was let through or refused ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))
- Build with `vpndetection` 6.3.0 and wrangler 4.175.0 ([`4bbd5ca`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4bbd5cae637b8caa92a5a7ac91ea044e1efd8e52))

## 1.4.0 - 2026-12-23

### Breaking changes

- Check a request whatever its path ends in ([`3d4b447`](https://github.com/vpndetection-io/cloudflare-plugin/commit/3d4b447514b08d184c9985754fa3bf05d9d08d70))
  - Images, scripts, stylesheets and fonts were passed on unchecked, so a refused visitor could get a page by adding an ending to its path, as in `/login;x.css`. To leave a folder of files unchecked, name it in `ALLOW_PATHS`.
  - With `ACTION` set to `challenge`, files your pages load from another hostname on a route are refused, since the pass holds on one hostname. Add a route for that hostname with no Worker.

### Fixes

- Hold `ALLOW_PATHS` to the path your site reads, so `/webhooks/..%2Fadmin` is checked ([`c414918`](https://github.com/vpndetection-io/cloudflare-plugin/commit/c41491850f222e9705d780c06296bd6903efce9c))
- Keep IPv6 answers in the data center cache, and look up when it fails ([`7aed20c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/7aed20c608e7fa7f230ac82e9e0d722aafac3a8d))

## 1.3.8 - 2026-12-23

### Fixes

- Keep the redirect after a passed Turnstile check on the site ([`3d44146`](https://github.com/vpndetection-io/cloudflare-plugin/commit/3d44146906c21be629b558d79ac1bb83657c6ea0))
- Build with vpndetection 6.2.3 and wrangler 4.174.0 ([`fd149b8`](https://github.com/vpndetection-io/cloudflare-plugin/commit/fd149b8f10f113f45012f8b16cbed102c7342a90))

## 1.3.7 - 2026-12-22

### Fixes

- Build with vpndetection 6.2.2 ([`572a21a`](https://github.com/vpndetection-io/cloudflare-plugin/commit/572a21ab58b11078208e0eed73f1b9fc352f84b5))

## 1.3.6 - 2026-12-19

### Fixes

- Build with vpndetection 6.2.1 ([`c7521f7`](https://github.com/vpndetection-io/cloudflare-plugin/commit/c7521f74dabdf56d2b671a936c561bb286fe4528))

## 1.3.5 - 2026-12-18

### Fixes

- Build with wrangler 4.173.1 ([`29acc4b`](https://github.com/vpndetection-io/cloudflare-plugin/commit/29acc4bb0c9aba48327053a2f31ff41b0b02da29))

## 1.3.4 - 2026-12-16

### Fixes

- Build with wrangler 4.172.1 ([`4e5d5e9`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4e5d5e9f43888a2033a44734ae3a6174f7b33ee1))

## 1.3.3 - 2026-12-14

### Fixes

- Build with wrangler 4.171.1 ([`40410ff`](https://github.com/vpndetection-io/cloudflare-plugin/commit/40410fff4abd65c7d517e0f96d76cf8227230cc7))

## 1.3.2 - 2026-12-11

### Fixes

- Build with vpndetection 6.2.0 and wrangler 4.171.0 ([`10cb7f5`](https://github.com/vpndetection-io/cloudflare-plugin/commit/10cb7f5daa37a7e76b764f9a1512d99ab2c24e88))

## 1.3.1 - 2026-12-09

### Fixes

- Build with wrangler 4.170.0 ([`96bb6c9`](https://github.com/vpndetection-io/cloudflare-plugin/commit/96bb6c9a7038f23fbc0bba31be34c55cdc050fac))

## 1.3.0 - 2026-12-06

### Features

- Signals: ispproxy, a proxy in a datacenter on an ISP's address space ([`d98560c`](https://github.com/vpndetection-io/cloudflare-plugin/commit/d98560cd0e0ce659686ca7507e3b992229d91e7b))
  - `BLOCK` can name `ispproxy`, off unless named. `PROXY_MIN_HITS` leaves it alone. A paid plan answers it.

### Fixes

- Build with vpndetection 6.1.0 and wrangler 4.169.1 ([`10c42fa`](https://github.com/vpndetection-io/cloudflare-plugin/commit/10c42fa3bf27f374ccb26e0a9228e216543b9551))
- README: a free key answers vpn, tor and relay on its monthly quota ([`f0a2c7d`](https://github.com/vpndetection-io/cloudflare-plugin/commit/f0a2c7da3b0eb4c158d601705d13edcffde6e592))

## 1.2.1 - 2026-12-01

### Fixes

- Build with wrangler 4.167.0 ([`a7acf7f`](https://github.com/vpndetection-io/cloudflare-plugin/commit/a7acf7f85dbc1b20d187f10fa38f5d8a9999b62e))

## 1.2.0 - 2026-11-29

### Breaking changes

- Bundle vpndetection 6.0.0: a capped lookup fails, logged at error level ([`379b026`](https://github.com/vpndetection-io/cloudflare-plugin/commit/379b02654e19c25fe413fd6152dd8776f0cd34c6))
  - Once your organization's lookups with every field are used, each lookup counts as failed: the visitor is let through, or refused with `FAIL_CLOSED`, the header's `error` is `quota_exceeded`, the Worker logs it at error level once a minute, and its `workers.dev` page says so.

### Fixes

- Keep a capped answer a minute on cap_reached alone ([`3cd2d9d`](https://github.com/vpndetection-io/cloudflare-plugin/commit/3cd2d9d52b4fe218b56c4395b61553fe4b8f5e62))

## 1.1.5 - 2026-11-29

### Fixes

- Bundle vpndetection 5.24.0, which reads an answer without is_vpn, and build with wrangler 4.166.0 ([`1b5f173`](https://github.com/vpndetection-io/cloudflare-plugin/commit/1b5f1738c1cf4f1ed8fe30ab75efcfbf478a851b))

## 1.1.4 - 2026-11-27

### Fixes

- Bundle vpndetection 5.23.0, which reads a free answer without the network's type ([`fb610e1`](https://github.com/vpndetection-io/cloudflare-plugin/commit/fb610e1f3337d286c4574e99cade44fbd0c7b64f))
- Judge hosting by a paid answer's is_hosting alone ([`4c79c64`](https://github.com/vpndetection-io/cloudflare-plugin/commit/4c79c645e6c6003a8d1e969e17565c5ca59813f8))

## 1.1.3 - 2026-11-26

### Fixes

- Bundle vpndetection 5.22.1 and build with wrangler 4.165.0 ([`197b5c5`](https://github.com/vpndetection-io/cloudflare-plugin/commit/197b5c5bfe98d976383e0d84066869b398f70ba3))
- Name crawlers by the SDK's terms and keep an address's agents an hour ([`6c82195`](https://github.com/vpndetection-io/cloudflare-plugin/commit/6c821959c41f532f74a41de0212851375a2d70ae))

## 1.1.2 - 2026-11-25

### Fixes

- Send only a crawler's User-Agent, at most four per address ([`97471a2`](https://github.com/vpndetection-io/cloudflare-plugin/commit/97471a23307f70e193193cd4e4f2d7f40aa13390))

## 1.1.1 - 2026-11-25

### Fixes

- Bundle vpndetection 5.21.1 and build with wrangler 4.164.0 ([`cbaabe8`](https://github.com/vpndetection-io/cloudflare-plugin/commit/cbaabe81de1a21d5d58680b0647df8592922db2b))

## 1.1.0 - 2026-11-25

### Features

- Refuse forged crawlers with the spoofed signal ([`f803ad6`](https://github.com/vpndetection-io/cloudflare-plugin/commit/f803ad66e0922f230476437f7dce4baa613b31f1))

## 1.0.4 - 2026-11-24

### Fixes

- Bundle vpndetection 5.21.0 and build with wrangler 4.163.0 ([`f32d168`](https://github.com/vpndetection-io/cloudflare-plugin/commit/f32d168e1906cbf81110287bbc0236b3f11303ab))

## 1.0.3 - 2026-11-23

### Fixes

- Fix the Updating steps for a copy the Deploy button made ([`dc10d2e`](https://github.com/vpndetection-io/cloudflare-plugin/commit/dc10d2ed3d4c5da64668205d1a1704e98950ef99))

## 1.0.2 - 2026-11-23

### Fixes

- Ask only for the API key when deploying with the button ([`e6a7481`](https://github.com/vpndetection-io/cloudflare-plugin/commit/e6a748106a210188db85c67db9d5f7657c069cdb))
- Bundle vpndetection 5.19.2, which changes no setting the Worker passes ([`047256a`](https://github.com/vpndetection-io/cloudflare-plugin/commit/047256afefc34dadb84d8705d578e06f0396263a))

## 1.0.1 - 2026-11-22

### Fixes

- Bundle vpndetection 5.17.1, which changes no setting the Worker passes ([`a1f3a15`](https://github.com/vpndetection-io/cloudflare-plugin/commit/a1f3a158a088d3d83f7c9bb2d89533dcffc89188))

## 1.0.0 - 2026-11-21

### Features

- Block, challenge or log VPNs, proxies and Tor at the edge ([`fd39b24`](https://github.com/vpndetection-io/cloudflare-plugin/commit/fd39b24e5ef415a1227078e0d8049dece6da9bfd))
