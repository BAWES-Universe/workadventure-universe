/** Steering checks against a scripted model: no network, no key. Run: npx tsx fake-model.test.ts */
import assert from "node:assert";
import { createCipheriv, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Brick } from "./brick";
import { LocalComputer } from "./computer";
import { unsupported } from "./facts";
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

    // 8. After Stop the model is told whose choice it was, and the same command does not start again by itself
    t = make();
    const loop = "for i in 1 2 3 4 5 6 7 8 9; do echo x >> beats; sleep 0.2; done";
    script = [() => ({ calls: [["run", { command: loop, background: true }]] }), () => ({ content: "It is running." }), () => ({ calls: [["run", { command: loop }]] }), () => ({ content: "Left alone." })];
    t.brick.say("run the loop");
    await sleep(700);
    t.brick.stop();
    await t.brick.idle();
    const beats = readFileSync(join(t.home, "beats"), "utf8").length;
    t.brick.say("what is two and two?");
    await t.brick.idle();
    assert.match(JSON.stringify(seen.at(-1)), /The person pressed Stop at .*their choice.*This work is over: “run the loop”/);
    assert.match(results(seen.at(-1)!).at(-1)!, /exactly what the person stopped/);
    assert.equal(readFileSync(join(t.home, "beats"), "utf8").length, beats, "nothing ran after Stop");

    // 9. A message sent right after Stop is new work and is answered
    t = make();
    script = [() => ({ calls: [["run", { command: "sleep 20" }]] }), () => ({ content: "Lima." })];
    t.brick.say("wait");
    await sleep(500);
    t.brick.stop();
    await sleep(5);
    t.brick.say("capital of Peru?");
    await t.brick.idle();
    assert.deepEqual(t.brick.sent.map((s) => s.text), ["Stopped. What I was doing is not finished.", "Lima."]);

    // 10. After Hand back the model is told it has the computer again and what is unfinished
    t = make();
    script = [() => ({ calls: [["run", { command: "sleep 20" }]] }), () => ({ content: "Done." })];
    t.brick.say("open all the pages");
    await sleep(500);
    t.brick.stop("taken over");
    await sleep(300);
    const quiet = seen.length;
    await sleep(500);
    assert.equal(seen.length, quiet, "nothing is asked of the model while the person has the screen");
    t.brick.carryOn();
    await t.brick.idle();
    assert.match(results(seen.at(-1)!).at(-1)!, /^INTERRUPTED before it finished, because the person took over/);
    assert.match(JSON.stringify(seen.at(-1)!.at(-1)), /handed the computer back to you.*not finished yet: “open all the pages”/);

    // 11. Song facts: only what was measured goes out as fact, in words and in a page. A page is checked when made, repaired, then sent
    t = make();
    mkdirSync(join(t.home, ".trial"));
    const measured = { sha256: "x", seconds: 168, sections: [[0, 140, 96, true], [140, 168, 144, false]].map(([from, to, bpm, sure]) => ({ from, to, tempo: { bpm, sure, note: "could also be counted as 72" }, level_db: {}, hits: {} })), tempo_changes: [], key: { sure: false, note: "could be D minor or Bb major" } };
    writeFileSync(join(t.home, ".trial/measure-song.mjs"), `console.log(${JSON.stringify(JSON.stringify(measured))})`);
    // Stands in for the browser: a page with the word BROKEN in it has a fault
    writeFileSync(join(t.home, ".trial/open-page.mjs"), `import { readFileSync } from "node:fs"; const { page } = JSON.parse(Buffer.from(process.argv[2], "base64")); console.log(JSON.stringify({ problems: readFileSync(page, "utf8").includes("BROKEN") ? ["phone: nothing played"] : [], seen: {}, pictures: [] }))`);
    const page = join(t.home, "p.html");
    const songAt = (m: any[]) => /copied to your computer at (\S+\.mp3)/.exec(JSON.stringify(m))![1];
    script = [
        (m) => ({ calls: [["make_page", { path: page, content: "<audio src=song.mp3> BROKEN 96 BPM, then 72 BPM", files: [songAt(m)], song: songAt(m) }]] }),
        () => ({ calls: [["repair_page", { path: page, changes: [{ old: "BROKEN 96 BPM, then 72 BPM", new: "96 BPM" }] }]] }),
        () => ({ calls: [["run", { command: "touch polishing" }]] }),
        () => ({ calls: [["send", { text: "It drops to 72 BPM at the end.", files: [page], last: true }]] }),
        () => ({ content: "The key of D minor runs all through." }),
        () => ({ calls: [["send", { text: "It runs at 96 BPM and the beat changes at 2:20. I am not sure if the end is 144 or 72 BPM.", files: [page], last: true }]] }),
    ];
    t.brick.say("make a page", [{ name: "song.mp3", bytes: Buffer.from("song") }]);
    await t.brick.idle();
    const told = results(seen.at(-1)!);
    assert.match(told[0], /CHECK FOUND FAULTS:\n- phone: nothing played\n- It states 72 BPM as a fact/);
    assert.match(told[1], /CHECK PASSED/);
    assert.match(told[2], /passed its check and the person is waiting/);
    assert.match(told[3], /Not sent\. It states 72 BPM/);
    assert.match(JSON.stringify(seen.at(-1)), /Your words were not shown.*D minor/);
    assert.equal(t.brick.sent.length, 1);
    assert.deepEqual(t.brick.sent[0].files.map((f) => f.name), ["p.html", "song.mp3"], "the song goes with its page");

    // 12. A page changed behind the check is checked again before it goes out
    t = make();
    mkdirSync(join(t.home, ".trial"));
    writeFileSync(join(t.home, ".trial/open-page.mjs"), readFileSync(join(dirname(page), ".trial/open-page.mjs")));
    const other = join(t.home, "q.html");
    script = [
        () => ({ calls: [["make_page", { path: other, content: "fine" }]] }),
        () => ({ calls: [["send", { text: "Here.", files: [other] }]] }),
        () => ({ calls: [["run", { command: `echo BROKEN >> ${other}` }], ["send", { text: "Better.", files: [other], last: true }]] }),
        () => ({ content: "Left as it was." }),
    ];
    t.brick.say("a page");
    await t.brick.idle();
    assert.match(results(seen.at(-1)!).at(-1)!, /Not sent\. CHECK FOUND FAULTS/);

    // A page that works gets one more repair at most
    script = [
        () => ({ calls: [["make_page", { path: other, content: "fine" }]] }),
        () => ({ calls: [["repair_page", { path: other, changes: [{ old: "fine", new: "nicer" }] }]] }),
        () => ({ calls: [["repair_page", { path: other, changes: [{ old: "nicer", new: "nicest" }] }]] }),
        () => ({ calls: [["send", { text: "Here.", files: [other], last: true }]] }),
    ];
    t.brick.say("again");
    await t.brick.idle();
    assert.equal(t.brick.sent.at(-1)!.files[0].bytes.toString(), "nicer");

    // 13. What may be said about a song
    const song = [measured as any];
    for (const [text, fine] of [["It holds 96 BPM.", true], ["0:00-2:20 - 96 BPM", true], ["1:10 / 72 BPM", false], ["96–144 BPM", false], ["bpm: 96, x", true], ["bpm: 128", false], ["About 144 BPM, though it could also be 72 BPM.", true], ["The breakdown starts at 1:15.", false], ["The rhythm changes at 2:20.", true], ["It is 2:48 long.", true], ["We meet at 1:15.", true], ["in D minor", false], ["a minor fix in the code", true]] as [string, boolean][])
        assert.equal(unsupported(text, song).length === 0, fine, text);

    console.log("steering checks passed");
    server.close();
    process.exit(0);
}
void main().catch((e) => {
    console.error(e);
    process.exit(1);
});
