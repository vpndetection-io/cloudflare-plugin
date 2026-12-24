#!/bin/bash

# Rewrites src/ranges.ts from the addresses Google, Bing, Apple and DuckDuckGo publish for their crawlers, which
# the Worker never refuses for what the address is. Run before a release; a diff is a change to ship.
#
#   ./scripts/update-ranges.sh

set -euo pipefail

cd "$(dirname "$0")/.."

for tool in curl jq python3 ; do
    command -v "$tool" > /dev/null || { echo "update-ranges.sh needs ${tool}" >&2; exit 1; }
done

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

lists=(
    https://developers.google.com/static/crawling/ipranges/common-crawlers.json
    https://developers.google.com/static/crawling/ipranges/special-crawlers.json
    https://www.bing.com/toolbox/bingbot.json
    https://search.developer.apple.com/applebot.json
    https://duckduckgo.com/duckduckbot.json
)
for i in "${!lists[@]}" ; do
    curl -fsSL --max-time 30 -A 'Mozilla/5.0 (compatible; vpndetection-cloudflare ranges)' \
        -o "${scratch}/${i}.json" "${lists[$i]}"
    jq -er '.prefixes[] | .ipv4Prefix // .ipv6Prefix' "${scratch}/${i}.json" >> "${scratch}/all" ||
        { echo "${lists[$i]} names no range" >&2; exit 1; }
done

# Neighboring blocks are joined, so the Worker has fewer to look through.
python3 -I - "${scratch}/all" > "${scratch}/lines" <<'PY'
import ipaddress
import sys

blocks = [ipaddress.ip_network(line.strip()) for line in open(sys.argv[1]) if line.strip()]
for version in (4, 6):
    for block in ipaddress.collapse_addresses(b for b in blocks if b.version == version):
        print(f"    '{block}',")
PY

cat > src/ranges.ts <<TS
/**
 * The addresses Google, Bing, Apple and DuckDuckGo publish for their crawlers. Written by
 * scripts/update-ranges.sh; edit that, never this.
 */
export const SEARCH_ENGINES: readonly string[] = [
$(cat "${scratch}/lines")
];
TS
echo "src/ranges.ts: $(grep -c "^    '" src/ranges.ts) blocks"
