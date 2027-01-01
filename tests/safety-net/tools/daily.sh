#!/usr/bin/env bash
# Scheduled events use the default branch's SHA. Read the last recorded development head
# across idle days, looking past a run that ended before checkout.
set -euo pipefail
api="repos/$GITHUB_REPOSITORY/actions"
runs=$(gh api "$api/workflows/player-safety-net.yml/runs?event=schedule&status=completed&per_page=30" \
    --jq '.workflow_runs[].id')
for previous in $runs; do
    target=$(gh api "$api/runs/$previous/jobs" \
        --jq '.jobs[].steps[]? | select(.conclusion == "success" and (.name | startswith("Daily target "))) | .name')
    if [[ -z "$target" ]]; then continue; fi
    if [[ "$target" == "Daily target $(git rev-parse HEAD)" ]]; then
        echo "unchanged=true" >> "$GITHUB_OUTPUT"
        echo "No new commits on universe-develop since the last daily check." >> "$GITHUB_STEP_SUMMARY"
    fi
    break
done
