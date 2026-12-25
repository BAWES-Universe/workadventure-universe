import { afterEach, describe, expect, it, vi } from "vitest";
import { fileLimits, freshenFileLimits, parseFileLimits, refreshFileLimits, sendLimit, MB } from "../FileLimits";
import { decodeText, parseCsv } from "../textFiles";

afterEach(async () => {
    vi.unstubAllGlobals();
    await refreshFileLimits("");
});

describe("Orbit file settings", () => {
    it.each([19.9, 20, 20.1])("keeps %s MB independent of a Brick", (mb) => {
        const bytes = Math.round(mb * MB);
        expect(bytes <= sendLimit(false).bytes).toBe(mb <= 20);
        expect(bytes <= sendLimit(true).bytes).toBe(false);
    });
    it("keeps a lower audio limit independent from the waveform and person limits", () => {
        expect(parseFileLimits({ values: { broadcastAudioMb: 1 } })).toMatchObject({
            broadcastAudioMb: 1,
            personFileMb: 20,
            waveformMb: 10,
        });
        expect(parseFileLimits({ values: { broadcastAudioMb: 11 } }).broadcastAudioMb).toBe(10);
    });
    it("enforces transport and decoding ceilings, without silently replacing ordinary changes", () => {
        const selected = parseFileLimits({
            values: {
                personFileMb: 1000,
                brickFileMb: 11,
                waveformMb: 200,
                filesPerSend: 100,
                codeLines: 2,
                tableRows: -1,
                cellChars: "2",
                wordMb: 60,
            },
        });
        expect(selected).toMatchObject({
            personFileMb: 20,
            brickFileMb: 11,
            waveformMb: 10,
            filesPerSend: 10,
            codeLines: 2,
            tableRows: 1000,
            cellChars: 1024,
            wordMb: 60,
        });
        expect(parseFileLimits({ values: { forwardChats: 1, forwardNoteChars: 5, forwardFiles: 3 } })).toMatchObject({
            forwardChats: 1,
            forwardNoteChars: 5,
            forwardFiles: 3,
        });
        expect(sendLimit(false, 2 * MB)).toEqual({ bytes: 2 * MB, count: 10 });
        // A Brick cannot open more than it reads, whatever is set.
        expect(parseFileLimits({ values: { brickFileMb: 40 } }).brickFileMb).toBe(25);
    });
    it("reads changes before the next use and keeps text previews on their own setting", async () => {
        const read = vi
            .fn()
            .mockResolvedValueOnce(
                Response.json({
                    values: {
                        personFileMb: 23,
                        brickFileMb: 4,
                        tableRows: 1,
                        tableColumns: 1,
                        textPreviewMb: 2,
                    },
                })
            )
            .mockResolvedValueOnce(Response.json({ values: { personFileMb: 23, brickFileMb: 9, filesPerSend: 4 } }));
        vi.stubGlobal("fetch", read);
        await refreshFileLimits("https://example.test");
        expect(sendLimit(false).bytes).toBe(23 * MB);
        expect(sendLimit(true).bytes).toBe(4 * MB);
        expect(decodeText(new Uint8Array(MB + 1)).truncated).toBe(false);
        expect(parseCsv("a,b\nc,d", true).rows).toEqual([["a"]]);
        await refreshFileLimits("https://example.test");
        expect(sendLimit(true)).toEqual({ bytes: 9 * MB, count: 4 });
        expect(sendLimit(false).bytes).toBe(23 * MB);
        expect(decodeText(new Uint8Array(MB + 1)).truncated).toBe(true);
        expect(read).toHaveBeenCalledWith(
            "https://example.test/api/file-limits",
            expect.objectContaining({ credentials: "omit", cache: "no-store" })
        );
    });
    it("uses the agreed fallback on outage and retries on the next action without logging the cause", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        try {
            vi.stubGlobal(
                "fetch",
                vi
                    .fn()
                    .mockRejectedValueOnce(new Error("private"))
                    .mockResolvedValueOnce(Response.json({ values: { personFileMb: 8 } }))
            );
            await refreshFileLimits("https://example.test");
            expect(sendLimit(false).bytes).toBe(20 * MB);
            expect(warn).toHaveBeenCalledWith("CHAT_FILE_LIMITS_UNAVAILABLE");
            await refreshFileLimits("https://example.test");
            expect(sendLimit(false).bytes).toBe(8 * MB);
            await refreshFileLimits("https://example.test");
            expect(sendLimit(false).bytes).toBe(8 * MB);
            expect(parseFileLimits({ values: { personFileMb: "bad" } }, fileLimits).personFileMb).toBe(8);
        } finally {
            warn.mockRestore();
        }
    });
    it("never makes a send wait on Orbit, and asks once however many sends there are", () => {
        vi.useFakeTimers({ now: Date.now() + 60_000 });
        const read = vi.fn(() => new Promise<Response>(() => {}));
        vi.stubGlobal("fetch", read);
        vi.stubGlobal("window", Object.assign(window, { env: { ADMIN_URL: "https://example.test" } }));
        try {
            freshenFileLimits();
            freshenFileLimits();
            expect(read).toHaveBeenCalledTimes(1);
            expect(sendLimit(false).bytes).toBeGreaterThan(0);
        } finally {
            vi.clearAllTimers();
            vi.useRealTimers();
        }
    });
});
