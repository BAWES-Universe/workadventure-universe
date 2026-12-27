/* eslint-disable no-await-in-loop -- the tests wait for the screen to settle, one step after another */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, readable, writable } from "svelte/store";

vi.hoisted(() => {
    // Bricks are told apart by their chat server, which must be the game's own (BotChatStatus.botIdFromChatId)
    (window as unknown as { env: Record<string, unknown> }).env = { MATRIX_DOMAIN: "chat.test" };
});

const ME = "@me:chat.test";
const world = vi.hoisted(() => ({ directRooms: [] as unknown[], rooms: [] as unknown[] }));
const artifacts = vi.hoisted(() => ({ opened: undefined as unknown, fail: false }));

vi.mock("../../../Phaser/Game/GameManager", async () => {
    const { readable: store } = await import("svelte/store");
    return {
        gameManager: {
            get chatConnection() {
                return { directRooms: store(world.directRooms), rooms: store(world.rooms), folders: store([]) };
            },
            getCurrentGameScene: () => {
                throw new Error("no map yet");
            },
        },
    };
});
vi.mock("../../../Connection/LocalUserStore", () => ({ localUserStore: { getChatId: () => "@me:chat.test" } }));
vi.mock("../../Stores/AreaPresenceStore", async () => {
    const { readable: store } = await import("svelte/store");
    return { areaChatRooms: { hiddenRoomIds: store(new Set<string>()) } };
});
vi.mock("../../Stores/ChatPeopleLookup", () => ({
    currentChatPeople: () => undefined,
    requestChatPerson: () => undefined,
}));
vi.mock("../../Stores/ChatUserWokaStore", () => ({
    createWokaByChatIdStore: () => undefined,
    createNameByChatIdStore: () => undefined,
    createColourByChatIdStore: () => undefined,
    personColour: () => undefined,
    personName: (names: Map<string, string>, chatId: string | undefined, roomName: string) =>
        (chatId ? names.get(chatId) : undefined) ?? roomName,
    personPicture: (_wokas: unknown, _chatId: unknown, account: unknown) => account,
}));
vi.mock("../../Components/OneList/OneListStore", async () => {
    const { readable: store } = await import("svelte/store");
    return { directRoomsWithStore: () => store([]) };
});
const bricks = vi.hoisted(() => ({ byChatId: new Map<string, unknown>() }));
vi.mock("../../Bricks/MyBricksStore", async () => {
    const { readable: store } = await import("svelte/store");
    return {
        brickPicture: () => undefined,
        myBricksByChatId: {
            subscribe: (run: (value: Map<string, unknown>) => void) => {
                run(bricks.byChatId);
                return () => undefined;
            },
        },
        myDeletedBrickChatIds: store(new Set<string>()),
        withMyBricks: (people: unknown) => people,
    };
});
vi.mock("../../../Artifacts/ArtifactApi", () => ({
    fetchArtifact: () => (artifacts.fail ? Promise.reject(new Error("offline")) : Promise.resolve(artifacts.opened)),
    artifactLink: (id: string) => `https://orbit.test/a/${id}`,
}));

import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../i18n/i18n-svelte";
import { chatDoneToastStore } from "../../../Stores/ChatDoneToastStore";
import SendToHost from "../../../Artifacts/SendToHost.svelte";
import { closeForward, forwardRequest, openForward } from "../forwardStore";
import type { ForwardMaterial } from "../forward";
import { PartialForwardError } from "../forwardWire";

const MY_BRICK = "@bot_nudge:chat.test";
const OTHER_BRICK = "@bot_theirs:chat.test";

function room(id: string, type: "direct" | "multiple", name: string, memberIds: string[], timestamp = 0) {
    return {
        id,
        type,
        name: readable(name),
        members: readable(memberIds.map((memberId) => ({ id: memberId }))),
        lastMessageTimestamp: timestamp,
        pictureStore: readable(undefined),
        sendForwardOrThrow: vi.fn().mockResolvedValue(undefined),
    };
}
type Room = ReturnType<typeof room>;

const settle = async () => {
    for (let i = 0; i < 5; i++) await tick();
    await Promise.resolve();
    await tick();
};

