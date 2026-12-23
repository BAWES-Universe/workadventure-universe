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

`refused` and `unlinked` are the only messages that make a device forget its link, and they are sent only for Orbit's
own refusal. A `challenge` may come at any time and replaces the one before it.

A list of Bricks too long for one frame loses its last entries.

## Tests

    npm run typecheck
    npm test

The tests use a stand-in for Orbit. To run a scripted device through a gateway to a test Orbit with a test account:

    GATEWAY_URL=ws://localhost:8840/v1 node scripts/device-through-gateway.mjs
