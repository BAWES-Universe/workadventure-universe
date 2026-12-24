# Shared by the movement scripts (sourced, not run): where the bot server is, and curl with the operator token.
API_URL="${BOT_API_URL:-http://bot-server.workadventure.localhost}"
# The movement routes need the operator token (the server's BOT_SERVICE_TOKEN)
: "${BOT_SERVICE_TOKEN:?set it to the operator token of the bot server}"

# The token only travels encrypted, or to this machine. The whole host is matched, so a lookalike name or a
# "user@host" address does not pass as this machine.
LOCAL_FLAGS=()
if [[ "$API_URL" =~ ^http://(([A-Za-z0-9-]+\.)*localhost|127\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}|\[::1\])(:[0-9]+)?(/.*)?$ ]]; then
    # A proxy would carry a plain request off this machine
    LOCAL_FLAGS=(--noproxy '*')
    # curl before 7.85 asks DNS for a *.localhost name, so send it to loopback ourselves (same port and Host)
    if [[ "${BASH_REMATCH[1]}" == *.localhost ]]; then LOCAL_FLAGS+=(--connect-to '::127.0.0.1:'); fi
elif [[ ! "$API_URL" =~ ^https:// ]]; then
    echo "❌ BOT_API_URL must start with https:// unless it is this machine (localhost)"
    exit 1
fi

# The token goes to curl on stdin, so it never shows in the process list. A refused request fails.
api() { printf 'x-bot-service-token: %s\n' "$BOT_SERVICE_TOKEN" | curl -sf "${LOCAL_FLAGS[@]}" -H @- "$@"; }

# Stops the script when the server is away or does not take the token, so it never reports on nothing
require_movement_routes() {
    if ! api "$API_URL/dev/movement/summary" > /dev/null; then
        echo "❌ Can't read movement data from $API_URL: check the server is up and BOT_SERVICE_TOKEN is its token"
        exit 1
    fi
}