const q = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const all = (testId: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`));
const rowFor = (name: string) => all("sendToRow").find((row) => row.textContent?.includes(name));
const sendButton = () => q("forwardSend") as HTMLButtonElement;

const words: ForwardMaterial = { kind: "text", words: "Found 3 under 120 KD. Cheapest: Pegasus, 96 KD.", files: [] };

let view: SendToHost | undefined;
async function show(material: ForwardMaterial, rooms: Room[] = []) {
    world.directRooms = rooms.filter((one) => one.type === "direct");
    world.rooms = rooms.filter((one) => one.type === "multiple");
    const target = document.createElement("div");
    document.body.appendChild(target);
    view = new SendToHost({ target });
    openForward({ material });
    await settle();
}

async function typeNote(text: string) {
    const input = q("forwardNote") as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event("input"));
    await settle();
}

describe("the Forward sheet", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        closeForward();
        chatDoneToastStore.set(undefined);
        bricks.byChatId = new Map();
        artifacts.opened = undefined;
        artifacts.fail = false;
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    const rooms = () => {
        bricks.byChatId = new Map([[MY_BRICK, { id: "nudge", name: "Email Brick", characterTextureId: null }]]);
        return {
            email: room("r1", "direct", "raw", [ME, MY_BRICK], 40),
            theirs: room("r2", "direct", "Noor's Brick", [ME, OTHER_BRICK], 30),
            sara: room("r3", "direct", "Sara", [ME, "@sara:chat.test"], 20),
            trip: room("r4", "multiple", "Family trip", [ME, "@a:chat.test", "@b:chat.test"], 10),
        };
    };

    it("lists Bricks first with who they belong to, then friends and groups, and shows the message at the foot", async () => {
        const r = rooms();
        await show(words, [r.sara, r.trip, r.email, r.theirs]);
        expect(all("sendToRow").map((row) => row.querySelector("b")?.textContent)).toEqual([
            "Email Brick",
            "Noor's Brick",
            "Sara",
            "Family trip",
        ]);
        expect(rowFor("Email Brick")?.textContent).toContain("Your Brick");
        expect(rowFor("Noor's Brick")?.textContent).toContain("Someone else's Brick");
        expect(rowFor("Family trip")?.textContent).toContain("3 people");
        expect(q("forwardPreview")?.textContent).toContain("Found 3 under 120 KD");
        expect(q("forwardSheet")?.textContent).toContain("Forward to");
        // No big preview on top and no "Forward to n" button: the foot has the field and Send
        expect((q("forwardNote") as HTMLInputElement).placeholder).toBe("Add a message (optional)");
    });

    it("counts the ticked chats in Send, which waits for the first tick", async () => {
        const r = rooms();
        await show(words, [r.email, r.sara]);
        expect(sendButton().disabled).toBe(true);
        expect(sendButton().textContent).toContain("Send (0)");
        rowFor("Email Brick")?.click();
        rowFor("Sara")?.click();
        await settle();
        expect(sendButton().disabled).toBe(false);
        expect(sendButton().textContent).toContain("Send (2)");
        expect(rowFor("Sara")?.getAttribute("aria-checked")).toBe("true");
        rowFor("Sara")?.click();
        await settle();
        expect(sendButton().textContent).toContain("Send (1)");
    });

    it("refuses a sixth chat with one short line, and takes a tick back to make room", async () => {
        const six = Array.from({ length: 6 }, (_, index) =>
            room(`c${index}`, "direct", `Friend ${index}`, [ME, `@f${index}:chat.test`], 60 - index)
        );
        await show(words, six);
        six.slice(0, 5).forEach((_, index) => rowFor(`Friend ${index}`)?.click());
        await settle();
        expect(sendButton().textContent).toContain("Send (5)");
        rowFor("Friend 5")?.click();
        await settle();
        expect(q("forwardLimit")?.textContent).toContain("You can forward to 5 chats at once");
        expect(sendButton().textContent).toContain("Send (5)");
        rowFor("Friend 0")?.click();
        await settle();
        expect(q("forwardLimit")).toBeNull();
        rowFor("Friend 5")?.click();
        await settle();
        expect(sendButton().textContent).toContain("Send (5)");
        expect(rowFor("Friend 5")?.getAttribute("aria-checked")).toBe("true");
    });

    it("sends one forward to each ticked chat, in order, with the note, and says who got it", async () => {
        const r = rooms();
        await show(words, [r.email, r.sara]);
        rowFor("Email Brick")?.click();
        rowFor("Sara")?.click();
        await typeNote("  Draft a booking email for this ");
        sendButton().click();
        await settle();
        expect(r.email.sendForwardOrThrow).toHaveBeenCalledExactlyOnceWith(words, "  Draft a booking email for this ");
        expect(r.sara.sendForwardOrThrow).toHaveBeenCalledExactlyOnceWith(words, "  Draft a booking email for this ");
        expect(get(chatDoneToastStore)).toBeTruthy();
        expect(q("forwardSheet")).toBeNull();
        expect(get(forwardRequest)).toBeUndefined();
    });

    it("names the chats that did not get it and tries only those again", async () => {
        const r = rooms();
        r.sara.sendForwardOrThrow.mockRejectedValueOnce(new Error("offline"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(words, [r.email, r.sara]);
        rowFor("Email Brick")?.click();
        rowFor("Sara")?.click();
        await settle();
        sendButton().click();
        await settle();
        expect(q("forwardFailed")?.textContent).toBe("Forwarded to Email Brick, but not to Sara. Try again.");
        (q("forwardRetry") as HTMLButtonElement).click();
        await settle();
        expect(r.email.sendForwardOrThrow).toHaveBeenCalledTimes(1);
        expect(r.sara.sendForwardOrThrow).toHaveBeenCalledTimes(2);
        expect(q("forwardSheet")).toBeNull();
    });

    it("says nothing was sent when no chat took it", async () => {
        const r = rooms();
        r.sara.sendForwardOrThrow.mockRejectedValueOnce(new Error("offline"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(words, [r.sara]);
        rowFor("Sara")?.click();
        await settle();
        sendButton().click();
        await settle();
        expect(q("forwardFailed")?.textContent).toBe("Could not forward. Nothing was sent. Try again.");
    });

    it("says only part went when a chat got some of the files, and not that nothing was sent", async () => {
        const r = rooms();
        r.sara.sendForwardOrThrow.mockRejectedValueOnce(new PartialForwardError(new Error("offline")));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(words, [r.sara]);
        rowFor("Sara")?.click();
        await settle();
        sendButton().click();
        await settle();
        expect(q("forwardFailed")?.textContent).toBe(
            "Only part of it was forwarded to Sara. Try again to send the rest."
        );
    });

    it("says apart what went whole, what went in part and what did not go, when the three happen together", async () => {
        const r = rooms();
        r.sara.sendForwardOrThrow.mockRejectedValueOnce(new PartialForwardError(new Error("offline")));
        r.trip.sendForwardOrThrow.mockRejectedValueOnce(new Error("offline"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(words, [r.email, r.sara, r.trip]);
        rowFor("Email Brick")?.click();
        rowFor("Sara")?.click();
        rowFor("Family trip")?.click();
        await settle();
        sendButton().click();
        await settle();
        expect(q("forwardFailed")?.textContent).toBe(
            "Forwarded to Email Brick, but not to Family trip. Try again. Only part of it was forwarded to Sara. Try again to send the rest."
        );
    });

    it("names the chats that got nothing too when another chat got only part, and does not say nothing was sent", async () => {
        const r = rooms();
        r.sara.sendForwardOrThrow.mockRejectedValueOnce(new PartialForwardError(new Error("offline")));
        r.trip.sendForwardOrThrow.mockRejectedValueOnce(new Error("offline"));
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(words, [r.sara, r.trip]);
        rowFor("Sara")?.click();
        rowFor("Family trip")?.click();
        await settle();
        sendButton().click();
        await settle();
        expect(q("forwardFailed")?.textContent).toBe(
            "Not forwarded to Family trip. Only part of it was forwarded to Sara. Try again to send the rest."
        );
    });

    it("does not send a note that makes the message too long to forward, and says so", async () => {
        const r = rooms();
        await show({ kind: "text", words: "a".repeat(22_000), files: [] }, [r.sara]);
        rowFor("Sara")?.click();
        await typeNote('"'.repeat(1_000));
        expect(q("forwardNoteTooLong")?.textContent).toBe(
            "This message and your note are too long to forward together. Shorten the note."
        );
        expect(sendButton().disabled).toBe(true);
        await typeNote("");
        expect(q("forwardNoteTooLong")).toBeNull();
        expect(sendButton().disabled).toBe(false);
    });

    it("sends the note as it was when Send was pressed, to every chat and on every try again", async () => {
        const r = rooms();
        let fail: (error: Error) => void = () => undefined;
        r.sara.sendForwardOrThrow.mockImplementationOnce(
            () =>
                new Promise<void>((_resolve, reject) => {
                    fail = reject;
                })
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(words, [r.email, r.sara]);
        rowFor("Email Brick")?.click();
        rowFor("Sara")?.click();
        await typeNote("First note");
        sendButton().click();
        await settle();
        // The field is shut while it sends, and a change that still got in is not sent
        expect((q("forwardNote") as HTMLInputElement).disabled).toBe(true);
        await typeNote("Changed while sending");
        fail(new Error("offline"));
        await settle();
        (q("forwardRetry") as HTMLButtonElement).click();
        await settle();
        expect(r.email.sendForwardOrThrow).toHaveBeenCalledExactlyOnceWith(words, "First note");
        expect(r.sara.sendForwardOrThrow).toHaveBeenNthCalledWith(1, words, "First note");
        expect(r.sara.sendForwardOrThrow).toHaveBeenNthCalledWith(2, words, "First note");
    });

    it("does not list a chat the person may not post in", async () => {
        const r = rooms();
        (r.sara as Room & { canForwardInto: () => boolean }).canForwardInto = () => false;
        await show(words, [r.email, r.sara, r.trip]);
        expect(rowFor("Sara")).toBeUndefined();
        expect(rowFor("Email Brick")).toBeDefined();
        expect(rowFor("Family trip")).toBeDefined();
    });

    it("does not list a chat that cannot take a forward", async () => {
        const r = rooms();
        (r.sara as { sendForwardOrThrow?: unknown }).sendForwardOrThrow = undefined;
        await show(words, [r.sara, r.email]);
        expect(rowFor("Sara")).toBeUndefined();
        expect(rowFor("Email Brick")).toBeDefined();
    });

    it("still tells the person when a send failed after they closed the sheet", async () => {
        const r = rooms();
        let fail: (error: Error) => void = () => undefined;
        r.sara.sendForwardOrThrow.mockImplementationOnce(
            () =>
                new Promise<void>((_resolve, reject) => {
                    fail = reject;
                })
        );
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        await show(words, [r.email, r.sara]);
        rowFor("Email Brick")?.click();
        rowFor("Sara")?.click();
        await settle();
        sendButton().click();
        await settle();
        // The sheet is closed while Sara's chat is still being sent to
        closeForward();
        await settle();
        expect(q("forwardSheet")).toBeNull();
        fail(new Error("offline"));
        await settle();
        expect(get(chatDoneToastStore)?.text).toBe("Forwarded to Email Brick, but not to Sara. Try again.");
    });

    it("counts which emojis the names mean when it says whether words are too long", async () => {
        const r = rooms();
        const emojis = Object.fromEntries(
            Array.from({ length: 50 }, (_, index) => [
                `tea_${index}`,
                { id: "a".repeat(36), universeId: "b".repeat(36) },
            ])
        );
        await show({ kind: "text", words: "a".repeat(22_000), files: [], emojis }, [r.sara]);
        expect(q("forwardTooLong")).not.toBeNull();
        expect(sendButton().disabled).toBe(true);
    });

    it("does not send words that are too long to travel, and says so", async () => {
        const r = rooms();
        await show({ kind: "text", words: "é".repeat(12_000), files: [] }, [r.sara]);
        rowFor("Sara")?.click();
        await settle();
        expect(q("forwardTooLong")?.textContent).toBe("This message is too long to forward.");
        expect(sendButton().disabled).toBe(true);
    });

    it("shows what kind of thing a picture or a voice note is when it has no words", async () => {
        const r = rooms();
        await show({ kind: "voice", words: "", files: [{ url: "blob:v", name: "Voice message" }] }, [r.sara]);
        expect(q("forwardPreview")?.textContent?.trim()).toBe("Voice");
        view?.$destroy();
        document.body.innerHTML = "";
        closeForward();
        await show(
            {
                kind: "photos",
                words: "",
                files: [
                    { url: "blob:a", name: "a.jpg" },
                    { url: "blob:b", name: "b.jpg" },
                ],
            },
            [r.sara]
        );
        expect(q("forwardPreview")?.textContent?.trim()).toBe("2 photos");
        expect(q("forwardPreview")?.querySelector("img")?.getAttribute("src")).toBe("blob:a");
    });

    describe("a document", () => {
        const document1: ForwardMaterial = {
            kind: "document",
            words: "https://orbit.test/a/d1",
            files: [],
            document: { id: "d1", version: 2, title: "Trip plan", link: "https://orbit.test/a/d1" },
        };
        const opened = (openScope: string, owner = true, published: unknown = null, followsLatest = false) => ({
            artifact: {
                id: "d1",
                title: "Trip plan",
                kind: "markdown",
                makerName: "Brick",
                version: 2,
                openScope,
                changeScope: "owner",
                chatKind: null,
                expiresAt: null,
                published,
                followsLatest,
            },
            version: { number: 2 },
            you: { owner, change: owner, manage: owner, copy: owner },
        });

        it("waits for who can open it before it can be sent, and shows its title at the foot", async () => {
            const r = rooms();
            // An older page whose link shows every change right away
            artifacts.opened = opened("link", true, null, true);
            await show(document1, [r.sara]);
            expect(q("forwardPreview")?.textContent).toContain("Trip plan");
            expect(rowFor("Sara")?.textContent).toContain("Opens in Universe. Shows every change right away.");
        });

        it("goes only where its link would open: a Just you document cannot be ticked for someone else", async () => {
            const r = rooms();
            artifacts.opened = opened("me");
            await show(document1, [r.email, r.sara]);
            expect(rowFor("Sara")?.textContent).toContain(
                "Only you can open this document, so it would not open for Sara."
            );
            expect(rowFor("Sara")?.getAttribute("aria-disabled")).toBe("true");
            rowFor("Sara")?.click();
            await settle();
            expect(sendButton().disabled).toBe(true);
            // Your own Brick still reads it
            rowFor("Email Brick")?.click();
            await settle();
            expect(sendButton().disabled).toBe(false);
            sendButton().click();
            await settle();
            expect(r.email.sendForwardOrThrow).toHaveBeenCalledTimes(1);
            expect(r.sara.sendForwardOrThrow).not.toHaveBeenCalled();
        });

        it("keeps a chat-only document to the chat it was made in: for any other chat it would open for nobody, but your own Brick still reads it", async () => {
            const r = rooms();
            artifacts.opened = opened("chat");
            await show(document1, [r.email, r.sara, r.trip]);
            for (const name of ["Sara", "Family trip"]) {
                expect(rowFor(name)?.textContent).toContain(
                    `Only people in the chat it was made in can open this document, so it would not open for ${name}.`
                );
                expect(rowFor(name)?.getAttribute("aria-disabled")).toBe("true");
            }
            rowFor("Sara")?.click();
            await settle();
            expect(sendButton().disabled).toBe(true);
            rowFor("Email Brick")?.click();
            await settle();
            expect(sendButton().disabled).toBe(false);
        });

        it("opens for the receiver what the owner published, and not for someone else's document with nothing published", async () => {
            const r = rooms();
            artifacts.opened = opened("link", true, { version: 2, at: "2026-12-01T00:00:00Z" });
            await show(document1, [r.sara]);
            expect(rowFor("Sara")?.textContent).toContain("Opens in Universe. Shows what you published.");
        });

        it("says nothing is published when a public document has no published version", async () => {
            const r = rooms();
            artifacts.opened = opened("public");
            await show(document1, [r.sara]);
            expect(rowFor("Sara")?.textContent).toContain(
                "Nothing is published yet, so it would open for nobody else."
            );
        });

        it("is not forwarded when who can open it cannot be checked", async () => {
            const r = rooms();
            artifacts.fail = true;
            vi.spyOn(console, "warn").mockImplementation(() => undefined);
            await show(document1, [r.sara]);
            expect(q("forwardUnavailable")?.textContent).toBe("You can't forward this document from here.");
            rowFor("Sara")?.click();
            await settle();
            expect(sendButton().disabled).toBe(true);
        });
    });
});

// The store alone: a new request replaces the one before it
describe("the Forward request", () => {
    it("is nothing until a message asks, and nothing again once closed", () => {
        const store = writable<number | undefined>(undefined);
        expect(get(store)).toBeUndefined();
        expect(get(forwardRequest)).toBeUndefined();
        openForward({ material: words });
        expect(get(forwardRequest)?.material).toBe(words);
        closeForward();
        expect(get(forwardRequest)).toBeUndefined();
    });
});
