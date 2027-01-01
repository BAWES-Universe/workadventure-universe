import { describe, expect, it, vi } from "vitest";
import {
    ARTIFACT_DRAWN,
    ARTIFACT_DRAWN_ASKED,
    ARTIFACT_LEFT,
    ARTIFACT_SANDBOX,
    artifactHolderDocument,
    HOLDER_SANDBOX,
    otherSite,
    RELOAD_WAIT_MS,
} from "../../../src/front/Artifacts/artifactHolder";

const read = (holder: string) => new DOMParser().parseFromString(holder, "text/html");
const policyOf = (holder: string) =>
    read(holder).querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content");

/** Runs the holder's script against a stand-in page and window. */
function runHolder() {
    const script = read(artifactHolderDocument("https://files.test/1")).querySelector("script")?.textContent;
    const inner = { postMessage: vi.fn() };
    const page = { contentWindow: inner, title: "" };
    const outer = { postMessage: vi.fn() };
    const window = { frameElement: { title: "Menu by Omar" } };
    let listener: (event: { source: unknown; data: unknown }) => void = () => {};
    let violated: (event: Record<string, string>) => void = () => {};
    let loaded: () => void = () => {};
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function("addEventListener", "parent", "document", "window", "grab", `${script ?? ""}\ngrab(loaded);`)(
        (type: string, added: typeof listener & typeof violated) => {
            if (type === "message") listener = added;
            if (type === "securitypolicyviolation") violated = added;
        },
        outer,
        { getElementById: () => page },
        window,
        (added: () => void) => (loaded = added)
    );
    return { inner, outer, page, window, say: listener, violated, loaded };
}

