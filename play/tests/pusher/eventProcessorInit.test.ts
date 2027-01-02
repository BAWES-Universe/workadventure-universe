import { describe, it, expect } from "vitest";
import { Permission } from "@workadventure/shared-utils/src/Permissions/permissions";
import type { SpaceUserExtended } from "../../src/pusher/models/Space";
import { eventProcessor } from "../../src/pusher/models/eventProcessorInit";

function spaceUser(spaceUserId: string, tags: string[], permissions?: string, uuid?: string): SpaceUserExtended {
    return {
        spaceUserId,
        uuid,
        name: spaceUserId,
        lowercaseName: spaceUserId,
        tags,
        permissions,
    } as unknown as SpaceUserExtended;
}

describe("eventProcessorInit", () => {
    describe("kickOffUser", () => {
        const kickOffUser = { $case: "kickOffUser" as const, kickOffUser: {} };
        const speaker = spaceUser("speaker", []);

        it("lets an admin kick off a user", () => {
            expect(eventProcessor.processPrivateEvent(kickOffUser, spaceUser("admin", ["admin"]), speaker)).toEqual(
                kickOffUser
            );
        });

        it("refuses a kick from a player who is not an admin", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(kickOffUser, spaceUser("player", ["member", "editor"]), speaker)
            ).toThrow("Needs the Moderate calls permission to kick someone off a call");
        });

        it("follows the permissions Orbit sent over the tags", () => {
            const moderate = String(1 << Permission.MODERATE_CALLS);
            expect(
                eventProcessor.processPrivateEvent(kickOffUser, spaceUser("moderator", ["member"], moderate), speaker)
            ).toEqual(kickOffUser);
            expect(() =>
                eventProcessor.processPrivateEvent(kickOffUser, spaceUser("demoted", ["admin"], "0"), speaker)
            ).toThrow("Needs the Moderate calls permission");
        });
    });

    describe("individual mute", () => {
        const receiver = spaceUser("receiver", []);

        it.each([
            ["muteAudio", { $case: "muteAudio" as const, muteAudio: { force: true } }],
            ["muteVideo", { $case: "muteVideo" as const, muteVideo: { force: true } }],
        ])("%s from a player who is not an admin stays a request, whatever the browser sent", (_name, event) => {
            const processed = eventProcessor.processPrivateEvent(event, spaceUser("player", ["member"]), receiver);
            const force = processed.$case === "muteAudio" ? processed.muteAudio.force : undefined;
            const forceVideo = processed.$case === "muteVideo" ? processed.muteVideo.force : undefined;
            expect(force ?? forceVideo).toBe(false);
        });

        it.each([
            ["muteAudio", { $case: "muteAudio" as const, muteAudio: { force: false } }],
            ["muteVideo", { $case: "muteVideo" as const, muteVideo: { force: false } }],
        ])("%s from an admin is imposed", (_name, event) => {
            const processed = eventProcessor.processPrivateEvent(event, spaceUser("admin", ["admin"]), receiver);
            const force = processed.$case === "muteAudio" ? processed.muteAudio.force : undefined;
            const forceVideo = processed.$case === "muteVideo" ? processed.muteVideo.force : undefined;
            expect(force ?? forceVideo).toBe(true);
        });
    });
    describe("botReplyLimit", () => {
        const card = {
            $case: "botReplyLimit" as const,
            botReplyLimit: {
                limit: "universe-ai",
                resetsAt: "2026-10-27T20:20:00.000Z",
                who: "member",
                botId: "b-1",
                botName: "Nora",
            },
        };
        const person = spaceUser("room_7", []);

        it("passes on a bot's own card", () => {
            expect(
                eventProcessor.processPrivateEvent(card, spaceUser("room_12", ["bot"], undefined, "bot-b-1"), person)
            ).toEqual(card);
        });

        it("refuses a card from a player, so nobody can fake one", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(card, spaceUser("room_9", ["member"], undefined, "u-9"), person)
            ).toThrow("Only a bot can send a reply limit card");
        });

        it("refuses a card a bot sends about another bot", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(card, spaceUser("room_12", ["bot"], undefined, "bot-b-2"), person)
            ).toThrow("A bot can only send its own reply limit card");
        });
    });
    describe("spaceIsTyping to one person", () => {
        const typing = {
            $case: "spaceIsTyping" as const,
            spaceIsTyping: { isTyping: true, characterTextures: [], name: "Someone else" },
        };
        const person = spaceUser("room_7", []);

        it("passes on a bot's dots, under the name the server knows it by", () => {
            const bot = spaceUser("room_12", ["bot"], undefined, "bot-b-1");
            expect(eventProcessor.processPrivateEvent(typing, bot, person)).toEqual({
                $case: "spaceIsTyping",
                spaceIsTyping: { isTyping: true, characterTextures: undefined, name: "room_12" },
            });
        });

        it("refuses dots from a player, so nobody can put them on someone else's screen", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(typing, spaceUser("room_9", ["member"], undefined, "u-9"), person)
            ).toThrow("Only a bot can show its typing to one person");
        });
    });
    describe("botVoiceDraft", () => {
        const draft = {
            $case: "botVoiceDraft" as const,
            botVoiceDraft: {
                botId: "b-1",
                botName: "Nora",
                turnId: "3-1",
                state: "live",
                text: "Actually which",
                reason: "",
                onlyYou: false,
            },
        };
        const person = spaceUser("room_7", []);

        it("passes on a bot's own words", () => {
            expect(
                eventProcessor.processPrivateEvent(draft, spaceUser("room_12", ["bot"], undefined, "bot-b-1"), person)
            ).toEqual(draft);
        });

        it("refuses words from a player, so nobody can put words on someone else's screen", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(draft, spaceUser("room_9", ["member"], undefined, "u-9"), person)
            ).toThrow("Only a bot can send what it hears");
        });

        it("refuses words a bot sends as another bot", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(draft, spaceUser("room_12", ["bot"], undefined, "bot-b-2"), person)
            ).toThrow("A bot can only send what it hears itself");
        });
    });
    describe("botVoiceStatus", () => {
        const status = {
            $case: "botVoiceStatus" as const,
            botVoiceStatus: {
                botId: "b-1",
                botName: "Nora",
                state: "on",
                followUpSeconds: 0,
                repliesResetAt: "",
                listening: "",
                listeningReason: "",
            },
        };
        const person = spaceUser("room_7", []);

        it("passes on a bot's own status", () => {
            expect(
                eventProcessor.processPrivateEvent(status, spaceUser("room_12", ["bot"], undefined, "bot-b-1"), person)
            ).toEqual(status);
        });

        it("refuses a status from a player, so nobody can fake a bot's voice", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(status, spaceUser("room_9", ["member"], undefined, "u-9"), person)
            ).toThrow("Only a bot can send its voice status");
        });

        it("refuses a status a bot sends as another bot", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(status, spaceUser("room_12", ["bot"], undefined, "bot-b-2"), person)
            ).toThrow("A bot can only send its own voice status");
        });
    });
    describe("voiceModeChoice", () => {
        const choice = {
            $case: "voiceModeChoice" as const,
            voiceModeChoice: { mode: "type_and_listen", listen: "", stopSpeaking: "" },
        };
        const sender = spaceUser("room_7", []);

        it("passes on a choice sent to a bot", () => {
            expect(
                eventProcessor.processPrivateEvent(choice, sender, spaceUser("room_12", ["bot"], undefined, "bot-b-1"))
            ).toEqual(choice);
        });

        it("refuses a choice sent to a player", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(choice, sender, spaceUser("room_9", ["member"], undefined, "u-9"))
            ).toThrow("A voice mode can only be sent to a bot");
        });
    });
    describe("callerBeside", () => {
        const said = { $case: "callerBeside" as const, callerBeside: { alone: true } };
        const caller = spaceUser("room_7", [], undefined, "u-7");
        const bot = spaceUser("call_1", ["bot"], undefined, "bot-b-1");

        it("passes on what a caller's game says to their bot", () => {
            expect(eventProcessor.processPrivateEvent(said, caller, bot)).toEqual(said);
        });

        it("refuses it sent to a player", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(said, caller, spaceUser("room_9", ["member"], undefined, "u-9"))
            ).toThrow("Who is beside a caller can only be sent to a bot");
        });

        it("refuses it from a bot", () => {
            expect(() => eventProcessor.processPrivateEvent(said, bot, bot)).toThrow(
                "Only a person can say who is beside them"
            );
        });
    });
    describe("botAsk", () => {
        const card = {
            $case: "botAsk" as const,
            botAsk: { botId: "b-1", botName: "Nora", kind: "card", id: "act-1", revision: 0, body: "{}" },
        };
        const person = spaceUser("room_7", []);

        it("passes on a bot's own card", () => {
            expect(
                eventProcessor.processPrivateEvent(card, spaceUser("room_12", ["bot"], undefined, "bot-b-1"), person)
            ).toEqual(card);
        });

        it("refuses a card from a player, so nobody can put a card on someone else's screen", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(card, spaceUser("room_9", ["member"], undefined, "u-9"), person)
            ).toThrow("Only a bot can send a card");
        });

        it("refuses a card a bot sends as another bot", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(card, spaceUser("room_12", ["bot"], undefined, "bot-b-2"), person)
            ).toThrow("A bot can only send its own card");
        });
    });
    describe("botAskAnswer", () => {
        const tap = {
            $case: "botAskAnswer" as const,
            botAskAnswer: { askId: "act-1", revision: 0, tap: '{"action":"close"}' },
        };
        const sender = spaceUser("room_7", []);

        it("passes on a tap sent to a bot", () => {
            expect(
                eventProcessor.processPrivateEvent(tap, sender, spaceUser("room_12", ["bot"], undefined, "bot-b-1"))
            ).toEqual(tap);
        });

        it("refuses a tap sent to a player, so a card's tap never reaches anyone else", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(tap, sender, spaceUser("room_9", ["member"], undefined, "u-9"))
            ).toThrow("A tap on a card can only be sent to a bot");
        });
    });

    describe("voiceHeld", () => {
        const held = {
            $case: "voiceHeld" as const,
            voiceHeld: { audio: new Uint8Array([1, 2, 3]), turnId: "", startAgeMs: 1200, clipId: "c1" },
        };
        const person = spaceUser("room_7", []);

        it("goes to a bot, by its tag or its uuid", () => {
            for (const bot of [spaceUser("room_9", ["bot"]), spaceUser("room_9", [], undefined, "bot-1")]) {
                expect(eventProcessor.processPrivateEvent(held, person, bot)).toEqual(held);
            }
        });

        it("never reaches a person: it is somebody's voice", () => {
            expect(() =>
                eventProcessor.processPrivateEvent(held, person, spaceUser("room_8", ["admin"], undefined, "u-8"))
            ).toThrow("Held words can only be sent to a bot");
        });
    });
});
