import type { Readable } from "svelte/store";
import { derived, get, writable } from "svelte/store";
import type { FriendRequest } from "@workadventure/messages";
import { z } from "zod";
import LL from "../../i18n/i18n-svelte";
import type { ChatRoom } from "../Chat/Connection/ChatConnection";
import type { FriendsState } from "../Chat/Stores/FriendsStore";
import { friendsStore } from "../Chat/Stores/FriendsStore";
import { openDirectChatRoom, sendToDirectChat } from "../Chat/Utils";
import { waitForDirectRoom } from "../Chat/Connection/waitForDirectRoom";
import { botApiService } from "../external-modules/bots/services/BotApiService";
import { closeHomeSheet, homeSheetStore } from "./HomeSheets";
import { homeToastStore } from "./HomeToast";
import type { HomePerson } from "./People";
import { acceptFriend, actOnFriend } from "./PersonActions";

/**
 * People you don't know who want something of you: to be friends, or to chat. Someone you don't know can send one
 * message, which waits here until you accept, ignore or block. Orbit keeps those messages and holds the rule
 * (lib/chat-requests.ts there); no chat between the two exists before the answer, and neither learns the other's address.
 */

const named = z.object({ id: z.string(), uuid: z.string(), name: z.string() });
const chatRequests = z.object({
    /** Waiting for your answer, newest first. */
    incoming: z.array(
        named.extend({
            text: z.string(),
            at: z.string(),
            woka: z.array(z.string()).catch([]),
            sharedWorld: z.string().nullish(),
        })
    ),
    /** The ones you asked, and that have not answered. Being ignored looks the same. */
    asked: z.array(named.extend({ text: z.string(), at: z.string(), woka: z.array(z.string()).catch([]) })),
    /** Yours that were just accepted: your message goes out as the first of the chat. */
    accepted: z.array(named.extend({ chatId: z.string() })).catch([]),
    /** How long the one message may be. Super admins set it. */
    longest: z.number().catch(300),
});
export type ChatRequests = z.infer<typeof chatRequests>;
const delivery = z.object({ chatId: z.string(), text: z.string() });
const acceptedAnswer = z.object({ chatId: z.string() });

export interface ContactRequest {
    kind: "friend" | "chat";
    /** Its own id, for a list. */
    key: string;
    person: HomePerson;
    /** What they wrote, when they want to chat. */
    text?: string;
    sharedWorld?: string;
    at: string;
}

