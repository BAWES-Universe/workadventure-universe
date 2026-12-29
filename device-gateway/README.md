# Device gateway

The one server a linked device (first: a board with a round screen) talks to. It passes the device's own proof to
Orbit and shows it what Orbit says: its name and Bricks. It has no database, holds no lasting secret, and calls one
address only, Orbit's device routes. What Orbit does and what a device signs is in `docs/DEVICE-LINK.md` in Orbit.

## Running it

    npm ci
    ADMIN_API_URL=https://orbit.example BRICK_DEVICE_GATEWAY_TOKEN=... npm start

| Setting                          | Needed | Meaning                                                                               |
| -------------------------------- | ------ | ------------------------------------------------------------------------------------- |
| `ADMIN_API_URL`                  | yes    | Orbit's address                                                                       |
| `BRICK_DEVICE_GATEWAY_TOKEN`     | yes    | The same value as in Orbit. It opens the device routes and nothing else               |
| `DEVICE_GATEWAY_TRUSTED_PROXIES` | no     | Proxies of ours in front (1 behind a reverse proxy), so limits count devices by their own address |
| `DEVICE_GATEWAY_PORT`            | no     | 8840                                                                                  |
| `DEVICE_GATEWAY_HOST`            | no     | 127.0.0.1 (the image sets 0.0.0.0)                                                    |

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

   The dev server switch does not update this app: redeploy it by hand after a change.
5. **The board** is built with the gateway's address, `wss://<address>/v1`.

### Check it without a board

- `https://<address>/health` answers `{"ok":true}`.
- In this folder:

      npm ci
      GATEWAY_URL=wss://<address>/v1 node scripts/device-through-gateway.mjs

- Open the address it prints while signed in as the test account, type the six digits, pick a Brick and approve. The
  script presses Link and prints `Linked as ...` twice (the second time is its sign-in after a dropped connection).
  If Orbit asks you to sign in again and keeps asking after you have, stop there: the sign-in service is not saying
  when you signed in.
- Change the Bricks on the device in Orbit: the script prints the new list within half a minute.
- Disconnect the device in Orbit: within about half a minute the script prints `{"t":"unlinked"}` and stops.

## Messages

Text frames of JSON, at most 4 KB, `t` naming the type. One connection per device.

| Device sends                                                              | Gateway answers                                             |
| ------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `hello` { v: 1, publicKey }                                               | `challenge` { challenge } or `refused`                      |
| `start` { algorithm, model, firmwareVersion, challenge, signature }       | `pairing` { deviceCode, code, link, expiresIn } or `refused` |
|                                                                           | `confirm` { owner, bricks, approval }, later `ended`        |
| `answer` { deviceCode, answer, approval, nextDigest, signature }          | `linked` { name, seats } or `ended`                         |
| `signin` { firmwareVersion, challenge, secret, nextDigest, signature }    | `linked` { name, seats } or `refused`                       |
| `again` { deviceCode }                                                    | `pairing_state` { state }                                   |
|                                                                           | `bricks` { name, seats } on a change                        |
|                                                                           | `unlinked`, `update`, `busy` { retryIn }                    |

### The owner's OK after a restart

A device that makes a new key pair each time it starts sends `sessionKey` and `sessionSignature` with `signin`, and with
`answer` when it links. Such a link needs its owner's OK after a restart (Orbit's `docs/DEVICE-LINK.md`).

| Device sends | Gateway answers                                                                            |
| ------------ | ------------------------------------------------------------------------------------------ |
| `signin`     | `linked` when let in, else `waiting` { asking }: signed in, nothing of the owner's is sent |
| `ask`        | `request` { code, expiresIn }: four digits for the owner to type on their phone            |
|              | `open` { name, seats } when the owner said yes                                             |
|              | `locked` when the OK ends, or a request ends without one                                   |

A device keeps its next secret on `linked` and `waiting` only, which answer a sign-in or the press. `open` and `locked`
can cross a sign-in on its way. While it waits, `ask` is all it may add.

**An Orbit from before session keys** (wrong deploy order, or a rollback) is not believed for a device that sends one. It
would refuse what the device signs and the device would erase its link, or let it in without the OK. Orbit says
`sessions: true` on its answers; without it the gateway says `busy`, sends no sign-in or press, and says neither
`unlinked` nor `open`. Orbit still goes first: until it does, such a device cannot get in.

A link that needs the OK takes no device without a session key: Orbit answers `update`. A connection that waits closes
no open one of the same device: it stands beside it, and takes over only when the owner says yes.

`refused` and `unlinked` are the only messages that make a device forget its link, and they are sent only for Orbit's
own refusal. A `challenge` may come at any time and replaces the one before it.

A list of Bricks too long for one frame loses its last entries, and `confirm`, `linked` and `bricks` then carry `more`,
the number left out. The device shows it, above all on "Link to ...?".

Limits count an IPv6 device by its /64 network.

## Tests

    npm run typecheck
    npm test

The tests use a stand-in for Orbit. To run a scripted device through a gateway to a test Orbit with a test account:

    GATEWAY_URL=ws://localhost:8840/v1 node scripts/device-through-gateway.mjs
