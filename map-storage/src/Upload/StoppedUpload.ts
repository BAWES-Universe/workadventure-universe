import path from "node:path";

/** What a ZIP upload that stopped part way really did, as paths inside the folder it was uploaded to. */
export interface StoppedUpload {
    /** The entry that could not be saved, where one file failed. */
    failed?: string;
    /** Rooms replaced and not put back, each with the copy kept beside it. */
    rooms: { name: string; copy: string }[];
    changed: Set<string>;
    removed: Set<string>;
    /** Some write or removal has an outcome that is not known. */
    unsure: boolean;
}

const FILES_LISTED = 20;

/** The plain-text answer to the person uploading. `downloadOf` gives the address that downloads a folder. */
export function stoppedUploadMessage(upload: StoppedUpload, downloadOf: (folder: string) => string): string {
    // The names come from a ZIP or the store: none of them can start a line of its own.
    const clean = (name: string) => name.replace(/\p{Cc}/gu, "?");
    const { rooms, unsure } = upload;
    const changed = [...upload.changed].sort();
    const removed = [...upload.removed].sort();
    const stopped = upload.failed ? `Upload stopped. We couldn't save ${clean(upload.failed)}.` : "Upload stopped.";
    const unknown = "We couldn't confirm which files changed. Check the map before retrying.";
    // Every room is named. A ZIP can hold hundreds of other files: the first few stand for them.
    const listOf = (names: string[]) => {
        const others = names.filter((name) => !name.endsWith(".wam"));
        const shown = [...names.filter((name) => name.endsWith(".wam")), ...others.slice(0, FILES_LISTED)];
        const listed = shown.map((name) => `- ${clean(name)}`);
        if (others.length > FILES_LISTED) listed.push(`and ${others.length - FILES_LISTED} more`);
        return listed;
    };

    const lines: string[] = [];
    if (rooms.length) {
        lines.push(
            `${stopped} We already replaced ${rooms
                .map(({ name }) => clean(name))
                .join(", ")}. Download the map to get ${
                rooms.length > 1 ? "their backups" : "its backup"
            } (.bak). Check for newer edits before retrying the same ZIP.`
        );
        if (unsure) lines.push(unknown);
        lines.push("");
        for (const { name, copy } of rooms) {
            const address = downloadOf(path.posix.dirname(name));
            lines.push(`Backup of ${clean(name)}: ${path.posix.basename(copy)}, in ${address}`);
        }
    } else if (unsure) {
        lines.push(`${stopped} ${unknown}`);
    } else if (changed.length || removed.length) {
        lines.push(
            `${stopped} No room file was replaced, but other files changed. Some rooms may look different. Review changed files before retrying.`
        );
    } else {
        lines.push(`${stopped} No files changed. Try uploading the same ZIP again.`);
    }
    if (changed.length) {
        lines.push("", rooms.length ? "Other files changed:" : "Files changed:");
        lines.push(...listOf(changed));
    }
    if (removed.length) lines.push("", "Files removed:", ...listOf(removed));
    return lines.join("\n");
}
