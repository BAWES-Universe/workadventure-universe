import { AxiosError } from "axios";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/pusher/enums/EnvironmentVariable", () => ({
    ADMIN_API_URL: "http://orbit.test",
    ADMIN_API_TOKEN: "secret",
}));

import { EmojiService } from "../../src/pusher/services/EmojiService";

const ROOM = "http://play.test/@/bawes/office/lobby";
const PERSON = { signedIn: true, identifier: "person-uuid" };
const TEA = {
    id: "9b2f1c1e-6b0a-4a2e-9a55-1d0f6c3a7e11",
    name: "karak",
    url: "http://cdn.test/karak.webp",
    animated: false,
    addedByName: "Noor",
    canRemove: false,
};
const UNIVERSE = { universeId: "u1", universeName: "BAWES", emojis: [TEA], canAdd: true };

const refusal = (status: number, error: string) =>
    new AxiosError("no", undefined, undefined, undefined, { status, data: { error } } as never);

function service(post = vi.fn(() => Promise.resolve({ data: UNIVERSE })), now = () => 0) {
    const get = vi.fn(() => Promise.resolve({ data: new Uint8Array([1, 2]).buffer }));
    return { emojis: new EmojiService("http://orbit.test", "secret", { post, get } as never, now), post, get };
}

describe("EmojiService", () => {
    it("asks Orbit for the room's emojis, saying who asks", async () => {
        const { emojis, post } = service();
        expect(await emojis.list(ROOM, PERSON)).toEqual(UNIVERSE);
        expect(post).toHaveBeenCalledWith(
            "http://orbit.test/api/emojis/list",
            { roomUrl: ROOM, person: PERSON },
            { headers: { Authorization: "secret" }, timeout: 10_000 }
        );
    });

    it("passes on how many of each kind the universe may hold", async () => {
        const data = { ...UNIVERSE, limits: { maxStill: 50, maxAnimated: 25, maxDimension: 128, maxKilobytes: 256 } };
        const { emojis } = service(vi.fn(() => Promise.resolve({ data })));
        expect(await emojis.list(ROOM, PERSON)).toEqual({ ...UNIVERSE, limits: { maxStill: 50, maxAnimated: 25 } });
    });

    it("has none without Orbit, or with an Orbit that has no emojis", async () => {
        const none = { universeId: "", universeName: "", emojis: [], canAdd: false };
        expect(await new EmojiService(undefined, undefined).list(ROOM, PERSON)).toEqual(none);
        const { emojis } = service(vi.fn(() => Promise.reject(refusal(404, "not_found"))));
        expect(await emojis.list(ROOM, PERSON)).toEqual(none);
    });

    it("sends the picture to Orbit and passes its refusal on", async () => {
        const post = vi.fn((_url: string, _body: unknown) => Promise.resolve({ data: {} }));
        const { emojis } = service(post as never);
        await emojis.add(ROOM, PERSON, "karak", Buffer.from("GIF89a"));
        const form = post.mock.calls[0][1] as FormData;
        expect(JSON.parse(form.get("request") as string)).toEqual({ roomUrl: ROOM, person: PERSON, name: "karak" });
        expect((form.get("picture") as Blob).size).toBe(6);

        const taken = service(vi.fn(() => Promise.reject(refusal(409, "name_taken"))));
        await expect(taken.emojis.add(ROOM, PERSON, "karak", Buffer.from("x"))).rejects.toMatchObject({
            code: "name_taken",
            status: 409,
        });
    });

    it("fetches only a picture that is in the universe's list", async () => {
        const { emojis, get } = service();
        expect([...(await emojis.picture(ROOM, PERSON, TEA.id))]).toEqual([1, 2]);
        expect(get).toHaveBeenCalledWith(TEA.url, expect.anything());
        await expect(emojis.picture(ROOM, PERSON, "another")).rejects.toMatchObject({ code: "not_found" });
    });

    it("knows the universe's own names, and asks again for one just added", async () => {
        let time = 0;
        const post = vi.fn(() => Promise.resolve({ data: UNIVERSE }));
        const { emojis } = service(post, () => time);
        expect(await emojis.isUniverseEmoji(ROOM, ":karak:")).toBe(true);
        expect(await emojis.isUniverseEmoji(ROOM, ":other:")).toBe(false);
        expect(post).toHaveBeenCalledTimes(1);

        time = 6_000;
        post.mockResolvedValue({ data: { ...UNIVERSE, emojis: [TEA, { ...TEA, name: "other" }] } });
        expect(await emojis.isUniverseEmoji(ROOM, ":other:")).toBe(true);
        expect(post).toHaveBeenCalledTimes(2);
    });

    it("takes nothing but a name, and nothing when Orbit cannot be asked", async () => {
        const post = vi.fn(() => Promise.reject(new Error("down")));
        const { emojis } = service(post as never);
        expect(await emojis.isUniverseEmoji(ROOM, '<img src="x">')).toBe(false);
        expect(post).not.toHaveBeenCalled();
        await expect(emojis.isUniverseEmoji(ROOM, ":karak:")).rejects.toThrow("down");
        // The failure is not remembered
        await expect(emojis.isUniverseEmoji(ROOM, ":karak:")).rejects.toThrow("down");
        expect(post).toHaveBeenCalledTimes(2);
    });
});
