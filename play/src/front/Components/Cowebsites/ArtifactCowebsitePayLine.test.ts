import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import type * as SvelteRuntime from "svelte";
import { writable } from "svelte/store";

// The tests run Svelte's server build, where onMount does nothing: the window listens for the page's messages on mount.
vi.mock("svelte", async (importOriginal) => {
    const svelte = await importOriginal<typeof SvelteRuntime>();
    // eslint-disable-next-line svelte/no-svelte-internal
    const { onMount, onDestroy } = await import("svelte/internal");
    return { ...svelte, onMount, onDestroy };
});

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

const api = vi.hoisted(() => ({
    fetchArtifact: vi.fn(),
    payOnArtifact: vi.fn(),
}));
vi.mock("../../Artifacts/ArtifactApi", () => {
    class ArtifactRequestError extends Error {
        constructor(public readonly status: number, public readonly code: string) {
            super(code);
        }
    }
    return {
        ArtifactRequestError,
        artifactLink: (id: string) => `https://play.test/a/${id}`,
        fetchArtifact: api.fetchArtifact,
        fetchArtifactCode: vi.fn(),
        fetchArtifactVersions: vi.fn(() => Promise.resolve([])),
        restoreArtifactVersion: vi.fn(),
        shareArtifact: vi.fn(),
        payOnArtifact: api.payOnArtifact,
    };
});
vi.mock("../EmbedScreens/OpenHereRow.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("../EmbedScreens/OpenHereItemIcon.svelte", async () => ({
    default: (await import("./ArtifactTestStub.svelte")).default,
}));
vi.mock("./FileViewer/CodeView.svelte", async () => ({ default: (await import("./ArtifactTestStub.svelte")).default }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import { heldAddress } from "../../../../tests/front/Chat/heldAddress";
import ArtifactCowebsiteComponent from "./ArtifactCowebsiteComponent.svelte";

const opened = (owner: boolean, openScope: string, published: { version: number; at: string } | null = null) => ({
    artifact: {
        id: "a1",
        title: "Coffee Club",
        kind: "html",
        makerName: "Nova",
        version: 3,
        openScope,
        changeScope: "owner",
        chatKind: null,
        expiresAt: null,
        published,
    },
    version: {
        number: 3,
        summary: null,
        askedByName: null,
        sizeBytes: 10,
        createdAt: "2026-11-11T10:00:00.000Z",
        url: "https://files.test/3",
        urlLifeMs: 300_000,
        urlHasMedia: false,
    },
    you: { owner, change: owner, manage: owner, copy: owner },
});

const settle = async () => {
    await vi.advanceTimersByTimeAsync(0);
    await tick();
};

describe("the line under a paying page in the artifact window (the approved mock M1)", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    afterEach(() => {
        vi.useRealTimers();
        document.body.innerHTML = "";
        vi.clearAllMocks();
    });

    // A page people open by its link shows them what its owner published: one that is not published has no receipt link to give
    const PUBLISHED = { version: 3, at: "2026-11-20T09:12:00Z" };
    async function mount(
        owner = false,
        openScope = "link",
        published: { version: number; at: string } | null = PUBLISHED,
        media = false
    ) {
        vi.useFakeTimers();
        const first = opened(owner, openScope, published);
        api.fetchArtifact.mockResolvedValue({ ...first, version: { ...first.version, urlHasMedia: media } });
        const target = document.createElement("div");
        document.body.appendChild(target);
        const cowebsite = {
            artifactId: "a1",
            chat: undefined,
            version: writable<number | undefined>(undefined),
            summary: writable({ title: "Coffee Club", kind: "html", makerName: "Nova" }),
        };
        const view = new ArtifactCowebsiteComponent({
            target,
            props: { actualCowebsite: cowebsite as never, visible: true },
        });
        await settle();
        const frame = target.querySelector('[data-testid="artifactFrame"]') as HTMLIFrameElement;
        // The page has loaded, so what it is told reaches it
        frame.dispatchEvent(new Event("load"));
        await settle();
        const heard: unknown[] = [];
        vi.spyOn(frame.contentWindow as Window, "postMessage").mockImplementation(
            (message: unknown) => void heard.push(message)
        );
        const say = async (data: unknown) => {
            window.dispatchEvent(new MessageEvent("message", { source: frame.contentWindow, data }));
            await settle();
        };
        const line = () => target.querySelector('[data-testid="artifactPayLine"]');
        const text = () => line()?.textContent?.replace(/\s+/g, " ").trim() ?? null;
        const press = async (kind: string) => {
            (target.querySelector(`[data-testid="artifactPay-${kind}"]`) as HTMLButtonElement).click();
            await settle();
        };
        return { target, view, say, line, text, press, heard, cowebsite, frame };
    }

    it("g5: asks for the purchase back when the page loads, and says it is back with the day it was bought; the page hears paid", async () => {
        api.payOnArtifact.mockResolvedValue({
            status: "paid",
            testPayment: false,
            orderId: "o9",
            paidAt: "2026-11-19T08:00:00.000Z",
        });
        const { say, text, heard, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "load1", session: "s1", restore: true });
        expect(api.payOnArtifact).toHaveBeenCalledWith("a1", undefined, {
            restore: true,
            recoveryCode: expect.any(String),
        });
        expect(text()).toBe("Your purchase from 19 Nov is back.");
        expect(heard).toEqual([{ universe: "app-result", status: "paid", request: "load1", session: "s1" }]);
        view.$destroy();
    });

    it("lets a buyer who paid say how the seller can reach them, and not on a purchase a receipt link found", async () => {
        api.payOnArtifact.mockResolvedValue({ status: "paid", testPayment: false, orderId: "o9", via: "own" });
        const { say, target, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "load1", session: "s1", restore: true });
        const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        byId("artifactReachOpen")?.click();
        await settle();
        const contact = byId("artifactReachContact") as HTMLInputElement;
        contact.value = " dana@example.com ";
        contact.dispatchEvent(new Event("input"));
        await settle();
        api.payOnArtifact.mockResolvedValue({ saved: true });
        byId("artifactReachSend")?.click();
        await settle();
        expect(api.payOnArtifact).toHaveBeenLastCalledWith("a1", undefined, {
            reach: { contact: "dana@example.com" },
            recoveryCode: expect.any(String),
        });
        expect(byId("artifactReachSent")?.textContent).toBe("Sent. Only the seller sees it.");
        view.$destroy();
        document.body.innerHTML = "";

        api.payOnArtifact.mockResolvedValue({ status: "paid", testPayment: false, orderId: "o9", via: "receipt" });
        const other = await mount();
        await other.say({ universe: "use-app", app: "examplepay", request: "load1", session: "s1", restore: true });
        expect(other.target.querySelector('[data-testid="artifactReachOpen"]')).toBeNull();
        other.view.$destroy();
    });

    it("leaves out a contact left blank, so it never replaces the one the order has", async () => {
        api.payOnArtifact.mockResolvedValue({ status: "paid", testPayment: false, orderId: "o9", via: "own" });
        const { say, target, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "load1", session: "s1", restore: true });
        const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        byId("artifactReachOpen")?.click();
        await settle();
        const note = byId("artifactReachNote") as HTMLInputElement;
        note.value = "Ring twice";
        note.dispatchEvent(new Event("input"));
        await settle();
        api.payOnArtifact.mockResolvedValue({ saved: true });
        byId("artifactReachSend")?.click();
        await settle();
        expect(api.payOnArtifact).toHaveBeenLastCalledWith("a1", undefined, {
            reach: { note: "Ring twice" },
            recoveryCode: expect.any(String),
        });
        view.$destroy();
    });

    it("keeps what the buyer wrote on Your order when they go back to change it", async () => {
        const menu = {
            currency: "KWD",
            exponent: 3,
            seller: "Dana",
            items: [{ id: "i1", name: "Cedar", amount: "3.000", amountMinor: 3000, soldOut: false }],
        };
        api.payOnArtifact.mockResolvedValue({ enabled: true, menu });
        const { say, target, view } = await mount();
        const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        const order = (request: string) =>
            say({ universe: "use-app", app: "examplepay", request, session: "s1", items: [{ id: "i1", qty: 1 }] });
        await order("r1");
        for (const [id, value] of [
            ["orderNote", "Ring twice"],
            ["orderContact", "dana@example.com"],
        ]) {
            const input = byId(id) as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event("input"));
        }
        await settle();
        byId("orderBack")?.click();
        await settle();
        expect(byId("orderCheck")).toBeNull();
        await order("r2");
        expect((byId("orderNote") as HTMLInputElement).value).toBe("Ring twice");
        expect((byId("orderContact") as HTMLInputElement).value).toBe("dana@example.com");
        view.$destroy();
    });

    it("shows what was sent again, and sends a contact the buyer cleared as empty", async () => {
        api.payOnArtifact.mockResolvedValue({ status: "paid", testPayment: false, orderId: "o9", via: "own" });
        const { say, target, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "load1", session: "s1", restore: true });
        const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        const type = async (id: string, value: string) => {
            const input = byId(id) as HTMLInputElement;
            input.value = value;
            input.dispatchEvent(new Event("input"));
            await settle();
        };
        const open = async () => {
            byId("artifactReachOpen")?.click();
            await settle();
        };
        const send = async () => {
            byId("artifactReachSend")?.click();
            await settle();
        };
        await open();
        await type("artifactReachContact", "dana@example.com");
        await type("artifactReachNote", "Ring twice");
        api.payOnArtifact.mockResolvedValue({ saved: true });
        await send();

        await open();
        expect((byId("artifactReachContact") as HTMLInputElement).value).toBe("dana@example.com");
        await type("artifactReachContact", "");
        await send();
        expect(api.payOnArtifact).toHaveBeenLastCalledWith("a1", undefined, {
            reach: { contact: "", note: "Ring twice" },
            recoveryCode: expect.any(String),
        });

        // The last thing left is cleared too: it can still be sent, and nothing then says "Sent"
        await open();
        await type("artifactReachNote", "");
        await send();
        expect(api.payOnArtifact).toHaveBeenLastCalledWith("a1", undefined, {
            reach: { note: "" },
            recoveryCode: expect.any(String),
        });
        expect(byId("artifactReachSent")).toBeNull();
        expect(byId("artifactReachRemoved")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
            "Removed. The seller may already have seen it."
        );
        expect(byId("artifactReachRemove")).toBeNull();
        view.$destroy();
    });

    it('offers "Remove what I sent" only when something was sent, and says the seller may have seen it', async () => {
        const found = { status: "paid", testPayment: false, orderId: "o9", via: "own" };
        const restore = { universe: "use-app", app: "examplepay", request: "load1", session: "s1", restore: true };
        api.payOnArtifact.mockResolvedValue(found);
        const nothing = await mount();
        await nothing.say(restore);
        expect(nothing.target.querySelector('[data-testid="artifactReachOpen"]')).not.toBeNull();
        expect(nothing.target.querySelector('[data-testid="artifactReachRemove"]')).toBeNull();
        nothing.view.$destroy();

        // Sent before this page was opened: Orbit says so with the purchase, never what was sent
        api.payOnArtifact.mockResolvedValue({ ...found, sentWords: true });
        const { say, target, view } = await mount();
        await say(restore);
        const byId = (id: string) => target.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        const press = async (id: string) => {
            byId(id)?.click();
            await settle();
        };
        api.payOnArtifact.mockClear();
        await press("artifactReachRemove");
        expect(byId("artifactReachAsk")?.textContent).toContain("The seller may already have seen it.");
        await press("artifactReachKeep");
        expect(api.payOnArtifact).not.toHaveBeenCalled();

        await press("artifactReachRemove");
        api.payOnArtifact.mockResolvedValueOnce({ saved: false });
        await press("artifactReachRemoveYes");
        expect(byId("artifactReachAsk")?.textContent).toContain("Couldn’t remove it. Try again.");
        api.payOnArtifact.mockResolvedValue({ saved: true });
        await press("artifactReachRemoveYes");
        expect(api.payOnArtifact).toHaveBeenLastCalledWith("a1", undefined, {
            reach: { contact: "", note: "" },
            recoveryCode: expect.any(String),
        });
        expect(byId("artifactReachRemoved")).not.toBeNull();
        expect(byId("artifactReachRemove")).toBeNull();
        view.$destroy();
    });

    it("o1, o2: a guest who paid is given the receipt link to keep (the code in its fragment) and told once it is copied", async () => {
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValue({ status: "paid", testPayment: false });
        const written: string[] = [];
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: (value: string) => (written.push(value), Promise.resolve()) },
        });
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, text, press, target, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        expect(text()).toContain("Checking your payment…");
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        expect(text()).toBe(
            "Paid. Thank you. A guest purchase on this browser. Save your private receipt link: it brings this purchase back on any device, so share it with no one. Copy private receipt link Let the seller reach you"
        );
        await press("copy");
        expect(written).toHaveLength(1);
        expect(written[0]).toMatch(/^https:\/\/play\.test\/a\/a1#receipt=[A-Za-z0-9_-]{43}$/);
        expect(text()).toBe(
            "Private receipt link copied. Keep it somewhere safe, like your notes or email. Anyone who has it can bring this purchase back. Copied Let the seller reach you"
        );
        expect((target.querySelector('[data-testid="artifactPay-copy"]') as HTMLButtonElement).disabled).toBe(true);
        view.$destroy();
    });

    it("gives a guest who paid on a published Public page the receipt link too, and none on one that was never published", async () => {
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValue({ status: "paid", testPayment: false });
        const written: string[] = [];
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: (value: string) => (written.push(value), Promise.resolve()) },
        });
        vi.spyOn(window, "open").mockReturnValue(null);
        const published = await mount(false, "public", { version: 3, at: "2026-11-20T09:12:00Z" });
        await published.say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        await published.press("copy");
        expect(written[0]).toMatch(/^https:\/\/play\.test\/a\/a1#receipt=[A-Za-z0-9_-]{43}$/);
        published.view.$destroy();
        document.body.innerHTML = "";

        // Nothing published: Orbit has no public page for it, so there is no receipt link to give
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o2", checkoutUrl: "https://checkout.examplepay.com/c2", app: "Example" })
            .mockResolvedValue({ status: "paid", testPayment: false });
        const never = await mount(false, "public", null);
        await never.say({ universe: "use-app", app: "examplepay", request: "r2", session: "s2" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        expect(never.target.querySelector('[data-testid="artifactPay-copy"]')).toBeNull();
        never.view.$destroy();
        document.body.innerHTML = "";

        // Shared by link and never published is the same: the link opens nothing outside the chat
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o3", checkoutUrl: "https://checkout.examplepay.com/c3", app: "Example" })
            .mockResolvedValue({ status: "paid", testPayment: false });
        const linkNever = await mount(false, "link", null);
        await linkNever.say({ universe: "use-app", app: "examplepay", request: "r3", session: "s3" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        expect(linkNever.target.querySelector('[data-testid="artifactPay-copy"]')).toBeNull();
        linkNever.view.$destroy();
    });

    it("shows the receipt link to copy by hand when the browser would not copy it", async () => {
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValue({ status: "paid", testPayment: false });
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: { writeText: () => Promise.reject(new Error("denied")) },
        });
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, press, target, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        expect(target.querySelector('[data-testid="artifactReceiptText"]')).toBeNull();
        await press("copy");
        await settle();
        expect(target.querySelector('[data-testid="artifactPayLine"]')?.textContent).toContain("Could not copy it");
        expect(target.querySelector('[data-testid="artifactReceiptText"]')?.getAttribute("aria-label")).toBe(
            "Private receipt link"
        );
        expect(target.querySelector('[data-testid="artifactReceiptText"]')?.textContent).toMatch(
            /^https:\/\/play\.test\/a\/a1#receipt=[A-Za-z0-9_-]{43}$/
        );
        view.$destroy();
    });

    it("does not show a copy that failed, or say it is copied, on a newer checkout that took the line meanwhile", async () => {
        let deny: (error: Error) => void = () => undefined;
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
                writeText: () =>
                    new Promise<void>((_resolve, reject) => {
                        deny = reject;
                    }),
            },
        });
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValueOnce({ status: "paid", testPayment: false })
            // The next checkout starts, and its order is never answered about: the line is on "checking"
            .mockResolvedValueOnce({ orderId: "o2", checkoutUrl: "https://checkout.examplepay.com/c2", app: "Example" })
            .mockImplementation(
                () =>
                    new Promise(() => {
                        // never answered
                    })
            );
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, press, target, view, text } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        await press("copy");
        // The page asks again before the browser answers the copy
        await say({ universe: "use-app", app: "examplepay", request: "r2", session: "s1" });
        await vi.advanceTimersByTimeAsync(1_000);
        await settle();
        expect(text()).toContain("Checking your payment");
        expect(text()).not.toContain("Copy private receipt link");
        deny(new Error("denied"));
        await settle();
        expect(text()).not.toContain("Could not copy it");
        expect(target.querySelector('[data-testid="artifactReceiptText"]')).toBeNull();
        view.$destroy();
    });

    it("does not say a copy that went through is copied on a newer, paid checkout that took the line meanwhile", async () => {
        let allow: () => void = () => undefined;
        Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
                writeText: () =>
                    new Promise<void>((resolve) => {
                        allow = resolve;
                    }),
            },
        });
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValueOnce({ status: "paid", testPayment: false })
            .mockResolvedValueOnce({ orderId: "o2", checkoutUrl: "https://checkout.examplepay.com/c2", app: "Example" })
            .mockResolvedValue({ status: "paid", testPayment: false });
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, press, target, view, text } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        await press("copy");
        // The page asks again, and the newer checkout is paid, all before the browser answers the first copy
        await say({ universe: "use-app", app: "examplepay", request: "r2", session: "s1" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        expect(text()).toContain("Copy private receipt link");
        allow();
        await settle();
        // The newer line is as it was: its own button, ready to copy its own link
        expect(text()).not.toContain("copied");
        expect(text()).toContain("Copy private receipt link");
        expect((target.querySelector('[data-testid="artifactPay-copy"]') as HTMLButtonElement).disabled).toBe(false);
        expect(target.querySelector('[data-testid="artifactReceiptText"]')).toBeNull();
        view.$destroy();
    });

    it("says an earlier payment is still being checked, with Check payment, when the order is a long wait, and does not watch it for twenty minutes", async () => {
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValue({ status: "checking", orderId: "o1", longWait: true, pollAfterMs: 3000 });
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, text, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        expect(text()).toBe(
            "We're still checking your earlier payment. If you paid, it will show up here when your payment service confirms it. Buying again starts a new payment. Check payment"
        );
        const calls = api.payOnArtifact.mock.calls.length;
        await vi.advanceTimersByTimeAsync(25 * 60_000);
        await settle();
        expect(api.payOnArtifact).toHaveBeenCalledTimes(calls);
        view.$destroy();
    });

    it("g1, g4: a payment not heard back about says so and offers Check payment, which asks the server and says what it says", async () => {
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValue({ status: "checking", pollAfterMs: 30_000 });
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, text, press, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        await settle();
        expect(text()).toBe(
            "We haven't heard back about your payment yet. If you paid, it still counts. Check it here before paying again. Check payment"
        );
        api.payOnArtifact.mockResolvedValueOnce({ status: "not_paid", orderId: "o1", pollAfterMs: 3000 });
        await press("check");
        expect(api.payOnArtifact).toHaveBeenLastCalledWith("a1", undefined, {
            check: true,
            intentId: expect.stringMatching(/^[A-Za-z0-9_-]{24}$/),
            recoveryCode: expect.any(String),
        });
        expect(text()).toBe(
            "Not paid yet. If you already paid, it can take a while to show. Check it here before paying again. Check payment"
        );
        api.payOnArtifact.mockResolvedValueOnce({
            status: "paid",
            testPayment: true,
            orderId: "o1",
            pollAfterMs: 3000,
        });
        await press("check");
        expect(text()).toBe(
            "Test payment received. No money moved. Only a live payment counts as a purchase. Let the seller reach you"
        );
        view.$destroy();
    });

    it("u2, u3: a page with no request id of its own gets a line that says it needs an update: Check payment for a buyer, 'ask Nova' for the owner", async () => {
        const buyer = await mount(false);
        await buyer.say({ universe: "use-app", app: "examplepay" });
        expect(buyer.text()).toBe(
            "This page's pay button needs an update. If you already paid, check it here before paying again. Check payment"
        );
        expect(buyer.heard).toEqual([]);
        buyer.view.$destroy();
        document.body.innerHTML = "";

        const owner = await mount(true);
        await owner.say({ universe: "use-app", app: "examplepay" });
        expect(owner.text()).toBe(
            "This page's pay button needs an update. Ask Nova to make the page again. Check payment"
        );
        owner.view.$destroy();
    });

    it("o3, o4: a page that asked for its purchase and found none gets a quiet Bought this before? that can be closed", async () => {
        api.payOnArtifact.mockResolvedValue({ status: "none", testPayment: false, orderId: null, pollAfterMs: 3000 });
        const { say, text, press, line, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "load1", session: "s1", restore: true });
        expect(text()).toBe("× Bought this before? Restore purchase");
        await press("restore");
        expect(text()).toBe(
            "× No purchase found in this browser. Open the receipt link you saved when you paid. It brings your purchase back here."
        );
        (document.querySelector('[data-testid="artifactPayClose"]') as HTMLButtonElement).click();
        await settle();
        expect(line()).toBeNull();
        view.$destroy();
    });

    it("gives no receipt link to keep when the page is not shared by link", async () => {
        api.payOnArtifact
            .mockResolvedValueOnce({ orderId: "o1", checkoutUrl: "https://checkout.examplepay.com/c1", app: "Example" })
            .mockResolvedValue({ status: "paid", testPayment: false });
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, text, view } = await mount(false, "me");
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await vi.advanceTimersByTimeAsync(3_000);
        await settle();
        expect(text()).toBe(
            "Paid. Thank you. It's kept in this browser, so it comes back whenever you open this page here. Let the seller reach you"
        );
        view.$destroy();
    });

    it("never says a newer version for an older page: the page of the version before goes at the switch, and the new one's says its own before its pictures have loaded (CodeRabbit and money read, 26 Nov)", async () => {
        const nothingBought = { status: "none", testPayment: false, orderId: null, pollAfterMs: 3000 };
        const fourth = () => {
            const four = opened(false, "link");
            api.fetchArtifact.mockResolvedValue({
                ...four,
                version: { ...four.version, number: 4, url: "https://files.test/4" },
            });
        };
        const sayFrom = async (source: Window | null, data: unknown) => {
            window.dispatchEvent(new MessageEvent("message", { source, data }));
            await settle();
        };
        const versionsSent = () =>
            api.payOnArtifact.mock.calls.map((call) => (call[2] as { shownVersion?: number }).shownVersion);
        vi.spyOn(window, "open").mockReturnValue(null);

        // Version 3's page has never said anything. Version 4 is asked for and comes on show, and version 3's page taps Pay
        // before version 4's has loaded: it is no longer this window's frame, so nothing is asked for, and never with 4
        api.payOnArtifact.mockReturnValue(new Promise<never>(() => {}));
        const silent = await mount();
        const silentOld = silent.frame.contentWindow;
        fourth();
        silent.cowebsite.version.set(4);
        await settle();
        const fresh = silent.target.querySelector('[data-testid="artifactFrame"]') as HTMLIFrameElement;
        expect(fresh).not.toBe(silent.frame);
        expect(heldAddress(fresh)).toBe("https://files.test/4");
        await sayFrom(silentOld, { universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        expect(versionsSent()).toEqual([]);
        // Version 4's own page speaks before the frame's load event (its pictures still coming): it says 4
        await sayFrom(fresh.contentWindow, { universe: "use-app", app: "examplepay", request: "r2", session: "s2" });
        expect(versionsSent()).toEqual([4]);
        silent.view.$destroy();

        // Version 3's page spoke when it loaded (it asked whether this visitor already bought): after the switch it is gone too
        api.fetchArtifact.mockReset();
        api.payOnArtifact
            .mockReset()
            .mockResolvedValueOnce(nothingBought)
            .mockReturnValue(new Promise<never>(() => {}));
        const spoke = await mount();
        await spoke.say({ universe: "use-app", app: "examplepay", request: "r0", session: "s1", restore: true });
        const spokeOld = spoke.frame.contentWindow;
        fourth();
        spoke.cowebsite.version.set(4);
        await settle();
        api.payOnArtifact.mockClear();
        await sayFrom(spokeOld, { universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        expect(versionsSent()).toEqual([]);
        spoke.view.$destroy();
    });

    it("renews a stopped address when the holder says its page loaded again, and listens to no other window", async () => {
        const { target, frame, view } = await mount(false, "link", PUBLISHED, false);
        const openings = () => api.fetchArtifact.mock.calls.filter((call) => call[2] !== undefined).length;
        await vi.advanceTimersByTimeAsync(301_000);
        await settle();
        const say = async (source: Window | null) => {
            window.dispatchEvent(new MessageEvent("message", { source, data: "universe-artifact-reloaded" }));
            await settle();
        };

        const before = openings();
        await say(window);
        expect(openings()).toBe(before);
        await say(frame.contentWindow);
        expect(openings()).toBe(before + 1);
        expect(target.querySelector('[data-testid="artifactFrame"]')).not.toBeNull();
        view.$destroy();
    });

    it("puts the screen in the page's place when it tried to go to another website, until it is asked for again", async () => {
        const { target, frame, view } = await mount(false, "link", PUBLISHED, false);
        const find = (name: string) => target.querySelector(`[data-testid="${name}"]`);
        const openings = () => api.fetchArtifact.mock.calls.filter((call) => call[2] !== undefined).length;
        const say = async (source: Window | null, to: string) => {
            const data = { universe: "universe-artifact-left", to };
            window.dispatchEvent(new MessageEvent("message", { source, data }));
            await settle();
        };

        // Only this window's own frame is believed
        await say(window, "https://other.example");
        expect(find("artifactLeft")).toBeNull();

        // Whatever the address carried beside the site itself is left behind
        await say(frame.contentWindow, "https://name:secret@other.example/path?typed=words#more");
        expect(find("artifactFrame")).toBeNull();
        expect(find("artifactLeftSite")?.textContent?.trim()).toBe("other.example");
        expect(find("artifactLeftOpen")?.getAttribute("href")).toBe("https://other.example/");
        expect(find("artifactLeftOpen")?.textContent?.trim()).toBe("Open other.example's homepage");
        expect(find("artifactLeftOpen")?.getAttribute("rel")).toBe("noopener noreferrer");

        const before = openings();
        (find("artifactLeftBack") as HTMLButtonElement).click();
        await settle();
        // A private address is made for one drawing, so the page comes back from a new one
        expect(openings()).toBe(before + 1);
        const again = find("artifactFrame") as HTMLIFrameElement;
        expect(find("artifactLeft")).toBeNull();
        expect(heldAddress(again)).toBe(heldAddress(frame));

        // An address that is no website has no name and nothing to open
        await say(again.contentWindow, "data");
        expect(find("artifactLeft")).not.toBeNull();
        expect(find("artifactLeftSite")).toBeNull();
        expect(find("artifactLeftOpen")).toBeNull();
        view.$destroy();
    });

    it("keeps the page's own frame while its address is renewed, and says the version on show after the Code view (money read, 26 Nov)", async () => {
        const versionsSent = () =>
            api.payOnArtifact.mock.calls.map((call) => (call[2] as { shownVersion?: number }).shownVersion);
        const sayFrom = async (source: Window | null, data: unknown) => {
            window.dispatchEvent(new MessageEvent("message", { source, data }));
            await settle();
        };
        const frameNow = (target: HTMLElement) =>
            target.querySelector('[data-testid="artifactFrame"]') as HTMLIFrameElement;
        const renewedAt = (url: string) => {
            const again = opened(false, "link");
            api.fetchArtifact.mockResolvedValue({ ...again, version: { ...again.version, url, urlHasMedia: true } });
        };
        // Each try ends at once (refused), so the next one is not waiting behind it
        const { ArtifactRequestError } = await import("../../Artifacts/ArtifactApi");
        vi.spyOn(window, "open").mockReturnValue(null);
        api.payOnArtifact.mockRejectedValue(new ArtifactRequestError(409, "not_published"));

        // A page with songs is opened again at a new address before its address stops: the same frame, the same version
        const { target, frame, view } = await mount(false, "link", PUBLISHED, true);
        renewedAt("https://files.test/3b");
        await vi.advanceTimersByTimeAsync(299_000);
        await settle();
        // (A visitor with the page open also asks now and then whether its owner published something else: no version named)
        expect(api.fetchArtifact.mock.calls.filter((call) => call[2] !== undefined).at(-1)).toEqual([
            "a1",
            undefined,
            3,
        ]);
        expect(frameNow(target)).toBe(frame);
        expect(heldAddress(frame)).toBe("https://files.test/3b");
        await sayFrom(frame.contentWindow, { universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        expect(versionsSent()).toEqual([3]);

        // The Code view has no frame; back from it, the page is drawn again in a frame of its own, and says the version on show
        api.payOnArtifact.mockClear();
        renewedAt("https://files.test/3c");
        (target.querySelector('[data-testid="artifactCode"]') as HTMLButtonElement).click();
        await settle();
        expect(target.querySelector('[data-testid="artifactFrame"]')).toBeNull();
        (target.querySelector('[data-testid="artifactCode"]') as HTMLButtonElement).click();
        await settle();
        const afterCode = frameNow(target);
        expect(afterCode).not.toBe(frame);
        await sayFrom(afterCode.contentWindow, {
            universe: "use-app",
            app: "examplepay",
            request: "r2",
            session: "s2",
        });
        expect(versionsSent()).toEqual([3]);
        view.$destroy();
    });

    it("gives a fresh frame when the version on show is opened again from Back to latest, and the page before it is no longer heard (money read, 26 Nov)", async () => {
        const { ArtifactRequestError } = await import("../../Artifacts/ArtifactApi");
        const versionsSent = () =>
            api.payOnArtifact.mock.calls.map((call) => (call[2] as { shownVersion?: number }).shownVersion);
        vi.spyOn(window, "open").mockReturnValue(null);
        api.payOnArtifact
            .mockRejectedValueOnce(new ArtifactRequestError(409, "page_changed"))
            .mockReturnValue(new Promise<never>(() => {}));
        const { target, frame, say, press, view } = await mount();
        const before = frame.contentWindow;
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        await press("latest");
        const fresh = target.querySelector('[data-testid="artifactFrame"]') as HTMLIFrameElement;
        expect(fresh).not.toBe(frame);
        api.payOnArtifact.mockClear();
        window.dispatchEvent(
            new MessageEvent("message", {
                source: before,
                data: { universe: "use-app", app: "examplepay", request: "r2", session: "s1" },
            })
        );
        await settle();
        expect(versionsSent()).toEqual([]);
        window.dispatchEvent(
            new MessageEvent("message", {
                source: fresh.contentWindow,
                data: { universe: "use-app", app: "examplepay", request: "r3", session: "s2" },
            })
        );
        await settle();
        expect(versionsSent()).toEqual([3]);
        view.$destroy();
    });

    it("offers the latest version on a page that was updated since it was opened, and opens it fresh with one tap (CodeRabbit, 26 Nov)", async () => {
        const { ArtifactRequestError } = await import("../../Artifacts/ArtifactApi");
        api.payOnArtifact.mockRejectedValueOnce(new ArtifactRequestError(409, "page_changed"));
        vi.spyOn(window, "open").mockReturnValue(null);
        const { say, text, press, line, view } = await mount();
        await say({ universe: "use-app", app: "examplepay", request: "r1", session: "s1" });
        expect(text()).toBe("This page was updated. Open the latest version to see it before you pay. Back to latest");
        api.fetchArtifact.mockClear();
        await press("latest");
        expect(api.fetchArtifact).toHaveBeenCalledWith("a1", undefined, undefined, "window");
        expect(line()).toBeNull();
        view.$destroy();
    });
});
