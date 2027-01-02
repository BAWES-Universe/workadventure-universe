import { derived, get, type Readable } from "svelte/store";
import type { ChatMessage } from "../../../Connection/ChatConnection";
import { selectedChatMessageToEdit, selectedChatMessageToReply } from "../../../Stores/ChatStore";
import { notificationPlayingStore } from "../../../../Stores/NotificationStore";
import { showCopiedPill } from "../../../Stores/CopiedPillStore";
import LL from "../../../../../i18n/i18n-svelte";
import { showFloatingUi } from "../../../../Utils/svelte-floatingui-show";
import LazyEmote from "../../../../Components/EmoteMenu/LazyEmote.svelte";
import type { PickedEmoji } from "../../../../Components/EmojiPicker/emojiData";
import { pinActionOf, type PinAction } from "../Details/Pins";
import { openSendTo } from "../../../../Artifacts/sendToStore";
import { fileFromAddress } from "../../../../Artifacts/fileFromAddress";
import { captureFileAddress, isLaterAddress } from "../../../../FileViewer/laterFiles";
import { forwardMaterialOf } from "../../../Forward/forward";
import { openForward } from "../../../Forward/forwardStore";
import { getCopyableText, getSaveableFiles, pageCodeFile, type SaveableFile } from "./messageActions";
import { saveFiles } from "./saveFiles";

export interface AvailableActions {
    react: boolean;
    reply: boolean;
    copyText: string | undefined;
    files: SaveableFile[];
    /** "Code", for a web page file whose card only opens it running. */
    code: SaveableFile | undefined;
    /** Forward: the message goes on to up to five chats, as the person's own message marked "Forwarded". */
    forward: boolean;
    edit: boolean;
    delete: boolean;
    /** Pin or Unpin, for someone who may pin in this chat. */
    pin: PinAction | undefined;
}

/** The actions a message offers, the same in the hover bar, the press-and-hold menu and the right-click menu. */
export function availableActions(message: ChatMessage): Readable<AvailableActions> {
    return derived(
        [message.content, message.canReact, message.canReply, message.canDelete, pinActionOf(message)],
        ([$content, $canReact, $canReply, $canDelete, $pin]) => ({
            react: $canReact,
            reply: $canReply,
            copyText: getCopyableText(message.type, $content),
            files: getSaveableFiles(message.type, $content),
            code: pageCodeFile(message, message.type, $content),
            forward: message.forwardable === true && forwardMaterialOf(message, $content) !== undefined,
            // A forwarded message is not edited: its words are a copy, and the note is the person's own
            edit: message.isMyMessage && message.type === "text" && $content.forwarded === undefined,
            delete: $canDelete,
            pin: $pin,
        })
    );
}

function fileForSheet(file: SaveableFile): () => Promise<File> {
    const address = captureFileAddress(file.url);
    return async () => fileFromAddress(await address(), file.name);
}

/** Opens "Send to…" for a chat file: it is read when Send is pressed, the same way Save reads it. */
export function sendFileTo(file: SaveableFile): void {
    openSendTo({ fileName: file.name, makeFile: fileForSheet(file) });
}

/** Opens the Forward sheet for a message: its words and files are copied when Send is pressed. */
export function forwardMessage(message: ChatMessage): void {
    const material = forwardMaterialOf(message, get(message.content));
    if (!material) return;
    for (const file of material.files) {
        if (isLaterAddress(file.url)) file.makeFile = fileForSheet(file);
    }
    openForward({ material });
}

export function hasAnyAction(actions: AvailableActions): boolean {
    return (
        actions.react ||
        actions.reply ||
        actions.copyText !== undefined ||
        actions.files.length > 0 ||
        actions.code !== undefined ||
        actions.forward ||
        actions.edit ||
        actions.delete ||
        actions.pin !== undefined
    );
}

export function reactTo(message: ChatMessage, emoji: string): void {
    // An emoji already on the message toggles like its chip: picking your own reaction again takes it back.
    const existing = message.reactions.get(emoji);
    if (existing) {
        existing.react();
        return;
    }
    message.addReaction(emoji).catch((error) => console.error(error));
}

export function replyTo(message: ChatMessage): void {
    selectedChatMessageToEdit.set(null);
    selectedChatMessageToReply.set(message);
    // Straight to typing the reply, like other chat apps.
    document.querySelector<HTMLElement>("[data-testid=messageInput]")?.focus();
}

export function editMessage(message: ChatMessage): void {
    selectedChatMessageToReply.set(null);
    selectedChatMessageToEdit.set(message);
}

export function deleteMessage(message: ChatMessage): void {
    message.remove();
}

export async function copyText(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        showCopiedPill();
    } catch (error) {
        console.warn("Could not copy the message text", error);
    }
}

export async function saveMessageFiles(files: SaveableFile[]): Promise<void> {
    const result = await saveFiles(files);
    if (result === "failed") {
        notificationPlayingStore.playNotification(get(LL).chat.messageActions.saveFailed());
    } else if (result === "partial") {
        notificationPlayingStore.playNotification(get(LL).chat.messageActions.savePartial());
    }
}

/** Opens the full emoji picker next to a message; picking an emoji reacts with it. Returns a function that closes it. */
export function openReactionPicker(message: ChatMessage, anchor: Element, onClosed?: () => void): () => void {
    let destroy: (() => void) | undefined = undefined;
    const close = () => {
        if (!destroy) return;
        destroy();
        destroy = undefined;
        onClosed?.();
    };
    destroy = showFloatingUi(
        anchor,
        LazyEmote,
        {
            onPick: ({ emoji }: PickedEmoji) => {
                reactTo(message, emoji);
                close();
            },
            onClose: close,
        },
        { placement: "top-end" },
        8,
        false
    );
    return close;
}
