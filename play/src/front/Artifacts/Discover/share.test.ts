// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";
import { tick } from "svelte";
import { discoverWords } from "../../../i18n/discoverShare";
import { setLocale } from "../../../i18n/i18n-svelte";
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
import DiscoverShare from "./DiscoverShare.svelte";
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
    it("requires a second tap, Escape cancels, one acknowledged change gives one receipt", async () => {
        const { controller, client, success } = await fixture();
        const target = document.createElement("div");
        document.body.append(target);
        const component = new DiscoverShare({
            target,
            props: {
                controller,
                publication: page,
                publishedAt: "Thursday",
                publicTitle: "Summer meetup",
                changing: false,
            },
        });
        try {
            const choice = () => target.querySelector<HTMLButtonElement>('[role="radio"]')!;
            expect(target.querySelector('[role="switch"]')).toBeNull();
            expect(target.textContent).toContain(en.disclosure);
            choice().click();
            await tick();
            expect(client.setDiscover).not.toHaveBeenCalled();
            expect(target.textContent).toContain(en.privateEdits);
            target
                .querySelector("button")!
                .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            await tick();
            expect(choice().getAttribute("aria-checked")).toBe("false");
            choice().click();
            await tick();
            const yes = target.querySelector<HTMLButtonElement>('[data-testid="discoverConfirm"]')!;
            yes.click();
            yes.click();
            await flush();
            expect(client.setDiscover).toHaveBeenCalledTimes(1);
            expect(client.setDiscover).toHaveBeenCalledWith("summer", { on: true });
            expect(success).toHaveBeenCalledWith("summer", false, undefined);
            expect(target.textContent).toContain(en.checking);
            expect(choice().getAttribute("aria-checked")).toBe("true");
            expect(target.textContent).toContain(en.cover);
            client.setDiscover.mockResolvedValueOnce({ discover: off });
            component.askToRemove();
            await tick();
            expect(target.textContent).toContain(en.removeQuestion);
            expect(target.textContent).toContain(en.linkRemains);
            target.querySelector("button")!.click();
            await tick();
            expect(client.setDiscover).toHaveBeenCalledTimes(1);
            expect(choice().getAttribute("aria-checked")).toBe("true");
            component.askToRemove();
            await tick();
            target.querySelector<HTMLButtonElement>('[data-testid="discoverConfirm"]')!.click();
            await flush();
            expect(client.setDiscover).toHaveBeenLastCalledWith("summer", { on: false });
            expect(success).toHaveBeenCalledTimes(1);
            expect(choice().getAttribute("aria-checked")).toBe("false");
        } finally {
            component.$destroy();
            target.remove();
        }
    });
    it("offers removal of a saved listing without promising a private link will open", async () => {
        const { controller, client } = await fixture(
            { ...checking, state: "not_listed", version: null },
            { kind: "none" }
        );
        const target = document.createElement("div");
        const component = new DiscoverShare({
            target,
            props: {
                controller,
                publication: { kind: "none" },
                publishedAt: "",
                publicTitle: undefined,
                changing: false,
            },
        });
        try {
            expect(target.querySelector('[role="radio"]')?.getAttribute("aria-checked")).toBe("false");
            target.querySelector<HTMLButtonElement>("button:not(:disabled)")!.click();
            await tick();
            expect(target.textContent).toContain(en.accessUnchanged);
            expect(target.textContent).not.toContain(en.linkRemains);
            expect(client.setDiscover).not.toHaveBeenCalled();
        } finally {
            component.$destroy();
        }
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
    it("puts the shelf menu back on the confirmed shelf when a change is not saved", async () => {
        const { controller, client } = await fixture(listed);
        client.getShelves.mockResolvedValue([
            ...shelves,
            { id: "games", label: { en: "Games", ar: "ألعاب" }, slug: "games", artifactsOnly: true },
        ]);
        await controller.shelves();
        client.setDiscover.mockRejectedValue(new Error("offline"));
        const target = document.createElement("div");
        const component = new DiscoverShare({
            target,
            props: { controller, publication: page, publishedAt: "", publicTitle: undefined, changing: false },
        });
        try {
            const menu = target.querySelector("select")!;
            menu.value = "games";
            menu.dispatchEvent(new Event("change"));
            await flush();
            expect(client.setDiscover).toHaveBeenCalledWith("summer", { shelf: "games" });
            expect(target.textContent).toContain(en.uncertain);
            expect(menu.value).toBe("auto");
        } finally {
            component.$destroy();
        }
    });
    it("shows the held message in RTL and requests review once without a new report", async () => {
        const { controller, client } = await fixture({ ...checking, state: "needs_changes", held: true });
        setLocale("ar-SA");
        const target = document.createElement("div");
        const component = new DiscoverShare({
            target,
            props: { controller, publication: page, publishedAt: "", publicTitle: undefined, changing: false },
        });
        try {
            expect(target.querySelector("section")?.dir).toBe("rtl");
            expect(target.textContent).toContain(ar.restricted);
            const review = target.querySelector<HTMLButtonElement>('[data-testid="discoverStatus"] button')!;
            expect(review.textContent).toContain(ar.review);
            review.click();
            review.click();
            await flush();
            expect(review.disabled).toBe(true);
            expect(client.requestReview).toHaveBeenCalledTimes(1);
            expect(client.requestReview).toHaveBeenCalledWith("i");
            expect(target.textContent).toContain(ar.requested);
        } finally {
            component.$destroy();
            setLocale("en-US");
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
    it("only claims departure for listed work and credits a day on the server's explicit answer", () => {
        expect(publishWarning(listed, en)).toBe(
            "It leaves Discover now and comes back on its own when the new version passes the check."
        );
        expect(publishWarning(off, en)).toBe("");
        expect(publishWarning(undefined, en)).toBe("");
        expect(acknowledged({ discover: listed, localDate: "today", dayEarned: false })).toEqual({
            listed: true,
            date: undefined,
        });
        expect(acknowledged({ discover: listed, localDate: "today", dayEarned: true })).toEqual({
            listed: true,
            date: "today",
        });
        expect(acknowledged({ discover: { ...checking, state: "needs_changes" } })).toBeUndefined();
    });
});
