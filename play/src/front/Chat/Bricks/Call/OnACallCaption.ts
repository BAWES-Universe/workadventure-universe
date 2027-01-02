import { derived, type Readable } from "svelte/store";

type Words = Readable<{ chat: { brickCall: { onACall: () => string } } }>;

/** "On a call" under this person's own name on the map while their call lasts (game #2004, mock Part 18). */
export function ownOnACallCaption(onACall: Readable<boolean>, words: Words): Readable<string | undefined> {
    return derived([onACall, words], ([$onACall, $words]) => ($onACall ? $words.chat.brickCall.onACall() : undefined));
}

/**
 * The same under another person's name. Follows the world's user list, each entry's own flag (it changes in place) and
 * the language.
 */
export function onACallCaption(
    users: Readable<
        ReadonlyMap<string, { uuid?: string; reactiveUser: { onACall?: Readable<boolean | undefined> } }> | undefined
    >,
    words: Words,
    userUuid: string
): Readable<string | undefined> {
    return derived(
        [users, words],
        ([$users, $words], set: (value: string | undefined) => void) => {
            const flags = [...($users?.values() ?? [])]
                .filter((user) => user.uuid === userUuid)
                .flatMap((user) => (user.reactiveUser.onACall ? [user.reactiveUser.onACall] : []));
            if (flags.length === 0) {
                set(undefined);
                return;
            }
            return derived(flags, (all) => all.some(Boolean)).subscribe((on) =>
                set(on ? $words.chat.brickCall.onACall() : undefined)
            );
        },
        undefined as string | undefined
    );
}
