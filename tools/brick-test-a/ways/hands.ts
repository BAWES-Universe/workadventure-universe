/** The Brick with hands: the trial loop in ../hands/brick.ts. */
import { createCipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Brick } from "../hands/brick";
import { putFile } from "../hands/computer";
import { MODEL } from "../model";
import { type ChatLine, digest, type Trouble, type Way, type WayOptions } from "./way";

export class HandsWay implements Way {
    readonly chat: ChatLine[] = [];
    private brick!: Brick;
    private failCopy = false;

    constructor(private readonly options: WayOptions) {}

    private async make(record: WayOptions["record"], remembers: boolean): Promise<void> {
        const { computer } = this.options;
        // The AI is reached through the same relay as today's way (today/local-services.mjs), which holds the test computer's own key.
        // The provider reads an encrypted key, as in the bot server
        process.env.ENCRYPTION_KEY = randomBytes(32).toString("hex");
        const iv = randomBytes(16);
        const cipher = createCipheriv("aes-256-gcm", Buffer.from(process.env.ENCRYPTION_KEY, "hex"), iv);
        const data = Buffer.concat([cipher.update("set by the relay"), cipher.final()]).toString("hex");
        this.brick = new Brick({
            computer,
            record,
            remembers,
            failNextCopy: () => {
                const fails = this.failCopy;
                this.failCopy = false;
                return fails;
            },
            onSent: (sent) => this.chat.push({ at: sent.at, from: "brick", text: sent.text, files: sent.files }),
            config: { providerId: "test", name: "test", type: "openai", enabled: true, endpoint: "http://127.0.0.1:4200/v1", apiKeyEncrypted: `${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${data}`, model: MODEL, temperature: 0.3, maxTokens: 32000, supportsStreaming: true, supportsVision: true, settings: { timeout: 600_000 } },
        });
    }

    async open(): Promise<void> {
        const { computer, record } = this.options;
        // The scripts behind its tools; the product would have them in the computer's image
        for (const name of ["browser.mjs", "open-page.mjs", "measure-song.mjs"]) await putFile(computer, `${computer.home}/.trial/${name}`, readFileSync(join(__dirname, `../hands/${name}`)));
        await this.make(record, false);
    }

    async say(text: string, files: { name: string; bytes: Buffer }[] = []): Promise<void> {
        this.chat.push({ at: Date.now(), from: "person", text, files: files.map((f) => ({ ...f, sha256: digest(f.bytes) })) });
        this.brick.say(text, files);
    }

    async stop(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Stop" });
        this.brick.stop();
        return "stopped";
    }

    async takeOver(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Take over" });
        this.brick.stop("taken over");
        return "taken over";
    }

    async handBack(): Promise<string> {
        this.chat.push({ at: Date.now(), from: "person", text: "", files: [], tap: "Hand back" });
        this.brick.carryOn();
        return "handed back";
    }

    async busy(): Promise<boolean> {
        return this.brick.working;
    }

    async workStarted(since: number): Promise<number | null> {
        const step = this.options.record.entries.find((e) => e.kind === "step_started" && !["send", "mark_message"].includes(String(e.tool)) && Date.parse(String(e.at)) >= since);
        return step ? Date.parse(String(step.at)) : null;
    }

    trouble(what: Trouble): void {
        if (what.wakeMs) this.options.computer.silentUntil = Date.now() + what.wakeMs;
        this.failCopy = what.failCopy === true;
    }

    async later(): Promise<void> {
        await this.make(this.options.record, true);
    }

    async close(): Promise<void> {
        if (this.brick.working) this.brick.stop();
    }
}
