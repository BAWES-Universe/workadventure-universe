import { isDeepStrictEqual } from "node:util";
import { WAMFileFormat } from "@workadventure/map-editor";

type Fields = Record<string, unknown>;
type Item = Fields & { id: string };

function isFields(value: unknown): value is Fields {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Areas and properties are lists, but each item has an id: they merge item by item. */
function isIdList(value: unknown): value is Item[] {
    return (
        Array.isArray(value) &&
        value.every((item) => isFields(item) && typeof item.id === "string") &&
        // Two items with one id would become one. Such a list is compared as a whole value instead.
        new Set(value.map((item: Item) => item.id)).size === value.length
    );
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
    // A base with a repeated id cannot say which items are new, so the lists are compared as whole values then.
    if (isIdList(ours) && isIdList(theirs) && (base === undefined || isIdList(base))) {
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

// `base` with the changes of `attempted` that `theirs` shows. An "item" is one thing with an id of its own, and
// "items" holds them by that id: entities, areas, properties.
function shown(
    base: unknown,
    attempted: unknown,
    theirs: unknown,
    kind: "value" | "item" | "items" = "value"
): unknown {
    if (isDeepStrictEqual(base, attempted) || isDeepStrictEqual(theirs, base)) return base;
    if (isDeepStrictEqual(theirs, attempted)) return attempted;
    if (isFields(attempted) && isFields(theirs)) {
        // Only that write can have made something with this id: theirs was written after it.
        if (base === undefined && kind === "item") return attempted;
        const was = isFields(base) ? base : {};
        const keys = new Set([...Object.keys(was), ...Object.keys(attempted)]);
        const within = (key: string) => (kind === "items" ? "item" : key === "entities" ? "items" : "value");
        const fields = Object.fromEntries(
            [...keys]
                .map((key): [string, unknown] => [key, shown(was[key], attempted[key], theirs[key], within(key))])
                .filter(([, value]) => value !== undefined)
        );
        // Something others can write too, such as the room's details: only the fields that show are known.
        return base === undefined && !Object.keys(fields).length ? undefined : fields;
    }
    if (isIdList(attempted) && isIdList(theirs) && (base === undefined || isIdList(base))) {
        return Object.values(shown(byId(base), byId(attempted), byId(theirs), "items") as Fields);
    }
    return base;
}

/**
 * A write whose reply was lost can have landed before another writer changed the file. What `theirs` shows of it was
 * not their change: without this, what was deleted here since that write would come back as their addition.
 */
export function baseAfterWrite(base: WAMFileFormat, attempted: WAMFileFormat, theirs: WAMFileFormat): WAMFileFormat {
    const plain = (wam: WAMFileFormat) => JSON.parse(JSON.stringify(wam)) as Fields;
    return shown(plain(base), plain(attempted), plain(theirs)) as WAMFileFormat;
}

/** Whether `next` still has everything `previous` had. Additions do not count. */
function keepsAll(previous: unknown, next: unknown): boolean {
    if (isIdList(previous) && isIdList(next)) return keepsAll(byId(previous), byId(next));
    if (isFields(previous) && isFields(next)) {
        return Object.keys(previous).every((key) => keepsAll(previous[key], next[key]));
    }
    return isDeepStrictEqual(previous, next);
}

/**
 * Puts the editor's changes since `base` onto `raw`, the file as it is written, matching list items by id: a file can
 * still hold settings that loading drops, and fields this build does not know.
 */
export function overlayWam(base: WAMFileFormat, ours: WAMFileFormat, raw: WAMFileFormat): WAMFileFormat {
    const plain = (wam: WAMFileFormat) => JSON.parse(JSON.stringify(wam)) as Fields;
    return merge(plain(base), plain(ours), raw, () => undefined) as WAMFileFormat;
}

/**
 * Three-way merge of a room's file: `base` is what this editor started from, `ours` is the editor now and `theirs` is
 * what someone else has written since. Changes to different things are all kept. `clashed` says both sides changed the
 * same thing, so part of `theirs` is not in the result and a copy of it must be kept. `superseded` says something in
 * `ours` was removed or changed: an older file written back looks just like that, so a copy of `ours` must be kept.
 */
export function mergeWam(
    base: WAMFileFormat,
    ours: WAMFileFormat,
    theirs: WAMFileFormat
): { merged: WAMFileFormat; clashed: boolean; superseded: boolean } {
    // Undefined fields do not exist in a file.
    const plain = ({ lastCommandId: _, ...wam }: WAMFileFormat) => JSON.parse(JSON.stringify(wam)) as Fields;
    let clashed = false;
    const editor = plain(ours);
    const result = merge(plain(base), editor, plain(theirs), () => {
        clashed = true;
    }) as Fields;
    const superseded = !keepsAll(editor, result);
    // Connected editors sync from their own last command.
    const lastCommandId = ours.lastCommandId !== base.lastCommandId ? ours.lastCommandId : theirs.lastCommandId;
    if (lastCommandId !== undefined) result.lastCommandId = lastCommandId;
    const parsed = WAMFileFormat.safeParse(result);
    if (!parsed.success) return { merged: ours, clashed: true, superseded: false };
    // Reading the result drops fields its own kind of item does not have, such as one the other side set on a property
    // that is another kind now: that is lost too.
    const dropped = !keepsAll(result, JSON.parse(JSON.stringify(parsed.data)));
    return { merged: parsed.data, clashed: clashed || dropped, superseded };
}
