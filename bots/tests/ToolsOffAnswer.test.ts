import { describe, it, expect } from "vitest";
import { heldContinuation, heldToolsOff, holdToolsOff, toolsOffClosing, TOOLS_OFF_LINE, type ToolsOffOutcome } from "../ai/ToolsOffAnswer";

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
            // After one short line of introduction
            'Here you go:\n{"name":"make_artifact","arguments":{"title":"x"}}',
            'Here you go:\n```json\n{"tool_calls":[{"function":{"name":"make_file"}}]}\n```',
            'Sure!\n[{"name":"generate_music","parameters":{"prompt":"x"}}]',
            // A call tag in the middle of a line, with its closing tag and a call inside
            'Sure! <tool_call>{"name":"make_artifact","arguments":{"title":"x"}}</tool_call>',
            'Sure! <function_calls><invoke name="make_artifact"><parameter name="title">x</parameter></invoke></function_calls>',
            "On it <tool_call>make_file</tool_call>",
            'Sure! <invoke name="make_artifact"><parameter name="title">x</parameter></invoke>',
            // Another shape of arguments, with a tool the bot has
            '{"tool":"generate_music","input":{"prompt":"x"}}',
            '{"function":"make_file","args":{"name":"a"}}',
        ]) {
            expect(heldToolsOff(text, NAMES), text).toMatchObject({ reason: "written tool call" });
        }
        expect(heldToolsOff('make_artifact: {"title":"x"}', NAMES)?.tool).toBe("make_artifact");
        expect(heldToolsOff('make_file: {"name":"a.md"}', NAMES)?.tool).toBe("make_file");
    });

    it("holds another App's tool only when it is written as a JSON call, and a JSON call that names a tool it has", () => {
        const names = [...NAMES, "search", "fetch"];
        expect(heldToolsOff('search: {"query":"cats"}', names)).toMatchObject({ reason: "written tool call", tool: "search" });
        expect(heldToolsOff('fetch({"url":"https://example.com"})', names)).toMatchObject({ reason: "written tool call", tool: "fetch" });
        expect(heldToolsOff('{"name":"search","arguments":{"query":"cats"}}', names)).toMatchObject({ reason: "written tool call" });
        expect(heldToolsOff('{"name":"Alice","arguments":{"query":"cats"}}', names)).toBeUndefined();
        expect(heldToolsOff("fetch({ method: 'GET' })", names)).toBeUndefined();
    });

    it("holds a whole page, and a large style or script block inside a page's markup", () => {
        const big = "a{color:red}".repeat(60);
        for (const text of [
            "<!DOCTYPE html><html><body>hi</body></html>",
            "Here you go:\n<html lang=en>\n<head></head>",
            "<body><h1>x</h1></body>",
            "```html\n<!DOCTYPE html>\n<html>\n```",
            `<style>${big}</style><div>x</div>`,
            `<div><style>${big}</style><h1>x</h1></div>`,
            `<script>${"let a = 1;".repeat(60)}</script><canvas id=c></canvas>`,
            `<style>${big}<div>x</div>`,
            // A document that starts after a line of introduction
            "Here is your page: <!DOCTYPE html><html><head><title>x</title></head>",
            'Here is your page: <!DOCTYPE html>\n<html lang="en">',
            "Here is your page: <html><body><h1>x</h1></body></html>",
        ]) {
            expect(heldToolsOff(text, NAMES), text).toMatchObject({ reason: "whole page" });
        }
        expect(heldToolsOff("<!DOCTYPE html><html>make_artifact", NAMES)?.tool).toBe("make_artifact");
    });

    it("lets a how-to that quotes a body or root tag line through", () => {
        for (const text of [
            'Add a class to the body tag:\n<body class="dark">\nThen style it in your CSS.',
            'Use this:\n\n```html\n<body class="dark">\n```\n\nand every <p> inherits it.',
            '<body class="dark">\nputs the class on the `<div>` around everything.',
            'In the template,\n\n```html\n<body class="dark">\n  <h1>Title</h1>\n</body>\n```\n\nthe class switches the colours.',
            'For Arabic, set the direction:\n<html lang="ar" dir="rtl">\nThe <body> inherits it.',
            "Every page begins with this line:\n<!DOCTYPE html>\nIt turns standards mode on.",
        ]) {
            expect(heldToolsOff(text, NAMES), text).toBeUndefined();
        }
    });

    it("still holds a body-only page, small after one line or long after any introduction", () => {
        for (const text of [
            "Here you go:\n<body>\n<h1>Care grid</h1>\n</body>",
            "```html\n<body>\n  <div>x</div>\n</body>\n```",
            `Some words first.\n\nMore words.\n<body>\n${"<p>vet, store, groomer</p>\n".repeat(20)}</body>\nDone.`,
        ]) {
            expect(heldToolsOff(text, NAMES), text).toMatchObject({ reason: "whole page" });
        }
    });

    it("lets a JSON example that names a tool through: a definition, or another App's tool with an explanation after it", () => {
        const names = [...NAMES, "search"];
        const why = "The name field picks the tool to run and the parameters object holds its inputs. ".repeat(3);
        for (const text of [
            `{"name": "search", "parameters": {"query": "cats"}}\n\n${why}`,
            `A call looks like this:\n\`\`\`json\n{"name": "search", "parameters": {"query": "{a}"}}\n\`\`\`\n${why}`,
            '{"name": "search", "description": "Finds pages", "parameters": {"type": "object", "properties": {"query": {"type": "string"}}}}\nThat defines it.',
        ]) {
            expect(heldToolsOff(text, names), text).toBeUndefined();
        }
        for (const text of [
            '{"name": "search", "parameters": {"query": "cats"}}\n\nSearching now.',
            `{"name": "make_artifact", "arguments": {"title": "x"}}\n\n${why}`,
            `{"name": "search", "arguments": {"query": "a"}}\n${why}\n{"name": "search", "arguments": {"query": "b"}}`,
            `{"name": "search", "arguments": {"query": "never closed"}\n${why}`,
        ]) {
            expect(heldToolsOff(text, names), text).toMatchObject({ reason: "written tool call" });
        }
    });

    it("holds another App's call followed by a long invented result, and lets an example shown as one through", () => {
        const names = [...NAMES, "search"];
        const result = "Your track is ready: a bright 8-bit funk tune with a walking bass line and a short drum fill at the end. ".repeat(3);
        const list = '{"tool_calls":[{"function":{"name":"generate_music","arguments":"{}"}}]}';
        const call = '{"name":"generate_music","arguments":{"prompt":"funk"}}';
        for (const text of [
            `${call}\n\n${result}`,
            `Here you go:\n${call}\n${result}`,
            `${list}\n\n${result}`,
            `${call}\n\n${result}\n\`\`\`\nnotes\n\`\`\``,
            `\`\`\`json\n${call}\n${result}`,
        ]) {
            expect(heldToolsOff(text, names), text).toMatchObject({ reason: "written tool call" });
        }
        for (const text of [
            `\`\`\`json\n${call}\n\`\`\`\n${result}`,
            `\`\`\`json\n// the request\n${call}\n\`\`\`\n${result}`,
            `A call looks like this:\n${list}\n\n${result}`,
            `For example:\n${call}\n\n${result}`,
            `${call}\n\nPut what you want made inside \`arguments\`. ${result}`,
        ]) {
            expect(heldToolsOff(text, names), text).toBeUndefined();
        }
    });

    it("holds what a continuation types or starts, and lets the rest of a page already under way through", () => {
        const page = "Here is your page:\n```html\n<!DOCTYPE html>\n<html>\n<head></head>\n";
        expect(heldContinuation(page, "<body>\n<h1>x</h1>\n</body>\n</html>\n```", NAMES)).toBeUndefined();
        expect(heldContinuation(page, '</html>\nmake_artifact: {"title":"x"}', NAMES)).toMatchObject({ reason: "written tool call" });
        expect(heldContinuation("The plan is simple.", "\n<!DOCTYPE html><html><body>x</body></html>", NAMES)).toMatchObject({ reason: "whole page" });
        expect(heldContinuation("Sure:\nmake_artifact", ': {"title":"x"}', NAMES)).toMatchObject({ reason: "written tool call" });
        expect(heldContinuation("The plan is", " to start small.", NAMES)).toBeUndefined();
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
            // Prose and code examples that only mention what a page or a call looks like
            "The <body> element holds the visible content.",
            "Wrap everything in <html> and you are set.",
            "Models sometimes emit <tool_call> tags.",
            "Use <invoke> in your XML config.",
            `A longer CSS example:\n\n<style>\n${"a { color: red; }\n".repeat(30)}</style>`,
            `A longer script example:\n\n<script>\n${"let a = 1;\n".repeat(40)}</script>`,
            "In JS you can write:\nfetch({ method: 'GET' })",
            "Steps:\n- search: {query} finds pages\n- list: [1, 2, 3]\nread: { size } too",
            '{"name":"Alice","args":{"a":1}}',
            // Prose about call tags, in a list or with both tags named, and another API's reply
            "- <tool_call> is the tag some models write",
            "Use <invoke>x</invoke> in your XML config, and <invoke> alone is not a call.",
            // JSON that has no arguments, or names a tool as plain data
            '{"input":[1,2]}',
            '{"name":"generate_music","genre":"funk"}',
            '{"tool":"make_file","note":"this is only data"}',
            "<tool_call> is what some models write at the start of a call",
            "- <invoke><parameter> are two tags that nest",
            "> <tool_call> appears in the log\n* <function_calls> too",
            "Wrap it in <tool_call> and close it with </tool_call>, that is all.",
            "Use <html> and then <head> for the top of a page.",
            '{"id":"chatcmpl-1","choices":[{"message":{"role":"assistant","tool_calls":[{"function":{"name":"get_weather","arguments":"{}"}}]}}]}',
            // A JSON example inside a longer answer is an answer
            `${"A long explanation of how this works. ".repeat(10)}\n{"tool_calls":[]}`,
            'First part.\n\nSecond part with an example:\n{"name":"make_artifact","arguments":{"a":1}}',
            '```json\n{"name":"Alice","input":"x","arguments":{"a":1}}\n```',
        ]) {
            expect(heldToolsOff(text, NAMES), text).toBeUndefined();
        }
    });
});

