/**
 * Whether the picture decoder may run as the server's own account. It may not: a picture is decoded only by a child that runs as `nobody`,
 * and where that cannot be (the server is not root, or `setpriv` is missing) the picture stays a tile (the words were already delivered and
 * do not wait for it). A test run is not root, so the tests set this (tests/setup/decoderSameAccount.ts); the server never does.
 */
export const decoderPolicy = { sameAccountAllowed: false };
