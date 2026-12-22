import { isDeepStrictEqual } from "node:util";
import { WAMFileFormat } from "@workadventure/map-editor";

type Fields = Record<string, unknown>;
type Item = Fields & { id: string };

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Areas and properties are lists, but each item has an id: they merge item by item. */
function isIdList(value: unknown): value is Item[] {
    return Array.isArray(value) && value.every((item) => isFields(item) && typeof item.id === "string");
}

function byId(list: unknown): Fields {
    return isIdList(list) ? Object.fromEntries(list.map((item) => [item.id, item])) : {};
}

function merge(base: unknown, ours: unknown, theirs: unknown, clash: () => void): unknown {
    if (isDeepStrictEqual(ours, base)) return theirs;
    if (isDeepStrictEqual(theirs, base) || isDeepStrictEqual(ours, theirs)) return ours;
    if (isFields(ours) && isFields(theirs)) {
        return mergeFields(isFields(base) ? base : {}, ours, theirs, clash);
    }
    if (isIdList(ours) && isIdList(theirs)) {
        return Object.values(mergeFields(byId(base), byId(ours), byId(theirs), clash));
    }
    // Both changed the same value: the editor in front of people now wins.
    clash();
    return ours;
}

function mergeFields(base: Fields, ours: Fields, theirs: Fields, clash: () => void): Fields {
    const own = (fields: Fields, key: string) =>
        Object.prototype.hasOwnProperty.call(fields, key) ? fields[key] : undefined;
    const keys = new Set([...Object.keys(theirs), ...Object.keys(ours)]);
    return Object.fromEntries(
        [...keys]
            .map((key): [string, unknown] => [key, merge(own(base, key), own(ours, key), own(theirs, key), clash)])
            .filter(([, value]) => value !== undefined)
    );
}

/**
 * Three-way merge of a room's file: `base` is what this editor started from, `ours` is the editor now and `theirs` is
 * what someone else has written since. Changes to different things are all kept. `clashed` says both sides changed the
 * same thing, so part of `theirs` is not in the result and a copy of it must be kept.
 */
export function mergeWam(
    base: WAMFileFormat,
    ours: WAMFileFormat,
    theirs: WAMFileFormat
): { merged: WAMFileFormat; clashed: boolean } {
    // Undefined fields do not exist in a file.
    const plain = ({ lastCommandId: _, ...wam }: WAMFileFormat) => JSON.parse(JSON.stringify(wam)) as Fields;
    let clashed = false;
    const result = merge(plain(base), plain(ours), plain(theirs), () => {
        clashed = true;
    }) as Fields;
    // Connected editors sync from their own last command.
    const lastCommandId = ours.lastCommandId !== base.lastCommandId ? ours.lastCommandId : theirs.lastCommandId;
    if (lastCommandId !== undefined) result.lastCommandId = lastCommandId;
    const parsed = WAMFileFormat.safeParse(result);
    return parsed.success ? { merged: parsed.data, clashed } : { merged: ours, clashed: true };
}
