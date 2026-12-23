import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { get, writable } from "svelte/store";
import { loadLocale } from "../../../../i18n/i18n-util.sync";
import { i18nObject } from "../../../../i18n/i18n-util";
import { liveBroadcastersStore, nearbyTalkVolumeStore } from "../../../Stores/LiveBroadcastersStore";
import { megaphoneSpacesStore } from "../../../Stores/MegaphoneStore";
import { blackListManager } from "../../../WebRtc/BlackListManager";
import type { VideoBox } from "../../../Space/Space";
import type { SpaceInterface } from "../../../Space/SpaceInterface";
import AlreadyLiveCard from "../AlreadyLiveCard.svelte";
import { isNearbyTalk, playedVolume } from "../nearbyTalk";

vi.mock("../../../Enum/EnvironmentVariable", () => ({ BROADCAST_NEARBY_VOLUME: 0.5 }));
vi.mock("../../../Stores/MegaphoneStore", async () => {
    const { writable: store } = await import("svelte/store");
    return { megaphoneSpacesStore: store(new Map()) };
});
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { readable } = await import("svelte/store");
    const { loadLocale: load } = await import("../../../../i18n/i18n-util.sync");
    const { i18nObject: words } = await import("../../../../i18n/i18n-util");
    load("en-US");
    const LL = readable(words("en-US"));
    return { LL, default: LL, locale: readable("en-US") };
});

const user = (spaceUserId: string, name: string) => ({
    spaceUserId,
    name,
    uuid: `uuid-${spaceUserId}`,
    pictureStore: writable<string | undefined>(undefined),
});

function broadcastSpace(users: ReturnType<typeof user>[]) {
    const usersStore = writable(new Map(users.map((u) => [u.spaceUserId, u])));
    return { space: { usersStore, mySpaceUserId: "me" } as unknown as SpaceInterface, usersStore };
}

const box = (spaceUserId: string, isConversation: boolean) =>
    ({ spaceUser: { spaceUserId }, isConversation } as unknown as VideoBox);

afterEach(() => megaphoneSpacesStore.set(new Map()));

describe("nearby talk while someone broadcasts", () => {
    it("is at half volume while someone else is live, and comes back when they stop", () => {
        const chosen = writable(0.8);
        const volume = playedVolume(box("sara", true), chosen, liveBroadcastersStore, nearbyTalkVolumeStore);
        const heard: number[] = [];
        const stop = volume.subscribe((value) => heard.push(value));

        const world = broadcastSpace([]);
        megaphoneSpacesStore.set(new Map([["WORLD", world.space]]));
        world.usersStore.set(new Map([["mishari", user("mishari", "Mishari")]]));
        expect(get(volume)).toBeCloseTo(0.4);

        world.usersStore.set(new Map());
        expect(get(volume)).toBe(0.8);
        expect(heard.at(-1)).toBe(0.8);
        stop();
    });

    it("does not count your own broadcast, or someone you blocked", () => {
        const { space } = broadcastSpace([user("me", "Me"), user("blocked", "Blocked")]);
        blackListManager.blackList("uuid-blocked");
        megaphoneSpacesStore.set(new Map([["ROOM", space]]));
        expect(get(liveBroadcastersStore)).toEqual([]);
        expect(get(nearbyTalkVolumeStore)).toBe(1);
        blackListManager.cancelBlackList("uuid-blocked");
    });

    it("never turns down the broadcaster standing next to you, nor sound that is not a conversation", () => {
        const live = [{ spaceUserId: "mishari" }];
        expect(isNearbyTalk(box("sara", true), live)).toBe(true);
        expect(isNearbyTalk(box("mishari", true), live)).toBe(false);
        expect(isNearbyTalk(box("sara", false), live)).toBe(false);
    });
});

describe("the already live warning", () => {
    let target: HTMLElement;

    beforeAll(() => {
        loadLocale("ar-SA");
    });

    afterEach(() => target.remove());

    async function card(names: string[]) {
        target = document.createElement("div");
        document.body.appendChild(target);
        new AlreadyLiveCard({ target, props: { people: names.map((name) => user(name, name)) as never } });
        await tick();
        return target.textContent?.replace(/\s+/g, " ");
    }

    it("names who is live", async () => {
        const text = await card(["Mishari"]);
        expect(text).toContain("Mishari is live now");
        expect(text).toContain("If you go live too, everyone hears you both.");
    });

    it("names everyone when more than one is live", async () => {
        const text = await card(["Mishari", "Sara"]);
        expect(text).toContain("Mishari and Sara are live now");
        expect(text).toContain("everyone hears you all");
    });

    it("has its words in Arabic", () => {
        const broadcast = i18nObject("ar-SA").broadcast;
        expect(broadcast.live.alreadyLive({ name: "مشاري" })).toBe("مشاري يبث مباشرة الآن");
        expect(broadcast.live.goToo()).toBe("ابدأ البث أنت أيضًا");
        expect(broadcast.quieter.one({ name: "Sara", live: "Mishari" })).toContain("Sara");
    });
});