/** A web address, as most people write one. Orbit holds the rule and knows more endings: this one only says it early. */
const LINK =
    /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|(?:^|[^\w@.-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|app|me|co|ai|dev|link|page|gg|ly|kw|sa|ae)(?![\w-])/i;
export const hasLink = (text: string): boolean => LINK.test(text);

const NONE: ChatRequests = { incoming: [], asked: [], accepted: [], longest: 300 };
const chats = writable<ChatRequests>(NONE);
/** Answered on this device, and hidden at once: the server's list follows. */
const answered = writable<ReadonlySet<string>>(new Set());

export const longestQuestionStore: Readable<number> = derived(chats, ({ longest }) => longest);

export interface AskedPerson {
    id: string;
    person: HomePerson;
    text: string;
    at: string;
}

/** The ones you asked to chat, by account id: they can't be asked again until they answer. */
export const askedToChatStore: Readable<ReadonlyMap<string, AskedPerson>> = derived(
    chats,
    ($chats) =>
        new Map(
            $chats.asked.map((asked): [string, AskedPerson] => [
                asked.uuid,
                { id: asked.id, person: stranger(asked, asked.woka), text: asked.text, at: asked.at },
            ])
        )
);

function stranger(from: Pick<FriendRequest, "uuid" | "name">, woka: string[]): HomePerson {
    const unknown = { online: false, friend: false, known: false, reachable: false, invitable: false };
    return { uuid: from.uuid, name: from.name, woka, ...unknown };
}

/** Everyone who waits for an answer, the newest first. Someone who wants both has two. */
export function contactRequests(
    friends: FriendsState,
    chats: ChatRequests,
    answered: ReadonlySet<string>
): ContactRequest[] {
    const asFriends = (friends.status === "signedOut" ? undefined : friends.list)?.incoming ?? [];
    return [
        ...asFriends.map(
            (request): ContactRequest => ({
                kind: "friend",
                key: `friend-${request.uuid}`,
                person: stranger(
                    request,
                    request.characterTextures.map((texture) => texture.url)
                ),
                sharedWorld: request.sharedWorld || undefined,
                at: request.at,
            })
        ),
        ...chats.incoming.map(
            (request): ContactRequest => ({
                kind: "chat",
                key: request.id,
                person: stranger(request, request.woka),
                text: request.text,
                sharedWorld: request.sharedWorld ?? undefined,
                at: request.at,
            })
        ),
    ]
        .filter(({ key }) => !answered.has(key))
        .sort((a, b) => b.at.localeCompare(a.at));
}

export const contactRequestsStore: Readable<ContactRequest[]> = derived(
    [friendsStore, chats, answered],
    ([$friends, $chats, $answered]) => contactRequests($friends, $chats, $answered)
);

let reads = 0;

/** Read when a list that shows them opens, and each time Orbit says something about people changed. */
export async function refreshChatRequests(): Promise<void> {
    const mine = ++reads;
    let read: ChatRequests;
    try {
        read = chatRequests.parse(await botApiService.getChatRequests());
    } catch (error) {
        // An Orbit without them, or out of reach: what is known stays.
        console.info("Could not read the chat requests", error);
        return;
    }
    if (mine !== reads) return;
    chats.set(read);
    for (const { id, chatId } of read.accepted) {
        sendFirstMessage(id, chatId).catch((error: unknown) =>
            console.error("Could not send the first message", error)
        );
    }
}

const sending = new Set<string>();

/**
 * Your message was accepted: it goes out as the first one of the chat, once, from whichever of your devices gets to it
 * first. The one who accepted is opening the chat at this moment, and two chats must not be made.
 */
async function sendFirstMessage(id: string, chatId: string): Promise<void> {
    if (sending.has(id)) return;
    sending.add(id);
    try {
        await waitForDirectRoom(chatId);
        const mine = delivery.safeParse(await botApiService.answerChatRequest(id, "deliver"));
        if (!mine.success) return;
        const send = async (room: ChatRoom) => {
            if (room.sendMessageTracked) await room.sendMessageTracked(mine.data.text);
            else room.sendMessage(mine.data.text);
        };
        const sent = await sendToDirectChat(mine.data.chatId, send, { show: false });
        await botApiService.answerChatRequest(id, sent ? "delivered" : "release");
    } finally {
        sending.delete(id);
    }
}

const REFUSALS = new Map<unknown, "notAccepting" | "tooMany" | "noLinks" | "tooLong">([
    ["not_accepting_requests", "notAccepting"],
    ["too_many_open_requests", "tooMany"],
    ["no_links", "noLinks"],
    ["text_too_long", "tooLong"],
]);

/** Sends the one message someone you don't know can get. Says whether it went. */
export async function askToChat(person: HomePerson, text: string): Promise<boolean> {
    const words = get(LL).home;
    try {
        await botApiService.askToChat(person.uuid, text);
    } catch (error) {
        console.warn("Could not ask to chat", error);
        const code = (error as { code?: unknown } | undefined)?.code;
        if (code === "asked_you" || code === "already_asked") {
            // What is known here is behind: their message waits for your answer, or yours for theirs.
            await refreshChatRequests();
            if (code === "asked_you") homeSheetStore.open({ kind: "requests" });
            return code === "already_asked";
        }
        const known = REFUSALS.get(code);
        homeToastStore.show(known ? words.ask[known]({ name: person.name }) : words.people.failed());
        return false;
    }
    await refreshChatRequests();
    return true;
}

export async function takeBackQuestion(person: HomePerson): Promise<void> {
    const words = get(LL).home;
    const asked = get(askedToChatStore).get(person.uuid);
    if (!asked) return;
    try {
        await botApiService.answerChatRequest(asked.id, "takeBack");
        homeToastStore.show(words.ask.takenBack());
    } catch (error) {
        console.warn("Could not take the message back", error);
        homeToastStore.show(words.people.failed());
    }
    await refreshChatRequests();
}

function hide(key: string): void {
    answered.update((keys) => new Set([...keys, key]));
}
function bringBack(key: string): void {
    answered.update((keys) => new Set([...keys].filter((other) => other !== key)));
}

/** Friends, or a chat that opens. */
export async function acceptRequest(request: ContactRequest): Promise<void> {
    const words = get(LL).home;
    const { person } = request;
    if (request.kind === "friend") {
        await acceptFriend(person);
        return;
    }
    try {
        const { chatId } = acceptedAnswer.parse(await botApiService.answerChatRequest(request.key, "accept"));
        hide(request.key);
        closeHomeSheet();
        await openDirectChatRoom(chatId);
    } catch (error) {
        console.warn("Could not accept", error);
        homeToastStore.show(words.people.failed());
    }
    await refreshChatRequests();
}

/** The request goes, and nobody is told. It can be brought back while the line about it is there: only then it is done. */
export function ignoreRequest(request: ContactRequest): void {
    const words = get(LL).home.requests;
    hide(request.key);
    homeToastStore.show(
        words.ignored(),
        { label: words.undo(), run: () => bringBack(request.key) },
        // Not brought back.
        () => {
            const ignoring =
                request.kind === "friend"
                    ? actOnFriend(request.person, "ignore")
                    : botApiService.answerChatRequest(request.key, "ignore").then(() => true);
            ignoring
                .then((done) => {
                    if (!done) bringBack(request.key);
                    return refreshChatRequests();
                })
                .catch((error: unknown) => {
                    console.warn("Could not ignore", error);
                    bringBack(request.key);
                    homeToastStore.show(get(LL).home.people.failed());
                });
        }
    );
}

/** They can't write to you, invite you over or ask to be friends, and are not told. */
export async function blockPerson(person: HomePerson): Promise<void> {
    if (!(await actOnFriend(person, "block"))) return;
    homeSheetStore.set(get(contactRequestsStore).length > 0 ? { kind: "requests" } : undefined);
    homeToastStore.show(get(LL).home.requests.blocked({ name: person.name }));
    await refreshChatRequests();
}
