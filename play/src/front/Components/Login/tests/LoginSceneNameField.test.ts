import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// LoginScene pulls in the game manager, the Phaser scenes and the room store, so it cannot be rendered in a unit test.
// What matters here is the markup the browser reads, and that sits in the source, so the test reads the source.
const source = readFileSync(resolve(__dirname, "../LoginScene.svelte"), "utf8");

function inputTagText(): string {
    const start = source.lastIndexOf("<input", source.indexOf('data-testid="loginSceneNameInput"'));
    const end = source.indexOf("/>", start);
    return source.slice(start, end + 2);
}

describe("the sign-in name field", () => {
    it("is marked as a chosen display name, so a phone does not offer the saved card holder name", () => {
        const tag = inputTagText();
        expect(tag).toContain('autocomplete="nickname"');
        expect(tag).not.toContain('autocomplete="off"');
    });

    it("keeps its name and the password manager opt-outs", () => {
        const tag = inputTagText();
        expect(tag).toContain('name="display-name"');
        expect(tag).toContain("data-1p-ignore");
        expect(tag).toContain('data-lpignore="true"');
        expect(tag).toContain("data-bwignore");
        expect(tag).toContain('data-form-type="other"');
    });

    it("is the only text field in the form, so the form needs no autocomplete of its own", () => {
        expect(source.match(/<input\b/g)).toHaveLength(1);
        const formTag = /<form\b[^>]*>/.exec(source)?.[0] ?? "";
        expect(formTag).not.toContain("autocomplete");
    });
});
