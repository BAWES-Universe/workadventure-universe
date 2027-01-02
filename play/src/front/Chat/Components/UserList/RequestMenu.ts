import type { ComponentType } from "svelte";
import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import { IconForbid, IconMessage } from "@wa-icons";

export interface RequestMenuItem {
    key: string;
    label: string;
    icon: ComponentType;
    danger?: boolean;
    act: () => void;
}

/** The ⋮ of a request waiting for you, in Requests and on the card it arrives with: Message first, then Block. */
export function requestMenuItems(
    name: string,
    ll: TranslationFunctions,
    /** Undefined where there is no chat to write in. */
    messageFirst: (() => void) | undefined,
    block: () => void
): RequestMenuItem[] {
    const items: RequestMenuItem[] = [];
    if (messageFirst) {
        items.push({
            key: "message-first",
            label: ll.chat.friends.messageFirst(),
            icon: IconMessage,
            act: messageFirst,
        });
    }
    items.push({
        key: "block",
        label: ll.chat.friends.blockUser({ userName: name }),
        icon: IconForbid,
        danger: true,
        act: block,
    });
    return items;
}
