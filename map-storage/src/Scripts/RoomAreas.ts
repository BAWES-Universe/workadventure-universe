/*
 * Release check: no room may lose an area or an object across a deploy. Reads only.
 *
 *   before:  tsx src/Scripts/RoomAreas.ts > /tmp/rooms-before.json
 *   after:   tsx src/Scripts/RoomAreas.ts /tmp/rooms-before.json
 *
 * The second run exits 1 and names each room that lost something, is gone, or cannot be read.
 */
import { readFile } from "node:fs/promises";
import { fileSystem } from "../fileSystem";
import { compareRooms, readRooms, type Rooms } from "./roomCounts";

async function main(): Promise<number> {
    const rooms = await readRooms(fileSystem);
    const before = process.argv[2];
    if (!before) {
        process.stdout.write(`${JSON.stringify(rooms, null, 2)}\n`);
        return Object.values(rooms).some((room) => room === null) ? 1 : 0;
    }
    const problems = compareRooms(JSON.parse(await readFile(before, "utf-8")) as Rooms, rooms);
    for (const problem of problems) console.error(problem);
    console.info(
        problems.length ? `FAILED: ${problems.length} room(s)` : `OK: ${Object.keys(rooms).length} rooms checked`
    );
    return problems.length ? 1 : 0;
}

main().then(
    (code) => process.exit(code),
    (error: unknown) => {
        console.error("FAILED: the rooms could not be checked", error);
        process.exit(1);
    }
);
