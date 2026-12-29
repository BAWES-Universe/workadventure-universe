import { derived, writable } from "svelte/store";
import { v4 as uuid } from "uuid";

interface ErrorMessage {
    id: string | undefined;
    closable: boolean; // Whether it can be closed by a user action or not
    message: string | number | boolean | undefined;
}

/** What a warning card shows beside its words: which icon, and the one button that fixes it, when there is one. */
export type WarningIcon = "camera" | "edit" | "signIn" | "app" | "key" | "files" | "call";
export interface WarningAction {
    label: string;
    run: () => void;
}
interface WarningExtras {
    /** The short line in bold; the message goes under it. Without one the message is the card's only line. */
    title?: string;
    icon?: WarningIcon;
    action?: WarningAction;
}
export type WarningMessage = ErrorMessage & WarningExtras & { id: string; message: string; stays?: boolean };

/**
 * A store that contains a list of error messages to be displayed.
 */
function createErrorStore() {
    const { subscribe, update } = writable<ErrorMessage[]>([]);

    return {
        subscribe,
        addErrorMessage: (
            e: string | Error,
            options?: {
                closable?: boolean;
                id?: string;
            }
        ): void => {
            update((messages: ErrorMessage[]) => {
                let message: string;
                if (e instanceof Error) {
                    message = e.message;
                } else {
                    message = e;
                }

                if (!messages.find((errorMessage) => errorMessage.message === message)) {
                    messages.push({
                        message,
                        closable: options?.closable ?? true,
                        id: options?.id,
                    });
                }

                return messages;
            });
        },
        clearMessageById: (id: string): void => {
            update((messages: ErrorMessage[]) => {
                return messages.filter((message) => message.id !== id);
            });
        },
        clearClosableMessages: (): void => {
            update((messages: ErrorMessage[]) => {
                return messages.filter((message) => !message.closable);
            });
        },
    };
}

export const errorStore = createErrorStore();

export const hasClosableMessagesInErrorStore = derived(errorStore, ($errorStore) => {
    const closableMessage = $errorStore.find((errorMessage) => errorMessage.closable);
    return !!closableMessage;
});

/** How long a routine warning stays on the card before it clears by itself. */
export const ROUTINE_WARNING_MS = 10000;

/**
 * The warnings waiting to be read. One card shows the last of them, stacked on the others, and a tap shows them all
 * (game, decision 109). A routine one clears by itself
 * after ROUTINE_WARNING_MS in sight; one marked `stays` (the person has to do something) is there until they close it.
 * Routine ones come first, so none of them waits under one that stays and shows long after it was true.
 */
function createWarningMessageStore() {
    const { subscribe, update } = writable<WarningMessage[]>([]);

    // The countdown runs for the warning on the card only, and only while the card can be seen, so none clears unread
    let held = false;
    let shown: WarningMessage | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedId: string | undefined;

    function close(id: string): void {
        change((messages) => messages.filter((message) => message.id !== id));
    }

    function change(next: (messages: WarningMessage[]) => WarningMessage[]): void {
        update((messages) => {
            const result = next(messages);
            shown = result[result.length - 1];
            return result;
        });
        retime();
    }

    function retime(): void {
        const id = !held && shown && !shown.stays ? shown.id : undefined;
        if (id === timedId) return;
        clearTimeout(timer);
        timedId = id;
        if (id !== undefined) timer = setTimeout(() => close(id), ROUTINE_WARNING_MS);
    }

    return {
        subscribe,
        close,
        clearAll: (): void => change(() => []),
        /** Another card lies over the warning card: the countdown waits, and starts again once it can be seen. */
        hold: (value: boolean): void => {
            held = value;
            retime();
        },
        addWarningMessage: (
            e: string | Error,
            options?: WarningExtras & {
                closable?: boolean;
                id?: string;
                /** The person has to do something: it stays until they close it. */
                stays?: boolean;
            }
        ): void => {
            change((messages: WarningMessage[]) => {
                const message = e instanceof Error ? e.message : e;
                const id = options?.id ?? uuid();
                const title = options?.title;
                // Two cards may share a line under different titles (two Apps to carry on with): both are kept
                const same =
                    messages.find((other) => other.id === id) ??
                    messages.find((other) => other.message === message && other.title === title);
                // Said again: the same warning comes back on the card, and a routine one gets its whole while again
                if (same && same.id === timedId) {
                    clearTimeout(timer);
                    timedId = undefined;
                }
                // Under its own id, the same trouble has moved on (a call that was slow has failed): what is said now
                // is what the card says, and how long it stays
                const said =
                    same && same.id !== options?.id
                        ? { ...same, stays: same.stays || options?.stays, action: options?.action ?? same.action }
                        : {
                              message,
                              title,
                              icon: options?.icon,
                              action: options?.action,
                              closable: options?.closable ?? true,
                              id,
                              stays: options?.stays,
                          };
                const all = [...messages.filter((other) => other !== same), said];
                // The card shows the last: those that stay go under the routine ones
                return [...all.filter((other) => other.stays), ...all.filter((other) => !other.stays)];
            });
        },
    };
}
export const warningMessageStore = createWarningMessageStore();
