import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
// eslint-disable-next-line svelte/no-svelte-internal -- A hand-made slot, as the compiled parent would pass
import { detach, insert, noop } from "svelte/internal";
import type * as SvelteRuntime from "svelte";
import { readable } from "svelte/store";
import { wordsFor } from "../../../i18n/dailyPublishing";
import { loadPersonal, saveNote } from "./api";
import DailyPublishing from "./DailyPublishing.svelte";

// The tests run Svelte's server build, where onMount does nothing: the view reloads on return from onMount.
vi.mock("svelte", async (importOriginal) => {
    const actual = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const internal = await import("svelte/internal");
    return {
        ...actual,
        onMount: (run: () => unknown) => {
            internal.get_current_component().$$.on_mount.push(run);
        },
    };
});
vi.mock("../../../i18n/i18n-svelte", () => ({ locale: readable("en-US") }));
// The token is what another tab replaces. Here it is just the account's name.
const stored = vi.hoisted(() => ({ token: "sara" }));
vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: () => true,
        storedTokenIsAccounts: () => !!stored.token,
        getAuthToken: () => stored.token,
        identifierOf: (token: string) => token,
    },
}));
vi.mock("../chatArtifactsList", () => ({ yourArtifactsList: () => readable({ artifacts: [] }) }));
vi.mock("../../Enum/ComputedConst", () => ({ ABSOLUTE_PUSHER_URL: "https://play.example/" }));

const words = wordsFor("en-US");
const personal = (note: string) => ({
    userId: stored.token,
    today: "2026-12-15",
    week: [],
    teams: [],
    days: [{ date: "2026-12-14", note, items: [] }],
    pins: [],
    streak: 0,
    points: null,
});
const request = vi.fn<(url: string, init: { headers: Record<string, string>; body: string }) => Promise<Response>>();
const answer = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body)));
const later = () =>
    new Promise<void>((resolve) => {
        setTimeout(resolve);
    });

