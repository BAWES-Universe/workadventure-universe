import { describe, expect, it } from "vitest";
import { readBrickTellCard } from "../BrickTellCard";

const BOT = "@bot_0b7c1d2e-1111-4222-8333-944455556666:matrix.bawes.net";
const content = (card: unknown) => ({
    msgtype: "m.text",
    body: "Instant Apps are resting.",
    "universe.brick_card": card,
});

describe("the buttons under something a Brick tells its owner", () => {
    it("reads a place in Universe and a secure address, two at most", () => {
        expect(
            readBrickTellCard(
                BOT,
                content({
                    buttons: [
                        { label: "Open the service’s account page", href: "https://dashboard.example.com" },
                        { label: "Try again now", href: "#status" },
                        { label: "Third", href: "#usage" },
                    ],
                })
            )
        ).toEqual({
            title: "",
            line: "",
            buttons: [
                { label: "Open the service’s account page", href: "https://dashboard.example.com" },
                { label: "Try again now", href: "#status" },
            ],
        });
    });

    it("leaves out anything else: a script address, a plain http one, no label", () => {
        const bad = [
            { label: "x", href: "javascript:alert(1)" },
            { label: "x", href: "http://example.com" },
            { label: "", href: "#status" },
        ];
        expect(readBrickTellCard(BOT, content({ buttons: bad }))).toBeUndefined();
    });

    it("is only a bot's", () => {
        expect(
            readBrickTellCard("@sara:matrix.test", content({ buttons: [{ label: "Go", href: "#usage" }] }))
        ).toBeUndefined();
    });
});
