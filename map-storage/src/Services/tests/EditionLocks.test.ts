import { afterEach, describe, expect, it, vi } from "vitest";
import { holdEditionLocks } from "../EditionLocks";
import { LockByKey } from "../LockByKey";

describe("locks held until released", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("fails, instead of waiting for ever, when a lock cannot be taken", async () => {
        vi.spyOn(LockByKey.prototype, "waitForLock").mockRejectedValue(new Error("no lock"));

        await expect(holdEditionLocks(["rooms/a/map.wam"])).rejects.toThrow("no lock");
    });
});
