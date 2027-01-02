// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { tick } from "svelte";
import { discoverWords } from "../../../i18n/discoverShare";
import type { PublishState } from "../publishState";
import type { DiscoverStatus, Shelf } from "./api";
import {
    acknowledged,
    canTurnOn,
    forPublication,
    publishWarning,
    shelfChoice,
    statusTitle,
    writeFailure,
} from "./share";
import { discoverShare } from "./shareState";
import DiscoverStatusBar from "./DiscoverStatus.svelte";

vi.mock("../../../i18n/i18n-svelte", async () => {
    const locale = (await import("svelte/store")).writable("en-US");
    return { locale, setLocale: locale.set };
});

const en = discoverWords("en-US");
const ar = discoverWords("ar-SA");
const page = { kind: "published", version: 2, at: "2026-12-12", changes: true } as const;
const off: DiscoverStatus = {
    itemId: "i",
    state: "off",
    on: false,
    version: null,
    reason: null,
    shelf: { chosen: null, source: null, maker: { state: "unanswered", shelfId: null }, auto: null, lock: null },
};
const checking: DiscoverStatus = { ...off, on: true, state: "checking", version: 2 };
const listed: DiscoverStatus = { ...checking, state: "on_discover" };
const shelves: Shelf[] = [{ id: "new", label: { en: "New", ar: "الجديد" }, slug: "new", artifactsOnly: false }];
const flush = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
    });
async function fixture(status: DiscoverStatus = off, publication: PublishState = page, owner = true) {
    const success = vi.fn().mockResolvedValue(undefined);
    const client = {
        getDiscoverStatus: vi.fn().mockResolvedValue({ discover: status }),
        setDiscover: vi.fn().mockResolvedValue({ discover: checking }),
        getShelves: vi.fn().mockResolvedValue(shelves),
        requestReview: vi.fn().mockResolvedValue({ requested: true }),
    };
    const controller = discoverShare("summer", () => Promise.resolve(client), success);
    controller.connect(owner, publication, "en-US");
    await flush();
    return { controller, client, success };
}

