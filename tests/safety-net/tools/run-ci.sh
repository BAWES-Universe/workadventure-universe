#!/usr/bin/env bash
set -euo pipefail
cd "$GAME_DIR/tests/safety-net"
head=$(git rev-parse HEAD)
args=()
case "$GITHUB_EVENT_NAME" in
    push)
        tier=quick
        # A newly created branch or a missing old revision still gets the smoke set.
        base=${BEFORE:-}
        if ! [[ "$base" =~ ^[0-9a-f]{40}$ ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
            base="$head"
        fi
        grep=$(node tools/pick-tier.mjs --quick --base "$base" --head "$head" --json | jq -er '.grep | select(length > 0)')
        args=(--grep "$grep")
        ;;
    schedule) tier=full ;;
    *) echo "Unexpected event" >&2; exit 1 ;;
esac

bash stack/stack.sh setup
trap 'bash stack/stack.sh stop' EXIT
bash stack/stack.sh start
bash stack/stack.sh wait

# Always report completed checks. A failing Playwright run or report must still fail the job.
status=0
./node_modules/.bin/playwright test "${args[@]}" || status=$?
node report.mjs --build "$head" --tier "$tier" || status=$?
if [[ ! -s results/summary.md ]]; then
    echo "The safety net did not produce a report." >> "$GITHUB_STEP_SUMMARY"
    exit 1
fi
head -n 1 results/summary.md >> "$GITHUB_STEP_SUMMARY"
exit "$status"
