import type { FileSystemInterface } from "../Upload/FileSystemInterface";
import { roomContents } from "../Upload/RoomHistory";

/** Each room's area and object ids. Null where the file could not be read: never left out. */
export type Rooms = Record<string, { areas: string[]; entities: string[] } | null>;

export async function readRooms(fileSystem: FileSystemInterface): Promise<Rooms> {
    const rooms: Rooms = {};
    for (const key of (await fileSystem.listFiles("", ".wam")).sort()) {
        // One at a time: the store answers "slow down" to a burst.
        // eslint-disable-next-line no-await-in-loop
        rooms[key] = await fileSystem.readFileAsString(key, undefined, true).then(
            (content) => roomContents(content) ?? null,
            (error: unknown) => {
                console.error("Could not read", key, error);
                return null;
            }
        );
    }
    return rooms;
}

export function compareRooms(before: Rooms, after: Rooms): string[] {
    const problems: string[] = [];
    for (const [key, old] of Object.entries(before)) {
        const now = after[key];
        if (now === undefined) {
            problems.push(`${key}: the room's file is gone`);
        } else if (now === null) {
            problems.push(`${key}: cannot be read`);
        } else if (old === null) {
            problems.push(`${key}: the first snapshot could not read it, so nothing can be compared`);
        } else {
            const areas = old.areas.filter((id) => !now.areas.includes(id)).length;
            const entities = old.entities.filter((id) => !now.entities.includes(id)).length;
            if (areas || entities) problems.push(`${key}: lost ${areas} area(s) and ${entities} object(s)`);
        }
    }
    for (const [key, now] of Object.entries(after)) {
        if (now === null && !(key in before)) problems.push(`${key}: cannot be read`);
    }
    return problems;
}