describe("heldToolsOff stays fast on a 1 MB answer", () => {
    // A tag opened and never closed made the page check take 42 s at 1 MB, on the one thread the whole bots server runs on
    const MB = 1024 * 1024;
    it.each([
        ["an opened script tag repeated", "<script ".repeat(MB / 8)],
        ["an opened script tag repeated after page markup", "<div>x</div>" + "<script ".repeat(MB / 8)],
        ["an opened style tag repeated", "<style x".repeat(MB / 8)],
        ["an opened style tag repeated after page markup", "<h1>x</h1>" + "<style x".repeat(MB / 8)],
        ["a style tag opened after markup", "<div><style ".repeat(MB / 12)],
        ["a tool name repeated at line starts", "make_artifact\n".repeat(MB / 14)],
        ["a JSON key repeated", '{"name": "'.repeat(MB / 10)],
        ["lines of spaces", ("   \n").repeat(MB / 4)],
        ["a call tag opened and never closed", "<tool_call ".repeat(MB / 11)],
        ["a call tag opened and never closed, with its brackets", "<tool_call>".repeat(MB / 11)],
        ["a closing slash repeated after a call tag", "<tool_call>" + "</ ".repeat(MB / 3)],
        ["a doctype opened and never closed", "<!doctype html ".repeat(MB / 15)],
        ["an html tag opened and never closed", "<html ".repeat(MB / 6)],
        ["a tool name quoted in a long call", '{"tool_calls":[' + '{"x":"y"},'.repeat(MB / 10)],
        ["words", "word ".repeat(MB / 5)],
    ])("%s", (_name, text) => {
        const started = performance.now();
        heldToolsOff(text, NAMES);
        expect(performance.now() - started).toBeLessThan(1500);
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
