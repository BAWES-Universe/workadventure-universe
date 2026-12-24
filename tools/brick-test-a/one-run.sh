#!/bin/bash
# One whole run: a fresh home, a new made-up person and Brick for today's way, the tasks, then the page checks. Usage: one-run.sh <way> <tasks> <out folder>
# Needs /tmp/today/env (addresses and throwaway secrets of the local copy) and the songs in $SONGS (/tmp/songs).
set -e
here=$(cd "$(dirname "$0")" && pwd); way=$1; tasks=$2; out=$3; songs=${SONGS:-/tmp/songs}
. /tmp/today/env
mkdir -p "$(dirname "$out")"
# Today's servers look after the computer on their own (they end jobs and put it to sleep), so they are up only during today's runs
bash /tmp/today/down.sh
python3 "$here/setup/fresh.py" "$TEST_COMPUTER_FILE" "$TUNNEL_KEEP" 7001 > "$out.fresh.log" 2>&1 || { sleep 20; python3 "$here/setup/fresh.py" "$TEST_COMPUTER_FILE" "$TUNNEL_KEEP" 7001 >> "$out.fresh.log" 2>&1; }
if [ "$way" = today ]; then
  export TEST_PERSON=$(python3 -c 'import uuid; print(uuid.uuid4())')
  rm -f "$TEST_CUT_FILE"; echo 0 > "$TEST_SILENT_FILE"
  (cd /home/user/workadventure-universe-admin && NODE_OPTIONS="--require $here/today/orbit-fence.cjs" npx tsx --tsconfig tsconfig.json "$here/today/seed.ts" "$TEST_PERSON") > "$out.seed.log" 2>&1
  bash /tmp/today/up.sh > "$out.up.log" 2>&1
fi
cp /dev/null "$out.log"
cd /home/user/workadventure-universe
code=0; NODE_USE_ENV_PROXY=1 NODE_NO_WARNINGS=1 node_modules/.bin/tsx tools/brick-test-a/run.ts "$way" "$tasks" "$songs" "$out" >> "$out.log" 2>&1 || code=$?
for task in "$out"/task-*; do
  case ${task##*-} in 1|2|3|6) node "$here/check-page.cjs" "$task" "$songs/truth.json" "$out/check-${task##*/}" >> "$out.log" 2>&1 || true ;; esac
done
bash /tmp/today/down.sh
echo "finished with $code" >> "$out.log"
