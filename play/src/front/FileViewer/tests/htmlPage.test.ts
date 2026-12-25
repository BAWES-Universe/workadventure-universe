import { describe, expect, it } from "vitest";
import { badgeOfKind, chatFileOpensInViewer, fileKindOf } from "../fileKinds";
import { PAGE_POLICY, PAGE_SANDBOX, isPageFile, pageFrameDocument } from "../htmlPage";

/** The page a wrapper holds, read back from its inner frame. */
function innerPage(wrapper: string): string {
    const holder = document.createElement("template");
    holder.innerHTML = wrapper;
    return holder.content.querySelector("iframe")?.getAttribute("srcdoc") ?? "";
}

describe("HTML files in the viewer", () => {
    it("knows a page by its ending, and opens it from its chat card", () => {
        expect(isPageFile("rave.html")).toBe(true);
        expect(isPageFile("INDEX.HTM")).toBe(true);
        expect(isPageFile("page.html.txt")).toBe(false);
        expect(isPageFile("app.ts")).toBe(false);
        expect(chatFileOpensInViewer("rave.html")).toBe(true);
    });

    it("calls it a page on its card, and other code still code", () => {
        expect(badgeOfKind(fileKindOf("rave.html")!, "rave.html")).toMatchObject({
            label: "HTML",
            kindName: "Web page file",
        });
        expect(badgeOfKind(fileKindOf("welcome.ts")!, "welcome.ts")).toMatchObject({ label: "TS", kindName: "Code" });
    });

    it("never gives the page the game's origin, and lets it call no other site", () => {
        expect(PAGE_SANDBOX).not.toContain("allow-same-origin");
        expect(PAGE_SANDBOX).not.toContain("allow-top-navigation");
        expect(PAGE_POLICY).toContain("default-src 'none'");
        expect(PAGE_POLICY).toContain("connect-src data: blob:;");
        expect(PAGE_POLICY).not.toContain("*");
    });

    it("keeps the file as written, after the policy, so nothing in it comes first", () => {
        const file = `<!doctype html><title>"Rave" &amp; lights</title><script>window.x = "</iframe>" && 1;</script>`;
        const wrapper = pageFrameDocument(file);
        const page = innerPage(wrapper);
        expect(page.endsWith(file)).toBe(true);
        expect(page.indexOf("Content-Security-Policy")).toBeLessThan(page.indexOf("<script>"));
        expect(wrapper.indexOf("Content-Security-Policy")).toBeLessThan(wrapper.indexOf("<iframe"));
        // Only one frame: the file could not close the attribute it sits in.
        const holder = document.createElement("template");
        holder.innerHTML = wrapper;
        expect(holder.content.querySelectorAll("iframe")).toHaveLength(1);
    });
});
