# Device gateway

The one server a linked device (first: a board with a round screen) talks to. It passes the device's own proof to
Orbit and shows it what Orbit says: its name and Bricks. A linked device can also speak to a Brick on it: the gateway
takes the recording and hands it to the bot server. It has no database, holds no lasting secret, and calls two
addresses only, Orbit's device routes and the bot server's. What Orbit does and what a device signs is in
`docs/DEVICE-LINK.md` in Orbit.

## Running it

    npm ci
    ADMIN_API_URL=https://orbit.example BRICK_DEVICE_GATEWAY_TOKEN=... npm start

| Setting                          | Needed  | Meaning                                                                                           |
| -------------------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `ADMIN_API_URL`                  | yes     | Orbit's address: `https`, or `http` only on this machine or its own network                       |
| `BRICK_DEVICE_GATEWAY_TOKEN`     | yes     | The same value as in Orbit. It opens the device routes and nothing else                           |
| `BOT_SERVER_URL`                 | to talk | The bot server's address, by the same rule as Orbit's. Each turn has its own ticket               |
| `DEVICE_GATEWAY_TRUSTED_PROXIES` | no      | Proxies of ours in front (1 behind a reverse proxy), so limits count devices by their own address |
| `DEVICE_GATEWAY_PORT`            | no      | 8840                                                                                              |
| `DEVICE_GATEWAY_HOST`            | no      | 127.0.0.1 (the image sets 0.0.0.0)                                                                |

Devices connect to `wss://<address>/v1`; TLS is the proxy's job. `GET /health` answers when it is up.

## Setting up a test address on the dev server

Nothing here is deployed by itself. In this order:

1. **Orbit first.** Merge Orbit pull request 1260 into `develop` and redeploy the dev Orbit. It runs the database
   migration as it starts; check that it did.
2. **Two settings on the dev Orbit**, then restart it:
    - `BRICK_DEVICE_GATEWAY_TOKEN`: a new long random value (`openssl rand -hex 32`). It must differ from every other
      token Orbit has.
    - `BRICK_DEVICE_TEST_ACCOUNTS`: the email of the test account. Nobody else can link a device.
3. **The game.** Merge game pull request 2422 (the scanned square opens Orbit), then this gateway, into
   `universe-develop`. The push builds the image `ghcr.io/bawes-universe/device-gateway-universe:universe-develop`.
   The package is new, so check that the server may pull it.
4. **A new app for the gateway** in Coolify, from that image: port 8840, a new address of your choosing with TLS
   (for example under `dev.bawes.net`, with its DNS record), and three settings:

    - `ADMIN_API_URL`: `https://orbit.dev.bawes.net`
    - `BRICK_DEVICE_GATEWAY_TOKEN`: the same value as on Orbit
    - `DEVICE_GATEWAY_TRUSTED_PROXIES`: `1`
    - `BOT_SERVER_URL` (for talking): `https://bot-server.dev.bawes.net`. Talking also needs the Orbit and bot server
      changes for spoken turns, and voice set up on dev as it is for voice notes.

    The dev server switch does not update this app: redeploy it by hand after a change.

5. **The board** is built with the gateway's address, `wss://<address>/v1`.

### Check it without a board

-   `https://<address>/health` answers `{"ok":true}`.
-   In this folder:

        npm ci
        GATEWAY_URL=wss://<address>/v1 node scripts/device-through-gateway.mjs

-   Open the address it prints while signed in as the test account, type the six digits, pick a Brick and approve. The
    script presses Link and prints `Linked as ...` twice (the second time is its sign-in after a dropped connection).
    If Orbit asks you to sign in again and keeps asking after you have, stop there: the sign-in service is not saying
    when you signed in.
-   Change the Bricks on the device in Orbit: the script prints the new list within half a minute.
-   Disconnect the device in Orbit: within about half a minute the script prints `{"t":"unlinked"}` and stops.

## Messages

Text frames of JSON, at most 4 KB, `t` naming the type. One connection per device.

| Device sends                                                           | Gateway answers                                              |
| ---------------------------------------------------------------------- | ------------------------------------------------------------ |
| `hello` { v: 1, publicKey }                                            | `challenge` { challenge } or `refused`                       |
| `start` { algorithm, model, firmwareVersion, challenge, signature }    | `pairing` { deviceCode, code, link, expiresIn } or `refused` |
|                                                                        | `confirm` { owner, bricks, approval }, later `ended`         |
| `answer` { deviceCode, answer, approval, nextDigest, signature }       | `linked` { name, seats } or `ended`                          |
| `signin` { firmwareVersion, challenge, secret, nextDigest, signature } | `linked` { name, seats } or `refused`                        |
| `again` { deviceCode }                                                 | `pairing_state` { state }                                    |
|                                                                        | `bricks` { name, seats } on a change                         |
|                                                                        | `unlinked`, `update`, `busy` { retryIn }                     |

`refused` and `unlinked` are the only messages that make a device forget its link, and they are sent only for Orbit's
own refusal. A `challenge` may come at any time and replaces the one before it.

An `answer` can count for nothing because the pick changed while it was on its way. While the link is still open the
gateway then sends `confirm` again, or `pairing_state` { show_code } until a pick is made, and the device may answer anew.

A list of Bricks too long for one frame loses its last entries, and `confirm`, `linked` and `bricks` then carry `more`,
the number left out. The device shows it, above all on "Link to ...?".

Limits count an IPv6 device by its /64 network.

### Speaking

Only a linked device speaks. A turn is named on the board (`dev:` and 16 random bytes in base64url), and there is one
at a time per device.

