import { describe, expect, it, vi } from "vitest";
import {
    ARTIFACT_LEFT,
    ARTIFACT_SANDBOX,
    artifactHolderDocument,
    HOLDER_SANDBOX,
    otherSite,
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
        expect(policyOf(holder)).toBe("frame-src https://files.test/a1/v2/index.html");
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
            "frame-src https://files.test/a%3Bb%2Cc.html"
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

    it("names the page as its own frame is named, and says when the page loads again", () => {
        const { outer, page, window, loaded } = runHolder();
        loaded();
        expect(page.title).toBe("Menu by Omar");
        expect(outer.postMessage).not.toHaveBeenCalled();
        window.frameElement.title = "Menu by Sara";
        loaded();
        expect(page.title).toBe("Menu by Sara");
        expect(outer.postMessage).toHaveBeenCalledWith("universe-artifact-reloaded", "*");
    });

    it("says where the page was going when its move is stopped, and nothing for any other rule", () => {
        const { outer, violated } = runHolder();
        violated({ effectiveDirective: "img-src", blockedURI: "https://other.example" });
        violated({
            effectiveDirective: "frame-src",
            blockedURI: "https://ads.example",
            sourceFile: "moz-extension://x/a.js",
        });
        expect(outer.postMessage).not.toHaveBeenCalled();
        violated({ effectiveDirective: "frame-src", blockedURI: "https://other.example" });
        expect(outer.postMessage.mock.calls).toEqual([[{ universe: ARTIFACT_LEFT, to: "https://other.example" }, "*"]]);
    });

    it("names the other website and offers its front page only, and nothing for an address that is no website", () => {
        expect(otherSite("https://account-login.example/sign?next=1")).toEqual({
            name: "account-login.example",
            address: "https://account-login.example/",
        });
        expect(otherSite("http://other.example:8080")?.name).toBe("other.example:8080");
        for (const to of ["data", "blob", "javascript:void 0", ""]) expect(otherSite(to)).toBeNull();
    });
});
