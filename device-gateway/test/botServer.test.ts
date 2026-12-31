// What the gateway takes from the bot server: never more than the turn said, also when the other side goes on sending.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BotServer, MAX_SOUND_BYTES } from "../src/botServer.ts";

let server: http.Server;
let bot: BotServer;
/** How many bytes the last answers were allowed to send before the gateway hung up. */
let sent = 0;
let body: (path: string) => { bytes: number; type: string };
const CHUNK = 64 * 1024;
const TOTAL = 64 * 1024 * 1024;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const answer = body(req.url ?? "");
        res.writeHead(200, { "Content-Type": answer.type });
        let left = answer.bytes;
        const more = () => {
            while (left > 0 && !res.destroyed) {
                const chunk = Buffer.alloc(Math.min(CHUNK, left), 0x20);
                left -= chunk.byteLength;
                sent += chunk.byteLength;
                if (!res.write(chunk)) return void res.once("drain", more);
            }
            if (left === 0) res.end();
        };
        more();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    bot = new BotServer(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 10_000);
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
});

describe("the bot server's answers", () => {
    it("takes the sound of exactly the length named", async () => {
        sent = 0;
        body = () => ({ bytes: 5000, type: "audio/mpeg" });
        expect((await bot.sound("ticket", 5000))?.byteLength).toBe(5000);
    });

    it("stops reading an oversized sound, and asks for none of an impossible length", async () => {
        sent = 0;
        body = () => ({ bytes: TOTAL, type: "audio/mpeg" });
        expect(await bot.sound("ticket", 5000)).toBeNull();
        expect(sent).toBeLessThan(TOTAL / 2);
        sent = 0;
        for (const bytes of [0, -1, 1.5, MAX_SOUND_BYTES + 1]) expect(await bot.sound("ticket", bytes)).toBeNull();
        expect(sent).toBe(0);
    });

    it("stops reading an oversized state", async () => {
        sent = 0;
        body = () => ({ bytes: TOTAL, type: "application/json" });
        expect(await bot.look("ticket", 0)).toEqual({ kind: "down" });
        expect(sent).toBeLessThan(TOTAL / 2);
    });
});
