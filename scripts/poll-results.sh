#!/usr/bin/env bash
# poll-results.sh — feature-poll votes and ideas from the help articles.
#
# Source: Cloudflare D1 "tokenomics-downloads" (tables poll_counts, poll_ideas),
# filled by trytokenomics-site/functions/api/poll/[id].ts. Anonymous: counts,
# plus idea text with the day only.
#
# Usage:
#   ./scripts/poll-results.sh                 # votes + ideas for every poll
#   ./scripts/poll-results.sh next-features   # one poll
set -euo pipefail

SITE_DIR="${SITE_DIR:-$HOME/projects/trytokenomics-site}"
DB_NAME="tokenomics-downloads"
POLL="${1:-}"
WHERE=""
[[ -n "$POLL" ]] && WHERE="WHERE poll = '${POLL//\'/}'"

q() { (cd "$SITE_DIR" && npx -y wrangler@4 d1 execute "$DB_NAME" --remote --json --command "$1" 2>/dev/null); }

echo "== Votes"
q "SELECT poll, choice, count FROM poll_counts $WHERE ORDER BY poll, (choice = '_voters') DESC, count DESC" \
  | python3 -c 'import sys,json
for r in json.load(sys.stdin)[0]["results"]:
    name = "people who voted" if r["choice"] == "_voters" else r["choice"]
    poll, count = r["poll"], r["count"]
    print(f"  {poll:<16} {name:<20} {count:>5}")'
echo
echo "== Ideas (newest first)"
q "SELECT day, poll, text FROM poll_ideas $WHERE ORDER BY id DESC LIMIT 200" \
  | python3 -c 'import sys,json
rows = json.load(sys.stdin)[0]["results"]
lines = ["  %s  [%s]  %s" % (r["day"], r["poll"], r["text"]) for r in rows]
print("\n".join(lines) if lines else "  (none yet)")'