describe("Discover in Share", () => {
    it("says it is off only on Orbit's own word, also when the status was never read", async () => {
        const { controller, client } = await fixture(off, { kind: "notPublished" });
        // Known to be off: nothing to ask
        await expect(controller.turnOff()).resolves.toBe(true);
        expect(client.setDiscover).not.toHaveBeenCalled();

        client.getDiscoverStatus.mockRejectedValue(new Error("offline"));
        controller.connect(true, page, "en-US");
        await flush();
        client.setDiscover.mockRejectedValueOnce(new Error("offline"));
        await expect(controller.turnOff()).resolves.toBe(false);
        client.setDiscover.mockResolvedValueOnce({ discover: checking });
        await expect(controller.turnOff()).resolves.toBe(false);
        client.setDiscover.mockResolvedValueOnce({ discover: off });
        await expect(controller.turnOff()).resolves.toBe(true);
        expect(client.setDiscover).toHaveBeenLastCalledWith("summer", { on: false });
    });

    it("drops a wish to be listed once it is forgotten or taken off, however late the status is read", async () => {
        /* eslint-disable no-await-in-loop -- one way of dropping it after the other */
        for (const drop of ["forgotten", "takenOff"] as const) {
            const { controller, client } = await fixture(off, { kind: "notPublished" });
            // "Show it on Discover": the publish lands, the status read after it fails
            controller.turnOnNext();
            client.getDiscoverStatus.mockRejectedValueOnce(new Error("offline"));
            controller.connect(true, { ...page, changes: false }, "en-US");
            await flush();
            if (drop === "forgotten") controller.forget();
            await controller.read();
            await flush();
            if (drop === "takenOff") {
                // It was listed by the wish before anything took it off
                client.setDiscover.mockClear();
                client.setDiscover.mockResolvedValue({ discover: off });
                await controller.save({ on: false });
                await controller.read();
                await flush();
                expect(client.setDiscover).not.toHaveBeenCalledWith("summer", { on: true });
            } else {
                expect(client.setDiscover).not.toHaveBeenCalled();
            }
        }
        /* eslint-enable no-await-in-loop */
    });

    it("keeps the tap when another window is looked at before the publish lands", async () => {
        const result = { discover: checking };
        const landed = { ...page, changes: false };

        // Still away when it lands: asked for there and then, once
        const away = await fixture(off, { kind: "notPublished" });
        away.client.setDiscover.mockResolvedValue(result);
        away.controller.turnOnNext();
        away.controller.connect(false, { kind: "notPublished" }, "en-US");
        await away.controller.publishedAway();
        expect(away.client.setDiscover.mock.calls).toEqual([["summer", { on: true }]]);
        away.client.getDiscoverStatus.mockResolvedValue({ discover: checking });
        away.controller.connect(true, landed, "en-US");
        await flush();
        expect(away.client.setDiscover).toHaveBeenCalledTimes(1);

        // Back before it lands: asked once the publish is seen, as if they had never left
        const back = await fixture(off, { kind: "notPublished" });
        back.controller.turnOnNext();
        back.controller.connect(false, { kind: "notPublished" }, "en-US");
        back.controller.connect(true, { kind: "notPublished" }, "en-US");
        await flush();
        back.controller.connect(true, landed, "en-US");
        await flush();
        await back.controller.publishedAway();
        expect(back.client.setDiscover.mock.calls).toEqual([["summer", { on: true }]]);

        // Away, and Orbit did not confirm it: asked again on return
        const lost = await fixture(off, { kind: "notPublished" });
        lost.controller.turnOnNext();
        lost.controller.connect(false, { kind: "notPublished" }, "en-US");
        lost.client.setDiscover.mockRejectedValueOnce(new Error("offline"));
        await lost.controller.publishedAway();
        lost.controller.connect(true, landed, "en-US");
        await flush();
        expect(lost.client.setDiscover.mock.calls).toEqual([
            ["summer", { on: true }],
            ["summer", { on: true }],
        ]);
    });

    it("reads again once a yes asked out of sight is answered, and Stop sharing waits to be the last word", async () => {
        const landed = { ...page, changes: false };
        /** A yes asked while the page is not on show, then the page is back and read before the answer. */
        async function backBeforeTheAnswer() {
            const made = await fixture(off, { kind: "notPublished" });
            let answer!: (result: unknown) => void;
            let fail!: (error: Error) => void;
            made.client.setDiscover.mockImplementationOnce(
                () =>
                    new Promise((resolve, reject) => {
                        answer = resolve;
                        fail = reject;
                    })
            );
            made.controller.turnOnNext();
            made.controller.connect(false, { kind: "notPublished" }, "en-US");
            const asked = made.controller.publishedAway();
            await flush();
            made.controller.connect(true, landed, "en-US");
            await flush();
            expect(get(made.controller).status?.on).toBe(false);
            return { ...made, asked, answer, fail };
        }

        // Answered yes: read again, so the row says so without waiting for the next read
        const yes = await backBeforeTheAnswer();
        yes.client.getDiscoverStatus.mockResolvedValue({ discover: checking });
        yes.answer({ discover: checking });
        await yes.asked;
        await flush();
        expect(get(yes.controller).status?.on).toBe(true);
        expect(yes.client.setDiscover).toHaveBeenCalledTimes(1);

        // Not confirmed: read again too, and asked again where a refusal can be said
        const unsure = await backBeforeTheAnswer();
        unsure.fail(new Error("offline"));
        await unsure.asked;
        await flush();
        expect(unsure.client.setDiscover.mock.calls).toEqual([
            ["summer", { on: true }],
            ["summer", { on: true }],
        ]);

        // Stopped before the answer: the off goes after the yes, whatever was read, and no "listed" is announced
        const stopped = await backBeforeTheAnswer();
        stopped.client.setDiscover.mockResolvedValue({ discover: off });
        stopped.controller.forget();
        const stop = stopped.controller.turnOff();
        await flush();
        expect(stopped.client.setDiscover).toHaveBeenCalledTimes(1);
        stopped.answer({ discover: checking });
        await expect(stop).resolves.toBe(true);
        await flush();
        expect(stopped.client.setDiscover.mock.calls).toEqual([
            ["summer", { on: true }],
            ["summer", { on: false }],
        ]);
        expect(get(stopped.controller).status?.on).toBe(false);
        expect(stopped.success).not.toHaveBeenCalled();
    });

    it("waits for that yes also in a window opened again on the page", async () => {
        const first = await fixture(off, { kind: "notPublished" });
        let answer!: (result: unknown) => void;
        first.client.setDiscover.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    answer = resolve;
                })
        );
        first.controller.turnOnNext();
        first.controller.connect(false, { kind: "none" }, "en-US");
        const asked = first.controller.publishedAway();
        await flush();

        const again = await fixture(off, page);
        again.client.setDiscover.mockResolvedValue({ discover: off });
        const stop = again.controller.turnOff();
        await flush();
        expect(again.client.setDiscover).not.toHaveBeenCalled();
        answer({ discover: checking });
        await asked;
        await expect(stop).resolves.toBe(true);
        expect(again.client.setDiscover.mock.calls).toEqual([["summer", { on: false }]]);
    });

    it.each(["none", "notPublished", "live"] as const)("blocks On for %s without widening access", async (kind) => {
        const { controller, client } = await fixture(off, { kind });
        expect(canTurnOn({ kind }, true, false)).toBe(false);
        await controller.save({ on: true });
        expect(client.setDiscover).not.toHaveBeenCalled();
    });
    it("never asks for owner state as a visitor or while hidden", async () => {
        const { controller, client } = await fixture(off, page, false);
        expect(client.getDiscoverStatus).not.toHaveBeenCalled();
        expect(get(controller).status).toBeUndefined();
        expect(canTurnOn(page, false, false)).toBe(false);
        expect(canTurnOn(page, true, true)).toBe(false);
    });
    it("updates the header bar on a check, opens the reason and clears it on access loss", async () => {
        const { controller, client } = await fixture(checking);
        const target = document.createElement("div");
        const onWhy = vi.fn();
        const component = new DiscoverStatusBar({ target, props: { controller, changing: false, onWhy } });
        try {
            expect(target.textContent).toContain(en.checking);
            expect(target.textContent).toContain(en.meanwhile);
            client.getDiscoverStatus.mockResolvedValueOnce({ discover: listed });
            await controller.read();
            expect(target.textContent).toContain("On Discover · New");
            expect(target.textContent).toContain(en.public);
            const reason = { code: "unavailable", en: "Page did not open.", ar: "لم تفتح الصفحة." };
            client.getDiscoverStatus.mockResolvedValueOnce({
                discover: { ...checking, state: "needs_changes", reason },
            });
            await controller.read();
            expect(target.textContent).toContain(reason.en);
            target.querySelector("button")!.click();
            expect(onWhy).toHaveBeenCalledTimes(1);
            client.getDiscoverStatus.mockResolvedValueOnce({
                discover: { ...checking, state: "cant_verify", reason: { ...reason, code: "check_unavailable" } },
            });
            await controller.read();
            expect(target.textContent).toContain(en.cannot);
            expect(target.textContent).toContain(en.slow);
            expect(target.querySelector("button")).toBeNull();
            controller.connect(false, page, "en-US");
            await tick();
            expect(target.querySelector('[data-testid="discoverStatus"]')).toBeNull();
        } finally {
            component.$destroy();
        }
    });
    it("does not claim a result for a refusal, lost write or newer version", async () => {
        const { controller, client, success } = await fixture();
        client.setDiscover.mockRejectedValueOnce({ status: 429, code: "refused" });
        await controller.save({ on: true });
        expect(get(controller).problem).toBe("That changed too many times in the last hour");
        expect(writeFailure({ status: 429, code: "too_many_requests" }, false, en)).toBe(en.uncertain);
        client.setDiscover.mockResolvedValueOnce({ discover: { ...listed, version: 3 } });
        await controller.save({ on: true });
        expect(get(controller).problem).toBe(en.uncertain);
        expect(get(controller).status?.on).toBe(false);
        expect(success).not.toHaveBeenCalled();
        expect(writeFailure({ status: 429, code: "refused" }, false, en)).toBe(en.limited);
        expect(forPublication({ ...checking, version: 3 }, page)).toBe(false);
        expect(statusTitle({ ...checking, held: true }, shelves, "en", en)).toBe(en.restricted);
        expect(forPublication({ ...checking, state: "off" }, page)).toBe(false);
    });
    it("retains the choice after narrower access and permits Off while unavailable", async () => {
        const saved: DiscoverStatus = {
            ...checking,
            version: null,
            state: "not_listed",
            reason: { code: "access_narrowed", en: "Narrowed", ar: "خاص" },
        };
        const { controller, client } = await fixture(saved, { kind: "none" });
        expect(get(controller).status).toEqual(saved);
        expect(publishWarning(saved, en)).toBe(en.kept);
        client.setDiscover.mockRejectedValueOnce(new Error());
        await controller.save({ on: false });
        expect(get(controller).problem).toBe(en.removal);
        expect(get(controller).status?.on).toBe(true);
    });
    it("survives a lost poll and a stale answer after an owner change", async () => {
        const { controller, client } = await fixture(checking);
        client.getDiscoverStatus.mockRejectedValueOnce(new Error());
        await controller.read();
        expect(get(controller).delayed).toBe(true);
        expect(get(controller).status).toEqual(checking);
        const old = controller.read();
        controller.connect(false, page, "en-US");
        await old;
        expect(get(controller).status).toBeUndefined();
    });
    it("drops the previous check when a different publication is now being checked", async () => {
        const { controller, client } = await fixture(checking);
        client.getDiscoverStatus.mockResolvedValueOnce({ discover: { ...checking, version: 3 } });
        await controller.read();
        expect(get(controller).status).toBeUndefined();
        expect(get(controller).problem).toBe(en.failed);
        await controller.save({ on: false });
        expect(client.setDiscover).not.toHaveBeenCalled();
    });
    it("discards a stale read when the same version was withdrawn and published again", async () => {
        const { controller, client } = await fixture(checking);
        let resolve!: (result: { discover: DiscoverStatus }) => void;
        client.getDiscoverStatus.mockReturnValueOnce(
            new Promise((done) => {
                resolve = done;
            })
        );
        const old = controller.read();
        await flush();
        controller.connect(true, { ...page, at: "2026-12-17" }, "en-US");
        await flush();
        resolve({ discover: listed });
        await old;
        expect(get(controller).status?.state).toBe("checking");
    });
    it("uses the fixed state and both shelf languages, including automatic, New only and lock", async () => {
        const label = (state: DiscoverStatus["state"]) => statusTitle({ ...checking, state }, shelves, "en", en);
        expect(label("needs_changes")).toBe(en.needs);
        expect(label("cant_verify")).toBe(en.cannot);
        expect(label("not_listed")).toBe(en.absent);
        expect(
            statusTitle(
                { ...checking, state: "cant_verify", reason: { code: "check_unavailable", en: "", ar: "" } },
                shelves,
                "en",
                en
            )
        ).toBe("Can’t verify yet");
        expect(statusTitle(listed, shelves, "en", en)).toBe("On Discover · New");
        expect(statusTitle(listed, shelves, "ar", ar)).toContain("الجديد");
        expect(shelfChoice(off)).toBe("auto");
        const locked = {
            ...off,
            shelf: { ...off.shelf, lock: { state: "none" as const, shelfId: null, by: "universe" as const, at: null } },
        };
        expect(shelfChoice(locked)).toBe("none");
        const { controller, client } = await fixture(locked);
        await controller.save({ shelf: "auto" });
        expect(client.setDiscover).not.toHaveBeenCalled();
        const unlocked = await fixture();
        await unlocked.controller.save({ shelf: "games" });
        expect(unlocked.client.setDiscover).toHaveBeenCalledWith("summer", { shelf: "games" });
    });
    it("only claims departure for listed work and shows a result only once switched on", () => {
        expect(publishWarning(listed, en)).toBe(
            "It leaves Discover now and comes back on its own when the new version passes the check."
        );
        expect(publishWarning(off, en)).toBe("");
        expect(publishWarning(undefined, en)).toBe("");
        expect(acknowledged({ discover: listed })).toEqual({ listed: true });
        expect(acknowledged({ discover: { ...checking, state: "needs_changes" } })).toBeUndefined();
    });
});
