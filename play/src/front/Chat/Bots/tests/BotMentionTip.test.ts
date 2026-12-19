import { describe, expect, it } from "vitest";
import { botsToTipAbout } from "../BotMentionTip";

const me = { spaceUserId: "room_6", name: "Sara" };
const khalid = { spaceUserId: "room_3", name: "Khalid" };
const salma = { spaceUserId: "room_10", name: "Salma", tags: ["bot"], uuid: "bot-1" };
const nora = { spaceUserId: "room_11", name: "Nora", tags: ["bot"], uuid: "bot-2" };

describe("the tip about how to talk to a bot in a bubble", () => {
    it("is for a bot in a bubble with two or more people, and said once", () => {
        const told = new Set<string>();
        expect(botsToTipAbout([me, khalid, salma], me.spaceUserId, told)).toEqual([salma]);
        expect(botsToTipAbout([me, khalid, salma], me.spaceUserId, told)).toEqual([]);
    });

    it("is not said while one person is alone with the bot, and comes when the second person arrives", () => {
        const told = new Set<string>();
        expect(botsToTipAbout([me, salma], me.spaceUserId, told)).toEqual([]);
        expect(botsToTipAbout([me, salma, khalid], me.spaceUserId, told)).toEqual([salma]);
    });

    it("does not count bots as company, nor tell about this bot's own tab", () => {
        const told = new Set<string>();
        expect(botsToTipAbout([me, salma, nora], me.spaceUserId, told)).toEqual([]);
        expect(botsToTipAbout([me, khalid, salma, nora], me.spaceUserId, told).map((bot) => bot.name)).toEqual([
            "Salma",
            "Nora",
        ]);
    });

    it("tells about each bot once, so a second bot arriving gets its own line", () => {
        const told = new Set<string>();
        expect(botsToTipAbout([me, khalid, salma], me.spaceUserId, told)).toEqual([salma]);
        expect(botsToTipAbout([me, khalid, salma, nora], me.spaceUserId, told)).toEqual([nora]);
    });
});
