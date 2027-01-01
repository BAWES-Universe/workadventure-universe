// The small apps a Brick made for its owner (apps contract, A4). Orbit keeps them and says which this device has; the
// gateway keeps none. Only a board that has said `apps_have` is told anything of them. What Orbit sends is held to its
// shape, and an app's text goes out only when it is the size and hash Orbit named.
import { createHash } from "node:crypto";
import { cleanText, MAX_FRAME_BYTES } from "./messages.ts";

/** An app's name, in characters. */
const NAME_MAX = 24;
/** The text of an app, in bytes. */
export const APP_MAX_BYTES = 32 * 1024;

const SYMBOL = /^[a-z0-9-]{1,16}$/;
const HASH = /^[0-9a-f]{64}$/;
const COLOUR = /^#[0-9a-f]{6}$/;
const USES = new Set(["mic"]);

const isId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64;
const isCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const isSymbol = (value: unknown): value is string => typeof value === "string" && SYMBOL.test(value);

function cleanLook(value: unknown): { colors: string[]; pieces: string[] } | null {
    if (!value || typeof value !== "object") return null;
    const { colors, pieces } = value as { colors?: unknown; pieces?: unknown };
    if (!Array.isArray(colors) || colors.length !== 3) return null;
    if (!colors.every((colour) => typeof colour === "string" && COLOUR.test(colour))) return null;
    return {
        colors: colors as string[],
        pieces: Array.isArray(pieces) ? pieces.filter(isSymbol).slice(0, 3) : [],
    };
}

function cleanApp(entry: unknown): Record<string, unknown> | null {
    if (!entry || typeof entry !== "object") return null;
    const app = entry as Record<string, unknown>;
    const name = cleanText(app.name, NAME_MAX);
    const look = cleanLook(app.look);
    if (!isId(app.id) || !isCount(app.revision) || !isId(app.seat) || !name || !look) return null;
    if (!isSymbol(app.symbol) || !isCount(app.bytes) || app.bytes > APP_MAX_BYTES || !isCount(app.engine)) return null;
    if (typeof app.sha256 !== "string" || !HASH.test(app.sha256)) return null;
    // Raised by the owner's tap to erase what the app saved here
    if (typeof app.cleared !== "number" || !Number.isSafeInteger(app.cleared) || app.cleared < 0) return null;
    return {
        id: app.id,
        revision: app.revision,
        name,
        symbol: app.symbol,
        seat: app.seat,
        bytes: app.bytes,
        sha256: app.sha256,
        engine: app.engine,
        uses: Array.isArray(app.uses) ? app.uses.filter((use) => USES.has(use as string)) : [],
        look,
        // "Old one" shows only with this
        before: app.before === true,
        cleared: app.cleared,
    };
}

/**
 * The list a device keeps, or null when any entry of it is not whole: a board takes an app missing from the list for one
 * that was taken off, so a list is sent whole or not at all.
 */
export function cleanApps(value: unknown): Record<string, unknown>[] | null {
    if (!Array.isArray(value)) return null;
    const apps = value.map(cleanApp);
    return apps.every((app) => app !== null) ? (apps as Record<string, unknown>[]) : null;
}

/**
 * The list as the device is sent it: in as many messages as it takes and never cut, as a board could take an app that is
 * missing for one that was taken off. All parts of one list carry its `rev`.
 */
export function appLists(rev: number, apps: readonly Record<string, unknown>[]): Record<string, unknown>[] {
    const parts: Record<string, unknown>[][] = [[]];
    for (const app of apps) {
        const last = parts[parts.length - 1]!;
        // Measured with the longest numbers a part could carry
        const longer = JSON.stringify({ t: "apps", rev, part: 9999, of: 9999, apps: [...last, app] });
        if (last.length && Buffer.byteLength(longer) > MAX_FRAME_BYTES) parts.push([app]);
        else last.push(app);
    }
    return parts.map((list, at) => ({ t: "apps", rev, part: at + 1, of: parts.length, apps: list }));
}

export interface AppText {
    readonly sha256: string;
    /** In frames a device takes. */
    readonly frames: Buffer[];
    readonly bytes: number;
}

/** One app's text as it goes to the device, or null when it is not what Orbit says it is. */
export function appText(source: unknown, sha256: unknown): AppText | null {
    if (typeof source !== "string" || typeof sha256 !== "string") return null;
    const whole = Buffer.from(source, "utf8");
    if (!whole.byteLength || whole.byteLength > APP_MAX_BYTES) return null;
    if (createHash("sha256").update(whole).digest("hex") !== sha256) return null;
    const frames: Buffer[] = [];
    for (let at = 0; at < whole.byteLength; at += MAX_FRAME_BYTES)
        frames.push(whole.subarray(at, at + MAX_FRAME_BYTES));
    return { sha256, frames, bytes: whole.byteLength };
}
