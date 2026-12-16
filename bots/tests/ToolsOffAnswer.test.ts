import { describe, it, expect } from "vitest";
import { heldToolsOff, holdToolsOff, toolsOffClosing, TOOLS_OFF_LINE, type ToolsOffOutcome } from "../ai/ToolsOffAnswer";

const NAMES = ["make_artifact", "change_artifact", "make_file", "generate_music"];

describe("heldToolsOff", () => {
    it("holds a tool call typed as words, in the shapes models fall back to", () => {
        for (const text of [
            'make_artifact: {"title":"x","media":["m1"]}',
            'Sure, here it is:\nmake_artifact: {"title":"x"}',
            'make_artifact({"title":"x"})',
            '```json\nmake_artifact: {"title":"x"}\n```',
            '- `change_artifact`: {"id":"a1"}',
            '{"name":"make_artifact","arguments":{"title":"x"}}',
            '```json\n{"tool_calls":[{"function":{"name":"make_file"}}]}\n```',
            '[{"name":"generate_music","parameters":{"prompt":"x"}}]',
            '<tool_call>{"name":"make_artifact"}</tool_call>',
            "<function_calls><invoke name=\"make_artifact\">",
            "<｜DSML｜function_calls>",
        ]) {
            expect(heldToolsOff(text, NAMES), text).toMatchObject({ reason: "written tool call" });
        }
        expect(heldToolsOff('make_artifact: {"title":"x"}', NAMES)?.tool).toBe("make_artifact");
        expect(heldToolsOff('make_file: {"name":"a.md"}', NAMES)?.tool).toBe("make_file");
    });

    it("holds a whole page, and a large style or script block", () => {
        const big = "a{color:red}".repeat(60);
        for (const text of [
            "<!DOCTYPE html><html><body>hi</body></html>",
            "Here you go:\n<html lang=en>\n<head></head>",
            "<body><h1>x</h1></body>",
            `<style>${big}</style><div>x</div>`,
            `<script>${"let a = 1;".repeat(60)}</script>`,
            `<style>${big}`,
        ]) {
            expect(heldToolsOff(text, NAMES), text).toMatchObject({ reason: "whole page" });
        }
        expect(heldToolsOff("<!DOCTYPE html><html>make_artifact", NAMES)?.tool).toBe("make_artifact");
    });

    it("lets ordinary answers through", () => {
        for (const text of [
            "",
            "   ",
            "Your song is ready: an upbeat 8-bit funk tune.",
            "I made the page. Open the card above to see it.",
            "I can't make an artifact right now, so I will describe it instead: a grid with four cards.",
            "Use <b>bold</b> and <i>italic</i> in your note.",
            "A <style> tag holds CSS, like <style>a{color:red}</style>.",
            "The tool make_artifact makes pages, but that is all I will say about it.",
            '{"city":"Kuwait","temp":31}',
            "name: Khalid\nrole: owner",
        ]) {
            expect(heldToolsOff(text, NAMES), text).toBeUndefined();
        }
    });
});

describe("holdToolsOff", () => {
    async function* stream(parts: string[], meta: Record<string, unknown> = { tokensUsed: 3 }) {
        for (const content of parts) yield { content, done: false };
        yield { content: "", done: true, metadata: meta };
    }
    const run = async (parts: string[]) => {
        const outcome: ToolsOffOutcome = { text: "" };
        const out: any[] = [];
        for await (const chunk of holdToolsOff(stream(parts), outcome, NAMES)) out.push(chunk);
        return { outcome, out };
    };

    it("says a clean answer in one piece just before the done chunk", async () => {
        const { outcome, out } = await run(["Your ", "song ", "is ready."]);
        expect(out.map((c) => c.content)).toEqual(["Your song is ready.", ""]);
        expect(out.at(-1)).toMatchObject({ done: true, metadata: { tokensUsed: 3 } });
        expect(outcome.held).toBeUndefined();
    });

    it("never says a held answer, however it is cut into pieces, and tells the caller", async () => {
        const { outcome, out } = await run(["make_", 'artifact: {"ti', 'tle":"x"}']);
        expect(out.map((c) => c.content).join("")).toBe("");
        expect(out).toHaveLength(1);
        expect(out[0].done).toBe(true);
        expect(outcome.held).toMatchObject({ reason: "written tool call", tool: "make_artifact" });
    });

    it("passes usage and steps on without the words", async () => {
        async function* withUsage() {
            yield { content: "Hi", done: false, toolStepResults: [{ id: "s", ok: true }] };
            yield { content: "", done: true, metadata: { tokensUsed: 1 } };
        }
        const outcome: ToolsOffOutcome = { text: "" };
        const out: any[] = [];
        for await (const chunk of holdToolsOff(withUsage(), outcome, NAMES)) out.push(chunk);
        expect(out[0]).toMatchObject({ content: "", toolStepResults: [{ id: "s", ok: true }] });
        expect(out[1]).toMatchObject({ content: "Hi", done: false });
    });

    it("says what it had so far when the stream breaks, unless that is held", async () => {
        async function* breaks(text: string) {
            yield { content: text, done: false };
            throw new Error("socket closed");
        }
        for (const [text, said] of [["Half an answ", "Half an answ"], ["<!DOCTYPE html><html>", ""]] as const) {
            const outcome: ToolsOffOutcome = { text: "" };
            const out: any[] = [];
            await expect(
                (async () => {
                    for await (const chunk of holdToolsOff(breaks(text), outcome, NAMES)) out.push(chunk);
                })()
            ).rejects.toThrow("socket closed");
            expect(out.map((c) => c.content).join("")).toBe(said);
            expect(!!outcome.held).toBe(said === "");
        }
    });
});

describe("toolsOffClosing", () => {
    it("says plainly that tools are off and names no tool", () => {
        expect(toolsOffClosing()).toBe(TOOLS_OFF_LINE);
        expect(toolsOffClosing("Continue this reply.")).toBe(`Continue this reply.\n\n${TOOLS_OFF_LINE}`);
        expect(TOOLS_OFF_LINE).toMatch(/Tools are off/);
        expect(TOOLS_OFF_LINE).not.toMatch(/make_|change_|_file|_artifact|media/i);
    });
});
