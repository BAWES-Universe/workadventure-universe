import { describe, expect, it, vi } from "vitest";
import { ARTIFACT_SANDBOX, artifactHolderDocument } from "../../../src/front/Artifacts/artifactHolder";

const read = (holder: string) => new DOMParser().parseFromString(holder, "text/html");
const policyOf = (holder: string) =>
    read(holder).querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content");

describe("the holder page of an artifact's frame", () => {
    it("may hold only the artifact's own address", () => {
        const holder = artifactHolderDocument("https://files.test/a1/v2/index.html?x=1", "Quests board");
        expect(policyOf(holder)).toBe("frame-src https://files.test/a1/v2/index.html");
        const page = read(holder).getElementById("page");
        expect(page?.getAttribute("src")).toBe("https://files.test/a1/v2/index.html?x=1");
        expect(page?.getAttribute("sandbox")).toBe(ARTIFACT_SANDBOX);
        expect(page?.getAttribute("allow")).toBe("");
        expect(page?.getAttribute("referrerpolicy")).toBe("no-referrer");
    });

    it("writes what would end a policy source as codes, and holds nothing for an address that is not a web one", () => {
        expect(policyOf(artifactHolderDocument("https://files.test/a;b,c.html", "T"))).toBe(
            "frame-src https://files.test/a%3Bb%2Cc.html"
        );
        for (const address of ["data:text/html,hi", "javascript:void 0", "not an address"]) {
            expect(policyOf(artifactHolderDocument(address, "T"))).toBe("frame-src 'none'");
        }
    });

    it("keeps a title as text", () => {
        const holder = artifactHolderDocument("https://files.test/1", '"><script>bad()</script>');
        expect(read(holder).querySelectorAll("script")).toHaveLength(1);
        expect(read(holder).getElementById("page")?.getAttribute("title")).toBe('"><script>bad()</script>');
    });

    it("passes messages only between the page it holds and the window that holds it", () => {
        const script = read(artifactHolderDocument("https://files.test/1", "T")).querySelector("script")?.textContent;
        const inner = { postMessage: vi.fn() };
        const outer = { postMessage: vi.fn() };
        let listener: (event: { source: unknown; data: unknown }) => void = () => {};
        let loaded: () => void = () => {};
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        new Function("addEventListener", "parent", "document", "grab", `${script ?? ""}\ngrab(loaded);`)(
            (_type: string, added: typeof listener) => (listener = added),
            outer,
            { getElementById: () => ({ contentWindow: inner }) },
            (added: () => void) => (loaded = added)
        );

        listener({ source: inner, data: "from the page" });
        listener({ source: outer, data: "from the window" });
        listener({ source: {}, data: "from anyone else" });
        expect(outer.postMessage.mock.calls).toEqual([["from the page", "*"]]);
        expect(inner.postMessage.mock.calls).toEqual([["from the window", "*"]]);

        // The first load is the page arriving; a later one is told
        loaded();
        expect(outer.postMessage).toHaveBeenCalledTimes(1);
        loaded();
        expect(outer.postMessage).toHaveBeenLastCalledWith("universe-artifact-reloaded", "*");
    });
});
