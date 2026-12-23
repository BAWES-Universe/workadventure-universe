/**
 * Today's way: a made-up person at the chat of a local copy of Universe (game bot server, Orbit, chat server), nothing in it changed.
 * The person taps what a real one would to get what they asked for, and every tap is written down.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { type ChatFile, type ChatLine, digest, pause, type Trouble, type Way, type WayOptions } from "./way";

const ORBIT = "http://127.0.0.1:3333";
const sql = <T>(query: string): T[] => JSON.parse(execFileSync("psql", [process.env.DATABASE_URL!, "-At", "-c", `select coalesce(json_agg(t), '[]') from (${query}) t`]).toString()) as T[];

export class TodayWay implements Way {
    readonly chat: ChatLine[] = [];
    private person: any;
    private readonly brick = readFileSync(process.env.TEST_BRICK_FILE!, "utf8").trim();
    private readonly tapped = new Set<string>();
    private saidAt = 0;

    constructor(private readonly options: WayOptions) {}

    async open(): Promise<void> {
        const { Person } = (await import("../today/person.mjs" as string)) as { Person: new (name: string, dir: string) => any };
        this.person = new Person(process.env.TEST_PERSON!, this.options.out);
        await this.person.signIn();
        await this.person.openChat(this.brick);
        this.person.on((event: any) => void this.heard(event).catch((error: Error) => this.options.record.add("person_broke", { error: error.message })));
    }

    private async heard(event: any): Promise<void> {
        if (event.from !== "brick") return;
        const { record, agrees } = this.options;
        const content = event.content["m.new_content"] ?? event.content;
        const id = event.content["m.relates_to"]?.rel_type === "m.replace" ? event.content["m.relates_to"].event_id : event.id;
        const parts = Object.fromEntries(Object.entries(content).filter(([key]) => key.startsWith("universe.")));
        record.add("heard", { id, type: event.type, msgtype: content.msgtype, body: content.body, parts });
        const line: ChatLine = { at: Date.now(), from: "brick", text: String(content.body ?? ""), files: [], id, ...(content.msgtype === "m.notice" ? { step: true } : {}) };
        if (event.type === "m.room.message") this.chat.push(line);
        if (content.url) {
            const bytes: Buffer = await this.person.download(content.url);
            line.files.push({ name: String(content.filename ?? content.body).replace(/[^\w.\- ]+/g, "_"), bytes, sha256: digest(bytes) } satisfies ChatFile);
        }
        const page = content["universe.artifact"];
        if (page?.id && !this.once(`${page.id}:${page.version}`)) await this.openPage(page, line);
        const ask = content["universe.ask"];
        const offer = content["universe.computer_new_job_offer"];
        if (ask && !ask.answer && !this.once(`${ask.id}:${ask.revision}`)) {
            const title = [ask.title, ask.body, ask.question?.title].filter(Boolean).join(" ");
            await pause(3000); // a quick person
            if (ask.question) {
                await this.person.choose(ask, [ask.question.choices[0].id]);
                this.tap(title, ask.question.choices[0].label);
            } else {
                const yes = agrees(title);
                const option = ask.options?.find((one: any) => (yes ? one.id === "approve" : one.id !== "approve"));
                await this.person.tap(ask, option?.id ?? (yes ? "approve" : "deny"));
                this.tap(title, option?.label ?? (yes ? "approve" : "deny"));
            }
        } else if (offer?.title && !this.once(event.id)) {
            await pause(3000);
            await this.person.newJob(offer.ask ? "Start it" : "Start a new job", offer.title);
            this.tap(offer.title, "Start a new job");
        }
    }

    /** A page made in the chat: what the game gets when the person opens its card, with the songs and pictures beside it. */
    private async openPage(card: { id: string; version: number; title: string }, line: ChatLine): Promise<void> {
        const answer = await fetch(`${ORBIT}/api/artifacts/${card.id}/open`, {
            method: "POST",
            headers: { authorization: `Bearer ${process.env.ADMIN_API_TOKEN}`, "content-type": "application/json" },
            body: JSON.stringify({ viewer: { person: { signedIn: true, identifier: process.env.TEST_PERSON }, inChat: true, chat: { kind: "dm", ref: this.person.room } }, version: card.version }),
        });
        const opened = (await answer.json().catch(() => null)) as any;
        this.options.record.add("page_opened", { card, status: answer.status, version: opened?.version ?? opened });
        const url: string | undefined = opened?.version?.url;
        if (!url) return;
        const html = Buffer.from(await (await fetch(url)).arrayBuffer());
        const folder = `${card.title.replace(/[^\w\-]+/g, "-").slice(0, 40) || "page"}-v${card.version}`;
        const add = (name: string, bytes: Buffer) => line.files.push({ name: `${folder}/${name}`, bytes, sha256: digest(bytes) });
        add("index.html", html);
        for (const name of new Set([...html.toString("utf8").matchAll(/["'(]((?!https?:|data:|blob:|\/\/|#)[\w\-./%]+\.(?:mp3|wav|ogg|m4a|mp4|png|jpe?g|webp|gif|svg))["')?]/gi)].map((m) => m[1]))) {
            const file = await fetch(new URL(name, url)).catch(() => null);
            if (file?.ok) add(name.replace(/^\.?\//, ""), Buffer.from(await file.arrayBuffer()));
        }
    }

    private once(key: string): boolean {
        if (this.tapped.has(key)) return true;
        this.tapped.add(key);
        return false;
    }

    private tap(title: string, choice: string): void {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: `${title}: ${choice}` });
        this.options.record.add("tap", { title, choice });
    }

    async say(text: string, files: { name: string; bytes: Buffer }[] = []): Promise<void> {
        this.saidAt = Date.now();
        this.chat.push({ at: this.saidAt, from: "person", text, files: files.map((f) => ({ ...f, sha256: digest(f.bytes) })) });
        await this.person.say(text, files.map((f) => ({ ...f, type: "audio/mpeg" })));
    }

    private jobs(): { id: string; title: string; status: string; waiting_for: string | null; control: string }[] {
        return sql(`select id, title, status, queued_for, waiting_for, step_label, control from computer_jobs where bot_id = '${this.brick}' and status in ('queued','running','waiting') order by created_at`);
    }

    /** The buttons on the computer's panel, as the game presses them. */
    private async press(what: "stop" | "take-over" | "hand-back", body?: unknown): Promise<string> {
        const answer = await fetch(`${ORBIT}/api/bricks/${this.brick}/computer/${what}`, {
            method: "POST",
            headers: { authorization: `Bearer ${readFileSync(process.env.TEST_SESSION_FILE!, "utf8").trim()}`, "content-type": "application/json", "x-computer-command": randomUUID() },
            body: JSON.stringify(body ?? {}),
        });
        const text = (await answer.text()).slice(0, 300);
        this.options.record.add("press", { what, status: answer.status, answer: text });
        return `${answer.status} ${text}`;
    }

    stop(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Stop" });
        const jobs = this.jobs();
        return jobs.length > 0 ? this.press("stop", { confirmedJobIds: jobs.map((job) => job.id) }) : Promise.resolve("no job to stop");
    }

    takeOver(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Take over" });
        return this.press("take-over");
    }

    handBack(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Hand back" });
        return this.press("hand-back");
    }

    async busy(): Promise<boolean> {
        const jobs = this.jobs();
        const now = JSON.stringify(jobs);
        if (now !== this.seen) this.options.record.add("jobs", { jobs });
        this.seen = now;
        // A job that only waits for its person is not work going on
        if (jobs.some((job) => job.status !== "waiting") || this.person.typing) return true;
        // A job that has ended is over for the person only once they are told, which can take a minute
        const untold = sql<{ id: string }>(`select id from computer_jobs where bot_id = '${this.brick}' and ended_at is not null and ended_told_at is null and ended_by is distinct from 'person' and ended_at > (now() at time zone 'utc') - interval '5 minutes'`);
        if (untold.length > 0) return true;
        const spoke = (this.chat.findLast((line) => line.from === "brick")?.at ?? 0) >= this.saidAt;
        return !spoke && Date.now() - this.saidAt < 5 * 60_000;
    }
    private seen = "";

    async workStarted(since: number): Promise<number | null> {
        const rows = sql<{ at: string }>(`select to_char(s.at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at from computer_job_steps s join computer_jobs j on j.id = s.job_id where j.bot_id = '${this.brick}' order by s.at`);
        const step = rows.find((row) => Date.parse(row.at) >= since);
        return step ? Date.parse(step.at) : null;
    }

    trouble(what: Trouble): void {
        writeFileSync(process.env.TEST_SILENT_FILE!, what.wakeMs ? String(Date.now() + what.wakeMs) : "0");
        if (what.failCopy) writeFileSync(process.env.TEST_CUT_FILE!, "1");
        else rmSync(process.env.TEST_CUT_FILE!, { force: true });
    }

    async later(): Promise<void> {
        // The chat and the bot server stay up between sessions, as they do for a real person
    }

    async close(): Promise<void> {
        const jobs = this.jobs();
        if (jobs.length > 0) await this.press("stop", { confirmedJobIds: jobs.map((job) => job.id) });
        this.options.record.add("jobs_at_end", {
            jobs: sql(`select id, title, status, ended_by, seconds_run, created_at, started_at, ended_at from computer_jobs where bot_id = '${this.brick}' order by created_at`),
            steps: sql(`select j.title, s.seq, s.label, s.at from computer_job_steps s join computer_jobs j on j.id = s.job_id where j.bot_id = '${this.brick}' order by s.at`),
        });
        this.person.stop();
    }
}
