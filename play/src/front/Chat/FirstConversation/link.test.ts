// @vitest-environment jsdom
import { get } from "svelte/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { beforeMap, contactOf, launchContact, rememberContact, waitForMapTap } from "./link";
const address = (suffix = "") => new URL("https://play.test/@/u/room" + suffix);
describe("Conversation before the map", () => {
    afterEach(() => {
        sessionStorage.clear();
        vi.useRealTimers();
    });
    it.each(["#chatRoomId=!a:chat", "#chatRoomId=!a%3Achat"])("recognizes %s", (suffix) => {
        expect(contactOf(address(suffix))).toEqual({ kind: "room", id: "!a:chat" });
    });
    it("recognizes only explicit contact links", () => {
        expect(contactOf(address("#brickId=guest-brick"))).toEqual({ kind: "brick", id: "guest-brick" });
        expect(contactOf(address("#brickId=a_B9"))).toEqual({ kind: "brick", id: "a_B9" });
        expect(contactOf(address("#chatId=%40omar%3Achat"))).toEqual({ kind: "person", id: "@omar:chat" });
    });
    it.each([
        "",
        "#moveToUser=abc",
        "#moveToAvatar=abc&brickId=guest-brick",
        "?invite=a#chatRoomId=!a:b",
        "#brickId=123&chatId=@s:t",
        "#chatId=@bot_foo:chat",
        "#chatRoomId=proximity",
        "#chatRoomId=%GG",
        "#brickId=..",
        "#chatId=omar",
    ])("keeps map routing for %s", (suffix) => {
        expect(contactOf(address(suffix))).toBeUndefined();
    });
    it("carries a destination once through sign-in without changing ordinary launch", () => {
        const link = { kind: "brick" as const, id: "example" };
        rememberContact(link);
        expect(launchContact(address(), true)).toEqual(link);
        expect(launchContact(address(), true)).toBeUndefined();
        rememberContact(link);
        expect(launchContact(address(), false)).toBeUndefined();
        rememberContact(link);
        expect(launchContact(address("#moveToUser=abc"), true)).toBeUndefined();
    });
    it("expires and revalidates the intent", () => {
        vi.useFakeTimers();
        rememberContact({ kind: "person", id: "@a:b" });
        vi.advanceTimersByTime(601000);
        expect(launchContact(address(), true)).toBeUndefined();
        rememberContact({ kind: "brick", id: "/invalid" });
        expect(launchContact(address(), true)).toBeUndefined();
    });
    it("does not load the map or request media until a single handoff", async () => {
        const launch = vi.fn();
        const waiting = waitForMapTap({ kind: "room", id: "!a:b" }).then(launch);
        const go = get(beforeMap)?.go;
        await Promise.resolve();
        expect(launch).not.toHaveBeenCalled();
        go?.();
        go?.();
        await waiting;
        expect(get(beforeMap)).toBeUndefined();
        expect(launch).toHaveBeenCalledOnce();
    });
});