| Device sends                                         | Gateway answers                                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `turn` { turn, seat, bytes, sha256, seconds }        | `turn_go` { turn, have } or `turn_no` { turn, reason, resetsAt? }                   |
| binary frames of at most 4 KB, in order, from `have` |                                                                                     |
| `turn_end` { turn }                                  | `turn_state` { turn, state }: `heard`, `thinking`, `working`, as it goes            |
|                                                      | `answer` { turn, caption, more, made?, needsOk?, ask?, tap? }                       |
|                                                      | `sound` { turn, bytes, sha256, format: "mp3" }, binary frames, `sound_end` { turn } |
| `turn_ask` { turn }, after a reconnect               | how it stands and the answer again, or `turn_no` { reason: "unknown" }              |
| `turn_stop` { turn }                                 | nothing more for that turn                                                          |
| `turn_done` { turn, whole? }, shown and played       |                                                                                     |
| `turn_say` { turn, say }, after an `ask`             | after `yes`: `turn_state` `working`, then one more `answer`                         |
|                                                      | `ask_over` { turn }: answered in the chat, the buttons go                           |

The device waits for `turn_go` before it sends sound, and `have` is how many bytes the gateway already holds: 0 for a
new turn, more after a drop. `seconds` is the recording's length rounded up, and `bytes` may be at most 8,000 a second
plus 16 KB. A recording comes in at most one frame for each 64 bytes of it, and 32 more. `reason` is one of `too-long`, `limit`, `busy`, `no-hearing`, `no-brick`, `unknown`, `failed`. `answer`
may come with no `sound` after it (no voice, or the voice replies are used up).

`whole` is 1, or left out. A board says it only when the voice ran to its natural end on a working speaker with the
volume above zero, never when a hold, a tap, a button or the screen going off cut it. A question the Brick asked aloud
counts as heard only then; without it a spoken yes runs nothing, and the card in the chat can be tapped.

A turn spoken on a link that may act (its owner linked it under the warning that says so) is answered like a message of
theirs in that chat, with the same memory, tools and limits. `needsOk` is true when something waits for their tap in
Universe, as paying and deleting for good always do, and `tap` (at most 32 characters) says what. On any other link a turn
is talk only: it runs no App or computer, makes and changes nothing, and reads and adds nothing to the Brick's memory.
`made` is `page`, `picture`, `file` or `brick` when something was just made.

Nothing new is made before they say yes. The answer then carries `ask` { title (at most 32 characters), place:
`universe` } and `needsOk`, so a board that doesn't know `ask` says something waits. The card is in their chat too. The
turn stays open: `turn_done` is sent for the question's sound as for any answer and does not end it. `turn_say` is `yes`,
`no` or `later` (no button for 30 seconds), and counts once. After `yes` the same turn goes on to one more `answer`, which
has words and no sound. After `no`, `later` or `ask_over` nothing more comes. `turn_stop` or a new turn takes the buttons
off; the card stays in the chat.

A stop, or a device gone for a minute, ends the work at the bot server when nothing has been done for that turn yet; once
something has started it is finished and written in the chat. What had already been bought stays counted.

Before a `turn_state`, an `answer` or a `sound`, Orbit is asked whether the turn is still live. A seat taken off, a
Brick handed over, a link ended, or Orbit not answering: nothing is sent.

The gateway holds one recording per device in memory and 64 MB in all, and drops it when the turn ends or a minute
after its device has gone. It takes 30 new turns in ten minutes from a device and 120 from an address. Nothing of a
turn is logged but counts.

## Apps

Small apps a Brick made for its owner. Orbit keeps them; the gateway holds none. Only a linked board that has said
`apps_have` is told anything of them, so a board from before hears nothing new. A board asks for one text at a time: an
app's frames and an answer's sound are never mixed.

| Device sends                                      | Gateway answers                                                                                                            |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `apps_have` { engine }, once after signing in     | `apps` { rev, part, of, apps: [{ id, revision, name, symbol, seat, bytes, sha256, engine, uses, look, before, cleared }] } |
|                                                   | `apps` again on a change                                                                                                   |
| `app_get` { id, revision }                        | `app` { id, revision, bytes, sha256 }, binary frames of at most 4 KB, `app_end` { id }; or `apps`                          |
| `app_ended` { id, revision, reason, line }        |                                                                                                                            |
| `app_back` { id, revision }                       | `apps`                                                                                                                     |
| `apps_wiped` { challenge, signature }, signed out | `wiped` once Orbit has recorded it, then a new `challenge`                                                                 |

`cleared` is a number for that app on that device, 0 at first. The board keeps the one it last acted on and erases what
the app saved (its 4 KB) when the listed one is higher; a lower one is taken over without erasing. Orbit raises it only
for the owner's tap in the chat.

An `app_get` answered with a list of the same `rev` is not asked again until the next sign-in or a new `rev`.

The list is never cut. A long one comes as several `apps` messages with the same `rev`, `part` 1 to `of`. A board changes
or erases nothing until it has every part of one `rev`. Asking once for each listed app (`app_get`) is not counted among
the 30 messages a minute, so a board may ask for all of them at once.

`wiped` is the only sign that Orbit recorded a wipe. A `challenge` without it means it was not recorded: the board keeps
`apps_wiped` to send again, signing the new challenge. After `busy` it waits as long as it is told.

`apps_wiped` is sent in place of `start`, after `hello`: the signature is the device key's over purpose `wiped`, the
challenge and the public key, as for a sign-in.

## Tests

    npm run typecheck
    npm test

The tests use a stand-in for Orbit. To run a scripted device through a gateway to a test Orbit with a test account:

    GATEWAY_URL=ws://localhost:8840/v1 node scripts/device-through-gateway.mjs
