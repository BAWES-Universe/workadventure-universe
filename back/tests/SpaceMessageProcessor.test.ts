import { describe, expect, it } from "vitest";
import type { SpaceUser } from "@workadventure/messages";
import { eventProcessor } from "../src/Model/EventProcessorInit";

const sender = { spaceUserId: "room_7", name: "Khalid", characterTextures: [] } as unknown as SpaceUser;

describe("the nearby chat line the server passes on", () => {
    it("keeps what says a line was spoken to a voice bot, so a text-only bot in the bubble can tell it is not a new request", () => {
        const processed = eventProcessor.processPublicEvent(
            {
                $case: "spaceMessage",
                spaceMessage: {
                    message: "Actually which of them replied this week",
                    characterTextures: [],
                    galleryUrls: [],
                    fileNames: [],
                    voiceWaveform: [],
                    mentions: [],
                    uploadReceipts: [],
                    provenFileIds: [],
                    spoken: { botId: "b-1", turnId: "4-2" },
                },
            },
            "room_7",
            [sender]
        );
        expect(processed.$case === "spaceMessage" && processed.spaceMessage.spoken).toEqual({
            botId: "b-1",
            turnId: "4-2",
        });
    });

    it("leaves a typed line without it", () => {
        const processed = eventProcessor.processPublicEvent(
            {
                $case: "spaceMessage",
                spaceMessage: {
                    message: "hello",
                    characterTextures: [],
                    galleryUrls: [],
                    fileNames: [],
                    voiceWaveform: [],
                    mentions: [],
                    uploadReceipts: [],
                    provenFileIds: [],
                },
            },
            "room_7",
            [sender]
        );
        expect(processed.$case === "spaceMessage" && processed.spaceMessage.spoken).toBeUndefined();
    });

    it("passes on a voice note's length and shape, so nobody has to read the file to draw it", () => {
        const processed = eventProcessor.processPublicEvent(
            {
                $case: "spaceMessage",
                spaceMessage: {
                    message: "",
                    characterTextures: [],
                    galleryUrls: [],
                    fileNames: [],
                    fileName: "Voice message.m4a",
                    voiceDurationMs: 4200,
                    voiceWaveform: [82, 512, 1024],
                    mentions: [],
                    uploadReceipts: [],
                    provenFileIds: [],
                },
            },
            "room_7",
            [sender]
        );
        expect(processed.$case === "spaceMessage" && processed.spaceMessage.voiceDurationMs).toBe(4200);
        expect(processed.$case === "spaceMessage" && processed.spaceMessage.voiceWaveform).toEqual([82, 512, 1024]);
    });

    it("passes on the one person a bot's message is for, so the pusher can deliver it to them alone (#1993)", () => {
        const bot = { spaceUserId: "room_12", name: "Nora", characterTextures: [] } as unknown as SpaceUser;
        const send = (onlyFor?: string) =>
            eventProcessor.processPublicEvent(
                {
                    $case: "spaceMessage",
                    spaceMessage: {
                        message: "Your payslip",
                        characterTextures: [],
                        url: "https://files.example.test/payslip.pdf",
                        mediaType: "file",
                        galleryUrls: [],
                        fileNames: [],
                        voiceWaveform: [],
                        mentions: [],
                        uploadReceipts: [],
                        provenFileIds: [],
                        ...(onlyFor ? { onlyFor } : {}),
                    },
                },
                "room_12",
                [sender, bot]
            );

        const forOne = send("room_7");
        expect(forOne.$case === "spaceMessage" && forOne.spaceMessage.onlyFor).toBe("room_7");
        const forAll = send();
        expect(forAll.$case === "spaceMessage" && forAll.spaceMessage.onlyFor).toBeUndefined();
    });

    describe("who a line mentions", () => {
        const bot = { spaceUserId: "room_12", name: "Salma", characterTextures: [] } as unknown as SpaceUser;
        const sara = { spaceUserId: "room_9", name: "Sara", characterTextures: [] } as unknown as SpaceUser;
        const send = (mentions: string[] | undefined, users: SpaceUser[] = [sender, bot, sara]) => {
            const processed = eventProcessor.processPublicEvent(
                {
                    $case: "spaceMessage",
                    spaceMessage: {
                        message: "@Salma make it more modern",
                        characterTextures: [],
                        galleryUrls: [],
                        fileNames: [],
                        voiceWaveform: [],
                        mentions: mentions ?? [],
                        uploadReceipts: [],
                        provenFileIds: [],
                    },
                },
                "room_7",
                users
            );
            return processed.$case === "spaceMessage" ? processed.spaceMessage.mentions : undefined;
        };

        it("passes on the people the sender picked, bots included", () => {
            expect(send(["room_12", "room_9"])).toEqual(["room_12", "room_9"]);
        });

        it("drops someone who is not in the space, and a person listed twice", () => {
            expect(send(["room_12", "room_99", "room_12"])).toEqual(["room_12"]);
        });

        it("keeps no one when the line mentions nobody", () => {
            expect(send(undefined)).toEqual([]);
        });

        it("keeps no more than the limit, so one line cannot fan out", () => {
            const crowd = Array.from(
                { length: 140 },
                (_, i) => ({ spaceUserId: `room_${100 + i}`, name: `P${i}`, characterTextures: [] }) as unknown as SpaceUser
            );
            expect(
                send(
                    crowd.map((user) => user.spaceUserId),
                    [sender, ...crowd]
                )
            ).toHaveLength(20);
        });
    });
});