describe("the holder page of an artifact's frame", () => {
    it("may hold only the artifact's own address", () => {
        const holder = artifactHolderDocument("https://files.test/a1/v2/index.html?x=1");
        expect(policyOf(holder)).toBe(
            "frame-src https://files.test/a1/v2/index.html blob: mailto: tel: sms: whatsapp:"
        );
        const page = read(holder).getElementById("page");
        expect(page?.getAttribute("src")).toBe("https://files.test/a1/v2/index.html?x=1");
        expect(page?.getAttribute("sandbox")).toBe(ARTIFACT_SANDBOX);
        expect(page?.getAttribute("allow")).toBe("");
        expect(page?.getAttribute("referrerpolicy")).toBe("no-referrer");
    });

    it("keeps the game's origin for the holder only, never for the artifact's own frame", () => {
        expect(HOLDER_SANDBOX).toBe(`${ARTIFACT_SANDBOX} allow-same-origin`);
        expect(ARTIFACT_SANDBOX).not.toContain("allow-same-origin");
        expect(ARTIFACT_SANDBOX).not.toContain("allow-top-navigation");
    });

    it("writes what would end a policy source as codes, and holds nothing for an address that is not a web one", () => {
        expect(policyOf(artifactHolderDocument("https://files.test/a;b,c.html"))).toBe(
            "frame-src https://files.test/a%3Bb%2Cc.html blob: mailto: tel: sms: whatsapp:"
        );
        for (const address of ["data:text/html,hi", "javascript:void 0", "not an address"]) {
            expect(policyOf(artifactHolderDocument(address))).toBe("frame-src 'none'");
        }
    });

    it("keeps an address with quotes and tags as text", () => {
        const address = `https://files.test/1?a="><script>bad()</script>&b='<meta>`;
        const holder = read(artifactHolderDocument(address));
        expect(holder.querySelectorAll("script")).toHaveLength(1);
        expect(holder.querySelectorAll("meta")).toHaveLength(2);
        expect(holder.querySelectorAll("iframe")).toHaveLength(1);
        expect(holder.getElementById("page")?.getAttribute("src")).toBe(address);
    });

    it("passes on the page's AI questions and their answers, with only text and numbers typed", () => {
        const { inner, outer, say } = runHolder();
        const asked = { universe: "use-ai", request: "r1", session: "s1" };
        say({ source: inner, data: { ...asked, inputs: { dish: "soup", people: 2 }, key: { deep: 1 } } });
        say({ source: inner, data: { ...asked, check: true } });
        for (const inputs of ["soup", ["soup"], { dish: { deep: 1 } }])
            say({ source: inner, data: { ...asked, inputs } });
        expect(outer.postMessage.mock.calls).toStrictEqual([
            [{ ...asked, inputs: { dish: "soup", people: 2 } }, "*"],
            [{ ...asked, check: true }, "*"],
            // What cannot be rebuilt stays behind: the window then says the use failed
            [asked, "*"],
            [asked, "*"],
            [asked, "*"],
        ]);

        const told = { universe: "ai-result", status: "ok", request: "r1", session: "s1", text: "Lentil soup" };
        say({ source: outer, data: { ...told, more: { deep: 1 } } });
        say({ source: {}, data: told });
        expect(inner.postMessage.mock.calls).toStrictEqual([[told, "*"]]);
    });

    it("passes on only the payment messages, rebuilt from their own plain fields", () => {
        const { inner, outer, say } = runHolder();
        const asked = { universe: "use-app", app: "shop", request: "r1", session: "s1", restore: true };
        say({ source: inner, data: { ...asked, type: "oauth-success", request: "r1", more: { deep: 1 } } });
        for (const data of ["oauth-success", { type: "oauth-success" }, { universe: "other" }, null]) {
            say({ source: inner, data });
        }
        expect(outer.postMessage.mock.calls).toEqual([[asked, "*"]]);

        const told = { universe: "app-result", status: "paid", request: "r1", session: "s1", test: true };
        say({ source: outer, data: told });
        say({ source: outer, data: { type: "other" } });
        say({ source: {}, data: told });
        say({ source: {}, data: asked });
        expect(inner.postMessage.mock.calls).toEqual([[told, "*"]]);
        expect(outer.postMessage).toHaveBeenCalledTimes(1);
    });

    it("passes on the page's note that it is drawn, bare, and only from the page", () => {
        const { inner, outer, say } = runHolder();
        say({ source: outer, data: { universe: ARTIFACT_DRAWN } });
        say({ source: {}, data: { universe: ARTIFACT_DRAWN } });
        expect(outer.postMessage).not.toHaveBeenCalled();
        expect(inner.postMessage).not.toHaveBeenCalled();
        say({ source: inner, data: { universe: ARTIFACT_DRAWN, renderToken: "x", to: "y" } });
        expect(outer.postMessage.mock.calls).toEqual([[{ universe: ARTIFACT_DRAWN }, "*"]]);
    });

    it("passes the window's question whether the page is drawn down to it, bare, and from no one else", () => {
        const { inner, outer, say } = runHolder();
        say({ source: inner, data: { universe: ARTIFACT_DRAWN_ASKED } });
        say({ source: {}, data: { universe: ARTIFACT_DRAWN_ASKED } });
        expect(inner.postMessage).not.toHaveBeenCalled();
        say({ source: outer, data: { universe: ARTIFACT_DRAWN_ASKED, renderToken: "x" } });
        expect(inner.postMessage.mock.calls).toEqual([[{ universe: ARTIFACT_DRAWN_ASKED }, "*"]]);
        expect(outer.postMessage).not.toHaveBeenCalled();
    });

    it("names the page as its own frame is named, and says when the page loads again", () => {
        vi.useFakeTimers();
        const { outer, page, window, loaded } = runHolder();
        loaded();
        expect(page.title).toBe("Menu by Omar");
        vi.advanceTimersByTime(RELOAD_WAIT_MS);
        expect(outer.postMessage).not.toHaveBeenCalled();
        window.frameElement.title = "Menu by Sara";
        loaded();
        expect(page.title).toBe("Menu by Sara");
        vi.advanceTimersByTime(RELOAD_WAIT_MS);
        expect(outer.postMessage).toHaveBeenCalledWith("universe-artifact-reloaded", "*");
        vi.useRealTimers();
    });

    it("says where the page was going when its move is stopped, whatever name its script gives itself", () => {
        const { outer, violated } = runHolder();
        violated({ effectiveDirective: "img-src", blockedURI: "https://other.example" });
        expect(outer.postMessage).not.toHaveBeenCalled();
        violated({
            effectiveDirective: "frame-src",
            blockedURI: "https://other.example",
            sourceFile: "moz-extension://x/a.js",
        });
        expect(outer.postMessage.mock.calls).toEqual([[{ universe: ARTIFACT_LEFT, to: "https://other.example" }, "*"]]);
    });

    it("never says the page loaded again once its move was stopped, whichever the browser tells first", () => {
        vi.useFakeTimers();
        for (const loadFirst of [true, false]) {
            const { outer, violated, loaded } = runHolder();
            const stop = () => violated({ effectiveDirective: "frame-src", blockedURI: "https://other.example" });
            loaded();
            for (const happen of loadFirst ? [loaded, stop] : [stop, loaded]) happen();
            vi.advanceTimersByTime(RELOAD_WAIT_MS);
            expect(outer.postMessage.mock.calls).toEqual([
                [{ universe: ARTIFACT_LEFT, to: "https://other.example" }, "*"],
            ]);
        }
        vi.useRealTimers();
    });

    it("names the other website and offers its front page only, and nothing for no website or the page's own host", () => {
        const own = "https://files.test/a1/index.html";
        expect(otherSite("https://account-login.example/sign?next=1", own)).toEqual({
            name: "account-login.example",
            address: "https://account-login.example/",
        });
        expect(otherSite("http://other.example:8080", own)?.name).toBe("other.example:8080");
        for (const to of ["data", "blob", "javascript:void 0", "", "https://files.test"]) {
            expect(otherSite(to, own)).toBeNull();
        }
    });
});
