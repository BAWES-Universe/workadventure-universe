import { describe, expect, it } from "@jest/globals";
import { serviceFileLimits, uploadLimits } from "../src/Service/ChatFileLimits";

const MB = 1024 * 1024;
describe("public chat limits", () => {
  it("keeps the media and grouped-send ceilings and rejects corrupt fields independently", () => {
    const limits = uploadLimits({ values: { personFileMb: 51, brickFileMb: 50, filesPerSend: 11 } });
    // A Brick cannot open more than 25 MB, so it is not sent more
    expect(limits).toEqual({ person: 20 * MB, brick: 25 * MB, files: 10, audio: 10 * MB });
  });
  it("does not widen a strict value when Orbit fails or supplies a malformed response", () => {
    const before = uploadLimits({ values: { personFileMb: 3, brickFileMb: 40, filesPerSend: 2 } });
    const fallback = { person: 3 * MB, brick: 10 * MB, files: 2, audio: 10 * MB };
    expect(uploadLimits(undefined, before)).toEqual(fallback);
    expect(uploadLimits({ values: { personFileMb: "unavailable", brickFileMb: 0, filesPerSend: 44 } }, before)).toEqual(fallback);
  });
  it("lets the bot server pass on a bigger attachment only when the owner raised the Brick's limit", () => {
    const deployed = serviceFileLimits(uploadLimits(undefined)).brick;
    expect(serviceFileLimits(uploadLimits({ values: { brickFileMb: 22 } })).brick).toBe(22 * MB);
    expect(serviceFileLimits(uploadLimits({ values: { brickFileMb: 5, personFileMb: 40 } })).brick).toBe(deployed);
  });
});
