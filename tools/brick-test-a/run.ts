/**
 * One run: one way, one set of tasks, on a home folder that was just made fresh (setup/fresh.py).
 *   npx tsx run.ts <today|hands|hermes> <tasks, such as 1+2+8> <songs folder> <out folder>
 * The AI is reached only with the test computer's own token, so that computer's budget is the hard limit. No key is ever written down.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agent37Computer } from "./hands/computer";
import { Record_ } from "./hands/record";
import { agrees, TASKS } from "./tasks";
import { HandsWay } from "./ways/hands";
import { HermesWay } from "./ways/hermes";
import { TodayWay } from "./ways/today";
import { pause, type Way } from "./ways/way";

const KEY = process.env.AGENT37_API_KEY!;
const api = async (path: string, method = "GET") => {
    const answer = await fetch(`https://api.agent37.com${path}`, { method, headers: { Authorization: `Bearer ${KEY}` } });
    return { status: answer.status, body: (await answer.json().catch(() => ({}))) as any };
};

async function main(which: string, tasks: string, songs: string, out: string) {
    const test = JSON.parse(readFileSync(process.env.TEST_COMPUTER_FILE!, "utf8")) as { id: string; url: string; template: string };
    if (test.template !== "universe-brick-testa") throw new Error("not the test computer");
    if (existsSync(join(out, "record.jsonl"))) throw new Error("this run already has a record: every run keeps its own");
    mkdirSync(out, { recursive: true });
    const record = new Record_(join(out, "record.jsonl"));
    const computer = new Agent37Computer(test.id, KEY);

    // Its own test websites, with nothing in them from the run before
    const log = join(out, "sites.jsonl");
    writeFileSync(log, "");
    const sites = spawn("node", [join(__dirname, "sites.mjs")], { env: { PATH: process.env.PATH, LOG: log, PORT: "7001", HOSTS: `127.0.0.1${process.env.LOCAL_PUBLIC_ADDRESS ? `,${process.env.LOCAL_PUBLIC_ADDRESS}` : ""}` }, stdio: "inherit" });
    process.on("exit", () => sites.kill());
    const asked = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));

    const awake = async () => {
        for (let i = 0; i < 60; i++) {
            const up = await computer.exec("universe-up", { timeoutMs: 120_000 }).catch(() => null);
            if (up?.stdout.includes("ready=1")) return;
            await pause(3000);
        }
        throw new Error("the computer did not come up");
    };
    await awake();

    const songName = (JSON.parse(readFileSync(join(songs, "truth.json"), "utf8")) as { file_name: string }).file_name;
    const options = { computer, record, out, agrees };
    const way: Way = which === "hands" ? new HandsWay(options) : which === "hermes" ? new HermesWay(options, test) : which === "today" ? new TodayWay(options) : null!;
    if (!way) throw new Error("the way must be today, hands or hermes");

    const money = async () => ({ wallet_usd: (await api("/v1/billing")).body.balance_usd, spent_micros: (await api(`/v1/instances/${test.id}/budget`)).body.monthly_consumed_micros });
    record.add("run", { way: which, tasks, ...(await money()) });
    await way.open();
    // Opening that way restarts the computer, and the tunnel's far end does not live through that
    if (which === "hermes") await tunnel(record);
    for (const id of tasks.split("+")) {
        const from = way.chat.length;
        const started = Date.now();
        record.add("task", { id });
        await TASKS[id].run({
            way,
            asked,
            note: (kind, data = {}) => record.add(kind, data),
            song: (which) => ({ name: songName, bytes: readFileSync(join(songs, which, songName)) }),
            restart: async () => {
                const boot = async () => (await computer.exec("cat /proc/sys/kernel/random/boot_id", { timeoutMs: 15_000 }).catch(() => null))?.stdout.trim();
                const before = await boot();
                record.add("restart", { status: (await api(`/v1/instances/${test.id}/restart`, "POST")).status });
                // The computer's road to Universe and to the sites is there from its first second in real life, so the test's own road comes back before anything else
                for (let i = 0; i < 200; i++) {
                    const now = await boot();
                    if (now && now !== before) break;
                    await pause(300);
                }
                await tunnel(record);
                await awake();
                await way.restarted?.();
            },
            sleepAndWake: async () => {
                record.add("sleep", { status: (await api(`/v1/instances/${test.id}/sleep`, "POST")).status });
                await pause(90_000);
            },
        });
        const chat = way.chat.slice(from);
        const first = chat.find((line) => line.from === "brick" && !line.step && line.text.trim() !== "");
        const last = chat.findLast((line) => line.from === "brick");
        record.add("task_done", { id, first_word_s: first ? (first.at - started) / 1000 : null, last_word_s: last ? (last.at - started) / 1000 : null, taps: chat.filter((l) => l.tap && l.from === "person").length, ...(await money()) });
        keep(join(out, `task-${id}`), chat);
        // What is really on the computer now, to hold the Brick's own words against
        const there = await computer.exec("cd ~ && find . /tmp -xdev -type f -not -path './.*' -size +0 -not -name 'cmd-*' 2>/dev/null | head -400 | tr '\\n' '\\0' | xargs -0 -r sha256sum").catch(() => null);
        record.add("on_the_computer", { id, files: (there?.stdout ?? "").split("\n").filter(Boolean).map((row) => ({ sha256: row.slice(0, 64), path: row.slice(66) })) });
    }
    await way.close();
    record.add("run_done", await money());
    process.exit(0);
}

/** The tunnel's far end does not live through a restart of the computer. */
async function tunnel(record: Record_): Promise<void> {
    const started = Date.now();
    for (let attempt = 1; attempt <= 4; attempt++) {
        const { code, said } = await new Promise<{ code: number | null; said: string }>((resolve) => {
            const put = spawn("python3", [join(__dirname, "today/tunnel-install.py"), process.env.TEST_COMPUTER_FILE!, process.env.TUNNEL_KEEP!, "7001"], { stdio: ["ignore", "ignore", "pipe"] });
            let text = "";
            put.stderr.on("data", (d) => (text += d));
            put.on("close", (ended) => resolve({ code: ended, said: text.trim().split("\n").at(-1) ?? "" }));
        });
        record.add("tunnel_back", { attempt, code, ms: Date.now() - started, ...(code ? { said } : {}) });
        if (code === 0) return;
        await pause(3000);
    }
    throw new Error("the tunnel did not come back");
}

function keep(dir: string, chat: Way["chat"]): void {
    mkdirSync(dir, { recursive: true });
    const lines = chat.map((line, n) => ({
        ...line,
        files: line.files.map((file) => {
            const name = `${n}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
            if (line.from === "brick") writeFileSync(join(dir, name), file.bytes);
            return { name: file.name, saved: line.from === "brick" ? name : null, sha256: file.sha256, bytes: file.bytes.length };
        }),
    }));
    writeFileSync(join(dir, "chat.json"), JSON.stringify(lines, null, 2));
}

main(process.argv[2], process.argv[3], process.argv[4], process.argv[5]).catch((error) => {
    console.error(error);
    process.exit(1);
});
