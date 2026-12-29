import { describe, expect, it } from "vitest";
import { parseUsage } from "../Usage";

const usage = {
    chat: { left: 1, words: "plenty" },
    storage: { bytes: 110 },
    computerStorage: [
        { id: "a", name: "Test", bytes: 110, payer: "universe", machineBytes: 100, copyBytes: 10, state: "resting" },
    ],
    fileInventory: [{ id: "a", name: "Test", bytes: 32, chatBytes: 10, resultBytes: 2, pageBytes: 20, unknown: true }],
};

describe("Usage storage", () => {
    it("keeps the inventory separate and takes the exact computer total shown by Usage", () => {
        expect(parseUsage(usage)).toMatchObject({
            storageBytes: 110,
            computerStorage: usage.computerStorage,
            fileInventory: usage.fileInventory,
        });
    });
    it("never shows a breakdown which disagrees with Usage, or guesses a payer", () => {
        expect(parseUsage({ ...usage, storage: { bytes: 111 } })).toMatchObject({
            storageBytes: 111,
            computerStorage: null,
            fileInventory: usage.fileInventory,
        });
        expect(
            parseUsage({ ...usage, computerStorage: [{ ...usage.computerStorage[0], payer: "test", copyBytes: 5 }] })
        ).toMatchObject({ computerStorage: [{ bytes: 110, payer: "unknown", machineBytes: null, copyBytes: null }] });
    });
    it("rejects invalid inventory independently and supports files with no computer", () => {
        expect(parseUsage({ ...usage, fileInventory: [{ ...usage.fileInventory[0], resultBytes: -1 }] })).toMatchObject(
            { fileInventory: null, computerStorage: usage.computerStorage }
        );
        expect(parseUsage({ chat: usage.chat, fileInventory: usage.fileInventory })).toMatchObject({
            storageBytes: null,
            fileInventory: usage.fileInventory,
        });
    });
});
