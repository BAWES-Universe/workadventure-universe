/**
 * The name the chat gives a send of several files (`universe.send_group`), as every part of the bot server reads it. A name is cut to this length when it is kept, so it is cut the
 * same way wherever it is read from an event or compared with a kept one: a long name from another client must be the same send at the first file and at the last.
 */
export const SEND_GROUP_MAX = 100;

/** The send name of a message's content (or any value read for it), cut to `SEND_GROUP_MAX`; undefined when it is not text. */
export function sendGroupOf(value: unknown): string | undefined {
    return typeof value === 'string' ? value.slice(0, SEND_GROUP_MAX) : undefined;
}
