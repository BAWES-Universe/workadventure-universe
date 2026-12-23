/** Steering checks against a scripted model: no network, no key. Run: npx tsx fake-model.test.ts */
import assert from "node:assert";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Brick } from "./brick";
import { LocalComputer } from "./computer";
import { Record_ } from "./record";

type Reply = { content?: string; calls?: [string, Record<string, unknown>][]; delayMs?: number; tooLong?: boolean };
let script: ((messages: any[]) => Reply)[] = [];
const seen: any[][] = [];

const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
        const { messages } = JSON.parse(body);
        seen.push(messages);
        const reply = (script.shift() ?? (() => ({ content: "done" })))(messages);
        setTimeout(() => {
            if (res.destroyed) return;
            res.writeHead(200, { "content-type": "text/event-stream" });
            const delta: any = {};
            if (reply.content) delta.content = reply.content;
            if (reply.calls) delta.tool_calls = reply.calls.map(([name, args], i) => ({ index: i, id: `c${seen.length}_${i}`, function: { name, arguments: JSON.stringify(args) } }));
            res.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reply.tooLong ? "length" : reply.calls ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`);
        }, reply.delayMs ?? 0);
    });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
    const iv = randomBytes(16);
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.ENCRYPTION_KEY, "hex"), iv);
    const data = Buffer.concat([cipher.update("fake"), cipher.final()]).toString("hex");
    const apiKeyEncrypted = `${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${data}`;
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const config = { providerId: "t", name: "t", type: "openai" as const, enabled: true, endpoint: `http://127.0.0.1:${port}/v1`, apiKeyEncrypted, model: "fake", temperature: 0.3, maxTokens: 1000, supportsStreaming: true, supportsVision: true };
    const make = () => {
        const home = mkdtempSync(join(tmpdir(), "brick-"));
        const record = new Record_(join(home, "record.jsonl"));
        return { home, record, brick: new Brick({ computer: new LocalComputer(home), config, record }) };
    };
    const results = (m: any[]) => m.filter((x) => x.role === "tool").map((x) => x.content as string);

    // 1. A file is checked before the Brick is told it has it, and a message that arrives mid-command stops the next call
    let t = make();
    script = [
        () => ({ calls: [["run", { command: "sleep 1" }], ["run", { command: "touch too-late" }]] }),
        (m) => ({ calls: [["mark_message", { id: /\[message (m\w+)\] blue/.exec(JSON.stringify(m.at(-1)))![1], mark: "changed course" }]] }),
    ];
    t.brick.say("make a page", [{ name: "a.bin", bytes: Buffer.from("hello") }]);
    await sleep(500);
    t.brick.say("blue");
    await t.brick.idle();
    assert.ok(!existsSync(join(t.home, "too-late")), "the call after the new message must not run");
    assert.match(results(seen.at(-1)!).join("\n"), /a new message arrived first/);
    assert.match(JSON.stringify(seen[0]), /copied to your computer at .* and checked/);

    // 2. Stop ends a running command and everything it started
    t = make();
    script = [() => ({ calls: [["run", { command: "(sleep 3; touch survived) & sleep 30" }]] })];
    t.brick.say("wait");
    await sleep(700);
    const before = Date.now();
    t.brick.stop();
    await t.brick.idle();
    assert.ok(Date.now() - before < 2000, "stop is quick");
    await sleep(3000);
    assert.ok(!existsSync(join(t.home, "survived")), "nothing lives on after Stop");

    // 3. A long answer is cut for a new message, and an unmarked message is put to the model again
    t = make();
    script = [() => ({ content: "long", delayMs: 3000 }), () => ({ content: "noted" }), () => ({ content: "again" })];
    t.brick.say("tell me a story");
    await sleep(300);
    t.brick.say("shorter please");
    await t.brick.idle();
    assert.ok(!t.brick.sent.some((s) => s.text === "long"));
    assert.match(JSON.stringify(seen.at(-1)), /Mark these messages before you finish/);

    // 4. A computer that is slow to answer does not hold up the first word, and the Brick is told when the file really is there
    const home = mkdtempSync(join(tmpdir(), "brick-"));
    const slow = new LocalComputer(home);
    const awakeAt = Date.now() + 8000;
    const exec = slow.exec.bind(slow);
    slow.exec = async (command, options) => {
        while (Date.now() < awakeAt) await sleep(100);
        return exec(command, options);
    };
    let fails = true;
    const brick = new Brick({ computer: slow, config, record: new Record_(join(home, "record.jsonl")), failNextCopy: () => fails && !(fails = false) });
    script = [() => ({ content: "Starting now." }), () => ({ content: "Got it." })];
    const from = seen.length;
    brick.say("analyse this", [{ name: "a.bin", bytes: Buffer.from("hello") }]);
    await brick.idle();
    assert.ok(brick.sent[0].at < awakeAt, "the first word comes before the computer is up");
    assert.match(JSON.stringify(seen[from]), /NOT on your computer yet/);
    assert.match(JSON.stringify(seen[from + 1].at(-1)), /and checked/);
    assert.equal(seen.length, from + 2, "no model call is spent on waiting");

    // 5. A later session knows what was said and where files came from
    const again = new Brick({ computer: new LocalComputer(home), config, record: (brick as unknown as { options: { record: Record_ } }).options.record, remembers: true });
    again.say("what is there?");
    await again.idle();
    assert.match(JSON.stringify(seen.at(-1)), /the person: analyse this.*a\.bin.*from message m/);

    // 6. Thinking that hits the length limit does not end the work
    t = make();
    script = [() => ({ tooLong: true }), () => ({ content: "Here it is." })];
    t.brick.say("make it");
    await t.brick.idle();
    assert.equal(t.brick.sent.at(-1)!.text, "Here it is.");
    assert.match(JSON.stringify(seen.at(-1)), /too long and was cut off/);

    // 7. Two pictures stay in sight together, and taking the very same look over and over is stopped
    t = make();
    writeFileSync(join(t.home, "a.png"), "a");
    writeFileSync(join(t.home, "b.png"), "b");
    const look = (name: string) => () => ({ calls: [["read_file", { path: join(t.home, name) }]] as [string, Record<string, unknown>][] });
    script = [look("a.png"), look("b.png"), look("a.png"), look("a.png"), look("a.png"), () => ({ content: "Both are fine." })];
    const first = seen.length;
    t.brick.say("compare them");
    await t.brick.idle();
    const pictures = (m: any[]) => m.filter((x) => Array.isArray(x.content)).length;
    assert.equal(pictures(seen[first + 2]), 2, "both pictures are in sight");
    assert.equal(pictures(seen.at(-1)!), 4, "only the last few are kept");
    assert.match(results(seen.at(-1)!).at(-1)!, /exactly this three times/);

    console.log("steering checks passed");
    server.close();
    process.exit(0);
}
void main().catch((e) => {
    console.error(e);
    process.exit(1);
});
