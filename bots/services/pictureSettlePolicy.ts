/**
 * How long a clearing of a chat waits, after the last picture request that ended with no answer (and after the bot server started), before it reads the history to redact:
 * a request still on its way to the homeserver has been taken or dropped by then. The wait is an assumption about the deployed reverse proxy and homeserver (a reverse proxy
 * gives up on a request after about a minute), kept in release checks. A test run has no homeserver to wait for, so the tests set this to 0 (tests/setup/pictureSettle.ts);
 * the server never does.
 */
export const pictureSettlePolicy = { settleMs: 60_000 };
