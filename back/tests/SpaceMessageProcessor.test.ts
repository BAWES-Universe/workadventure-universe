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

    it('keeps a Brick\'s "Go with" card, and who it is for', () => {
        const guideOffer = { offerId: "o-1", guideUserId: 7, guideName: "Nora" };
        const processed = eventProcessor.processPublicEvent(
            {
                $case: "spaceMessage",
                spaceMessage: {
                    message: "",
                    characterTextures: [],
                    galleryUrls: [],
                    fileNames: [],
                    voiceWaveform: [],
                    onlyFor: "room_9",
                    uploadReceipts: [],
                    provenFileIds: [],
                    guideOffer,
                },
            },
            "room_7",
            [sender]
        );
        expect(processed.$case === "spaceMessage" && processed.spaceMessage.guideOffer).toEqual(guideOffer);
        expect(processed.$case === "spaceMessage" && processed.spaceMessage.onlyFor).toBe("room_9");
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
});
