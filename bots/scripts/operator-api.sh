# Shared by the movement scripts (sourced, not run): where the bot server is, and curl with the operator token.
API_URL="${BOT_API_URL:-http://bot-server.workadventure.localhost}"
# The movement routes need the server's BOT_TEST_TOKEN (opens only test and movement routes) or its operator token
# The server ignores a test token under 32 characters, so such a one must not hide the operator token
TEST_TOKEN="${BOT_TEST_TOKEN:-}"
[ "${#TEST_TOKEN}" -ge 32 ] || TEST_TOKEN=""
TOKEN="${TEST_TOKEN:-${BOT_SERVICE_TOKEN:-}}"
: "${TOKEN:?set BOT_TEST_TOKEN (32 characters or more) to the test token of the bot server}"

# The token only travels encrypted, or to this machine. The whole host is matched, so a lookalike name or a
# "user@host" address does not pass as this machine.
LOCAL_FLAGS=()
if [[ "$API_URL" =~ ^http://(([A-Za-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(/.*)?$ ]]; then
    # A proxy would carry a plain request off this machine
    LOCAL_FLAGS=(--noproxy '*')
    # A name can be looked up elsewhere (curl before 7.85 asks DNS), so connect it to loopback ourselves
    if [[ "${BASH_REMATCH[1]}" == *localhost ]]; then LOCAL_FLAGS+=(--connect-to '::127.0.0.1:'); fi
elif [[ ! "$API_URL" =~ ^https:// ]]; then
    echo "❌ BOT_API_URL must start with https:// unless it is this machine (localhost)"
    exit 1
fi

# A refused or failed request stops the whole script, also from inside a pipe, so it never reports on nothing
trap 'exit 1' TERM

# The token goes to curl on stdin, so it never shows in the process list
api() {
    printf 'x-bot-service-token: %s\n' "$TOKEN" | curl -sf "${LOCAL_FLAGS[@]}" -H @- "$@" && return 0
    echo "❌ Can't read movement data from $API_URL: check the server is up and takes your token" >&2
    # The test token is used first and the operator token is never tried in its place, so say which one was sent
    if [ -n "$TEST_TOKEN" ] && [ -n "${BOT_SERVICE_TOKEN:-}" ]; then echo "   BOT_TEST_TOKEN was sent. If it is stale, unset it to use BOT_SERVICE_TOKEN" >&2; fi
    kill "$$"
    return 1
}

# Asks once before any report is printed
require_movement_routes() { api "$API_URL/dev/movement/summary" > /dev/null; }