describe("Another tab signs in as someone else", () => {
    let shell: DailyPublishing | undefined;
    beforeEach(() => {
        stored.token = "sara";
        vi.stubGlobal("fetch", request);
    });
    afterEach(() => {
        shell?.$destroy();
        shell = undefined;
        request.mockReset();
        vi.unstubAllGlobals();
        document.body.replaceChildren();
    });

    it("retains the selected team on refresh, falling back when membership or the signed-in person changes", async () => {
        const first = { id: "falcon", name: "Falcon" };
        const second = { id: "gulls", name: "Gulls" };
        let teams = [first, second];
        const loaded: string[] = [];
        request.mockImplementation((url, init) => {
            if (url.endsWith("/me")) return answer({ ...personal(""), teams });
            const { teamId } = JSON.parse(init.body) as { teamId: string };
            loaded.push(teamId);
            return answer({ teamId, today: "2026-12-15", members: [] });
        });
        shell = new DailyPublishing({ target: document.body, props: { visible: true, tab: "library" } });
        await vi.waitFor(() => expect(loaded).toEqual(["falcon"]));
        const select = () => document.querySelector("select") as HTMLSelectElement;
        const choose = async () => {
            select().value = "gulls";
            select().dispatchEvent(new Event("change"));
            await tick();
        };
        await choose();
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect(loaded).toHaveLength(3));
        expect(loaded).toEqual(["falcon", "gulls", "gulls"]);
        expect(select().value).toBe("gulls");

        teams = [first];
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect(loaded).toHaveLength(4));
        expect(select().value).toBe("falcon");
        teams = [first, second];
        window.dispatchEvent(new Event("focus"));
        await vi.waitFor(() => expect(loaded).toHaveLength(5));
        await choose();
        stored.token = "noor";
        window.dispatchEvent(new StorageEvent("storage", { key: "authToken" }));
        await vi.waitFor(() => expect(loaded).toHaveLength(7));
        expect(select().value).toBe("falcon");
    });

    it("keeps saves made during an older read while accepting the rest of the refresh", async () => {
        const item = { artifactId: "quiz", title: "Quiz", makerName: "Brick", kind: "app", version: 1, canPin: true };
        const day = { date: "2026-12-14", note: "Before", items: [item] };
        const snapshot = { ...personal(""), days: [day] };
        const pin = { ...item, why: "Keep this one" };
        const save = { date: day.date, note: "After" };
        let finish!: (response: Response) => void;
        const slow = new Promise<Response>((resolve) => {
            finish = resolve;
        });
        request
            .mockImplementationOnce(() => answer(snapshot))
            .mockImplementation((url) => {
                if (url.endsWith("/note")) return answer(save);
                if (url.endsWith("/pin")) return answer({ pins: [pin] });
                return slow;
            });
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(document.querySelector(".calendar button.published")).toBeTruthy());
        document.querySelector<HTMLButtonElement>(".calendar button.published")?.click();
        await tick();
        const button = (name: string) =>
            Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.trim() === name);
        const type = async (value: string) => {
            const field = document.querySelector("textarea") as HTMLTextAreaElement;
            field.value = value;
            field.dispatchEvent(new Event("input"));
            await tick();
        };
        window.dispatchEvent(new Event("focus"));
        await type(save.note);
        button(words.saveNote)?.click();
        await vi.waitFor(() => expect(document.body.textContent).toContain(words.saved));
        button(words.pin)?.click();
        await tick();
        await type(pin.why);
        button(words.savePin)?.click();
        await vi.waitFor(() => expect(button(words.unpin)).toBeTruthy());
        finish(await answer({ ...snapshot, days: [{ ...day, items: [{ ...item, title: "Updated quiz" }] }] }));
        await vi.waitFor(() => expect(document.body.textContent).toContain("Updated quiz"));
        expect(button(words.saveNote)?.disabled).toBe(true);
        expect(document.body.textContent).toContain(pin.why);
        button(words.close)?.click();
        await tick();
        document.querySelector<HTMLButtonElement>(".calendar button.published")?.click();
        await tick();
        expect(document.querySelector("textarea")?.value).toBe("After");
        expect(button(words.unpin)).toBeTruthy();
    });

    it("removes the current day on a sign-out in another tab, even without a focus event", async () => {
        request.mockImplementation(() => answer(personal("Sara's note")));
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await vi.waitFor(() => expect(document.querySelector(".calendar button.published")).toBeTruthy());
        document.querySelector<HTMLButtonElement>(".calendar button.published")?.click();
        await tick();
        expect(document.querySelector("textarea")?.value).toBe("Sara's note");
        stored.token = "";
        window.dispatchEvent(new StorageEvent("storage", { key: null }));
        await tick();
        expect(document.querySelector("textarea")).toBeNull();
        expect(document.body.textContent).toContain(words.signedOut);
        expect(request).toHaveBeenCalledOnce();
    });

    it("sends writing only as the account that loaded the view", async () => {
        request.mockImplementation(() => answer(personal("Sara's note")));
        const view = await loadPersonal();
        stored.token = "noor";
        await expect(saveNote("2026-12-14", "Sara's note", view.account)).rejects.toThrow("Session changed");
        expect(request).toHaveBeenCalledOnce();
    });

    it("takes the first account's day off the screen, even when the new one cannot be read", async () => {
        request.mockImplementation(() => answer(personal("Sara's note")));
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        await later();
        await tick();
        document.querySelector<HTMLButtonElement>(".calendar button.published")?.click();
        await tick();
        expect(document.querySelector("textarea")?.value).toBe("Sara's note");

        stored.token = "noor";
        request.mockImplementation(() => Promise.reject(new Error("offline")));
        window.dispatchEvent(new Event("focus"));
        await later();
        await tick();
        expect(document.querySelector("textarea")).toBeNull();
        expect(document.body.textContent).toContain(words.failed);
    });

    it("takes the Library down until the new account is answered for", async () => {
        const mine = () => answer({ ...personal("Sara's note"), teams: [{ id: "falcon", name: "Falcon" }] });
        request.mockImplementation(mine);
        const library = document.createElement("p");
        library.textContent = "Sara's copies";
        const slot = () => ({
            c: noop,
            m: (target: Node, anchor: Node) => insert(target, library, anchor),
            d: (detaching: boolean) => detaching && detach(library),
            p: noop,
        });
        const parent = { $$slots: { library: [slot] }, $$scope: { ctx: [] } };
        shell = new DailyPublishing({
            target: document.body,
            props: { visible: true, tab: "library" as const, ...parent },
        });
        await vi.waitFor(() => expect(document.body.textContent).toContain("Sara's copies"));

        stored.token = "noor";
        request.mockImplementation(() => new Promise<Response>(() => {}));
        window.dispatchEvent(new Event("focus"));
        await tick();
        expect(document.body.textContent).not.toContain("Sara's copies");
    });

    it("never hands one account's unsaved note to another, when the server names neither", async () => {
        // /me may leave userId out: the notes are then told apart by the sign-in alone
        request.mockImplementation(() => answer({ ...personal(stored.token + "'s note"), userId: undefined }));
        const openDay = async () => {
            await later();
            await tick();
            document.querySelector<HTMLButtonElement>(".calendar button.published")?.click();
            await tick();
            return document.querySelector("textarea") as HTMLTextAreaElement;
        };
        shell = new DailyPublishing({ target: document.body, props: { visible: true } });
        const field = await openDay();
        field.value = "Sara's unsaved words";
        field.dispatchEvent(new Event("input"));
        await tick();
        stored.token = "noor";
        shell.$set({ visible: false });
        await tick();
        shell.$set({ visible: true });
        expect((await openDay()).value).toBe("noor's note");
    });
});
