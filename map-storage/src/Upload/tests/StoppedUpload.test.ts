import { describe, expect, it } from "vitest";
import { stoppedUploadMessage } from "../StoppedUpload";

const download = (folder: string) => `http://maps.test/download?directory=${folder}`;
const numbered = (count: number) => Array.from({ length: count }, (_, index) => `tile${1000 + index}.png`);

describe("the answer for a ZIP upload that stopped part way", () => {
    it("names every room, and only the first 20 other files", () => {
        const lines = stoppedUploadMessage(
            {
                rooms: [],
                changed: new Set([...numbered(200), "z/new.wam"]),
                removed: new Set([...numbered(20), "z/gone.wam"]),
                unsure: false,
            },
            download
        ).split("\n");

        const changed = lines.slice(lines.indexOf("Files changed:") + 1, lines.indexOf("Files removed:") - 1);
        expect(changed).toEqual(["- z/new.wam", ...numbered(20).map((name) => `- ${name}`), "and 180 more"]);
        // Twenty fit, so nothing is left to count.
        const removed = lines.slice(lines.indexOf("Files removed:") + 1);
        expect(removed).toEqual(["- z/gone.wam", ...numbered(20).map((name) => `- ${name}`)]);
    });

    it("names every replaced room with its backup, and says so when more is not known", () => {
        const rooms = Array.from({ length: 30 }, (_, index) => ({
            name: `a/room${index}.wam`,
            copy: `rooms/a/room${index}.wam.replaced-abc.bak`,
        }));

        const answer = stoppedUploadMessage(
            { failed: "a\nb.png", rooms, changed: new Set(), removed: new Set(), unsure: true },
            download
        );

        expect(answer).toContain("We couldn't save a?b.png. We already replaced a/room0.wam, ");
        expect(answer).toContain("to get their backups (.bak).");
        expect(answer).toContain("\nWe couldn't confirm which files changed. Check the map before retrying.\n");
        expect(answer).toContain(
            "Backup of a/room29.wam: room29.wam.replaced-abc.bak, in http://maps.test/download?directory=a"
        );
        expect(answer.split("\n").filter((line) => line.startsWith("Backup of "))).toHaveLength(30);
    });
});
