import { describe, expect, it } from "vitest";
import { forgetLaterAddress, laterAddress, resolveFileAddress } from "../../../src/front/FileViewer/laterFiles";

describe("a chat file that is not downloaded yet", () => {
    it("is let go with its message, but not when a newer message took its place", async () => {
        const older = () => Promise.resolve("older");
        const newer = () => Promise.resolve("newer");
        laterAddress("$one", older);
        const address = laterAddress("$one", newer);

        forgetLaterAddress("$one", older);
        await expect(resolveFileAddress(address)).resolves.toBe("newer");

        forgetLaterAddress("$one", newer);
        await expect(resolveFileAddress(address)).rejects.toThrow("could not be fetched");
    });
});
