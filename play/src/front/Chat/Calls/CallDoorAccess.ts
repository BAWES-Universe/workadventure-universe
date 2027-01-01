import type { Readable } from "svelte/store";
import { derived, readable } from "svelte/store";
import { gameBlockedPeople } from "../Components/Room/DirectChat/gameBlockedPeople";
import { FRIENDS_RETRY_DELAYS_MS, relationshipsStore } from "../Stores/FriendsStore";
import type { CallCheck } from "./CallDoorRules";
import { callReady, callRevision, checkCall } from "./PrivateCallStore";

interface Access {
    loading: boolean;
    check?: CallCheck;
}

const hidden: Access = { loading: false };

// Settings may have changed on another device while this one was asleep.
const refresh = readable(0, (set) => {
    let revision = 0;
    const wake = () => set(++revision);
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    return () => {
        window.removeEventListener("focus", wake);
        window.removeEventListener("online", wake);
    };
});

/** Share only a live subscription, never a cached verdict. A chat's header and permission prompt inspect the
 * same person. On a switch, block or settings change the old reply can no longer mount a button. */
const active = new Map<string, Readable<Access>>();

export function accessFor(candidate: string | undefined): Readable<Access> {
    if (!candidate) return readable(hidden);
    const target = candidate;
    return readable<Access>(hidden, (set) => {
        const existing = active.get(target);
        if (existing) return existing.subscribe(set);
        const relation = derived(relationshipsStore, (relationships) => relationships.get(target));
        const blocked = derived(gameBlockedPeople, (people) => people.has(target));
        const value = derived(
            [callReady, callRevision, relation, blocked, refresh],
            ([ready, , relationship, banned], publish: (answer: Access) => void) => {
                if (!ready || banned || relationship === "blocked_by_me" || relationship === "blocked_by_them") {
                    publish(hidden);
                    return;
                }
                let stale = false;
                let retry: ReturnType<typeof setTimeout> | undefined;
                let failures = 0;
                async function read() {
                    const answer = await checkCall(target).catch(() => undefined);
                    if (stale) return;
                    publish(answer ? { loading: false, check: answer } : hidden);
                    if (!answer) {
                        // Same recovery schedule as the friends list. A missing Orbit route never shows a button.
                        retry = setTimeout(
                            () => void read(),
                            FRIENDS_RETRY_DELAYS_MS[Math.min(failures, FRIENDS_RETRY_DELAYS_MS.length - 1)]
                        );
                        failures++;
                    }
                }
                publish({ loading: true });
                void read();
                return () => {
                    stale = true;
                    if (retry !== undefined) clearTimeout(retry);
                };
            },
            hidden
        );
        const shared = readable<Access>(hidden, (next) => {
            const stop = value.subscribe(next);
            return () => {
                stop();
                active.delete(target);
            };
        });
        active.set(target, shared);
        return shared.subscribe(set);
    });
}
