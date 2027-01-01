import { get, writable, type Readable } from "svelte/store";
import type { TranslationFunctions } from "../../../i18n/i18n-types";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { isCheckId, type BotCheck } from "../Bots/BotCheck";
import { chatTime } from "../Components/Room/MessageTime";
import type { ChatMessage } from "../Connection/ChatConnection";

export type CheckTap = "got_it" | "done" | "remind" | "undo";
export interface CheckRecord {
    id: string;
    version: number;
    lastActionId: string | null;
    toldRunId: string;
    toldEventId: string;
    toldAt: string;
    index: number;
    settlement: "open" | "got_it" | "done" | "remind";
    since: string;
    remindAt: string | null;
    canUndo: boolean;
}

function date(value: unknown): value is string {
    return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isRecord(value: unknown): value is CheckRecord {
    const row = value as CheckRecord | null;
    return (
        !!row &&
        isCheckId(row.id) &&
        isCheckId(row.toldRunId) &&
        typeof row.toldEventId === "string" &&
        row.toldEventId.startsWith("$") &&
        (row.lastActionId === null || isCheckId(row.lastActionId)) &&
        Number.isSafeInteger(row.version) &&
        row.version > 0 &&
        Number.isSafeInteger(row.index) &&
        row.index >= 0 &&
        ["open", "got_it", "done", "remind"].includes(row.settlement) &&
        typeof row.canUndo === "boolean" &&
        date(row.since) &&
        date(row.toldAt) &&
        (row.settlement === "remind" ? date(row.remindAt) : row.remindAt === null)
    );
}

export function belongsTo(row: CheckRecord, check: BotCheck, eventId: string): boolean {
    return row.toldEventId === eventId && row.toldRunId === check.runId && row.index < check.names.length;
}

/** A date is useful once the time is no longer today. */
export function checkTime(iso: string, lang: string): string {
    const at = new Date(iso);
    return at.toDateString() === new Date().toDateString()
        ? chatTime(at, lang)
        : at.toLocaleString(lang, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

export function checkState(row: CheckRecord, ll: TranslationFunctions, lang: string): string {
    const words = ll.chat.brick.check;
    if (row.settlement === "remind" && row.remindAt) return words.remindAt({ when: checkTime(row.remindAt, lang) });
    if (row.settlement === "got_it") return words.gotIt();
    if (row.settlement === "done") return words.done();
    return words.open();
}

/** A datetime-local value is on the person's clock. Reject skipped local times instead of moving their pick. */
export function pickedTime(local: string, now: number): string | undefined {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return;
    const d = new Date(local);
    if (!(d.getTime() > now)) return;
    const parts = [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()];
    if (local.split(/[-T:]/).some((value, i) => Number(value) !== parts[i])) return;
    return d.toISOString();
}

export interface CheckView {
    records: CheckRecord[];
    failed: boolean;
    messages: readonly ChatMessage[];
    /** The check messages whose items Orbit has not shown yet; `gaveUp` once reading again on its own has stopped. */
    waiting?: { ids: string[]; gaveUp: boolean };
}

interface CheckList extends Readable<CheckView> {
    tap: (row: CheckRecord, action: CheckTap, remindAt?: string) => Promise<boolean>;
    reload: () => void;
}

// One read shared by the check's messages and its open panel. The last unmount drops the list.
const visible = new Map<string, CheckList>();
const empty: CheckView = { records: [], failed: false, messages: [] };
// Read-only retries after the first read, doubling from the initial RTO of RFC 6298 §2.1 (§5.5)
const RETRY_MS = [1000, 2000, 4000, 8000, 16000];
const RETRIES_SPAN_MS = RETRY_MS.reduce((sum, ms) => sum + ms, 0);

export function checkList(brickId: string, itemId: string): CheckList {
    const key = JSON.stringify([brickId, itemId]);
    const existing = visible.get(key);
    if (existing) return existing;
    let generation = 0;
    let active = false;
    let stopChat: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let reading = 0;
    const seen = new Set<string>();
    // Messages that arrived while the chat was open. An older one with no items was most likely forgotten, not late.
    const arrived = new Set<string>();

    const invalidate = () => {
        active = false;
        ++generation;
        clearTimeout(retry);
        stopChat?.();
        state.set(empty);
        if (visible.get(key) === list) visible.delete(key);
    };

    /** New messages of this check whose items were never read: one can reach the chat before Orbit has its delivery mark. */
    function unmarked(): string[] {
        const waited = get(state)
            .messages.filter(
                (one) =>
                    one.check?.itemId === itemId &&
                    !seen.has(one.id) &&
                    (arrived.has(one.id) || Date.now() - (one.date?.getTime() ?? 0) < RETRIES_SPAN_MS)
            )
            .map((one) => one.id);
        // Once waited for, it stays waited for while the retries age it
        for (const id of waited) arrived.add(id);
        return waited;
    }

    async function read(attempt: number): Promise<void> {
        if (!active) return;
        clearTimeout(retry);
        const mine = ++generation;
        let failed = false;
        ++reading;
        try {
            const body = await botApiService.getCheckRecords(brickId, itemId);
            if (mine !== generation) return;
            const rows = (body as { records?: unknown } | null)?.records;
            if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error("Invalid check records");
            for (const row of rows) seen.add(row.toldEventId);
            state.update((view) => ({ ...view, records: rows, failed: false }));
        } catch {
            if (mine !== generation) return;
            failed = true;
            state.update((view) => ({ ...view, records: [], failed: true }));
        } finally {
            --reading;
        }
        settle(attempt, failed);
    }
    /** Shows what is still waited for, and reads again while there are retries left. */
    function settle(attempt: number, failed: boolean): void {
        const ids = unmarked();
        const again = (failed || ids.length > 0) && attempt < RETRY_MS.length;
        state.update((view) => ({ ...view, waiting: ids.length ? { ids, gaveUp: !again } : undefined }));
        if (again) retry = setTimeout(() => void read(attempt + 1), RETRY_MS[attempt]);
    }
    const reload = () => void read(0);

    async function watchChat() {
        try {
            // Chat is optional on the check page. An absent or unloaded message gets the time fallback.
            const room = await (await import("./BrickChat")).loadedBrickChat(brickId);
            if (!active || !room) return;
            let newest: string | undefined;
            stopChat = room.messages.subscribe((messages) => {
                const last = messages[messages.length - 1];
                state.update((view) => ({ ...view, messages }));
                if (newest && last && last.id !== newest) arrived.add(last.id);
                if (last && last.id !== newest && ((newest && !last.isMyMessage) || (!newest && unmarked().length > 0)))
                    reload();
                newest = last?.id;
            });
        } catch {
            // The owner can still read the state and time from Orbit.
        }
    }

    const state = writable<CheckView>(empty, () => {
        visible.set(key, list);
        active = true;
        const stop = botApiService.onIdentityChange(invalidate);
        window.addEventListener("focus", reload);
        window.addEventListener("online", reload);
        reload();
        void watchChat();
        return () => {
            stop();
            window.removeEventListener("focus", reload);
            window.removeEventListener("online", reload);
            invalidate();
        };
    });
    const list: CheckList = {
        subscribe: state.subscribe,
        reload,
        async tap(row, action, remindAt) {
            if (!active || !get(state).records.includes(row)) return false;
            if (action === "undo" && !row.canUndo) return false;
            if (action === "remind" && (!date(remindAt) || Date.parse(remindAt) <= Date.now())) return false;
            try {
                const body = await botApiService.tapCheckRecord(brickId, itemId, {
                    recordId: row.id,
                    lastActionId: row.lastActionId,
                    version: row.version,
                    runId: row.toldRunId,
                    action,
                    ...(action === "remind" ? { remindAt } : {}),
                });
                const next = (body as { record?: unknown } | null)?.record;
                if (
                    active &&
                    isRecord(next) &&
                    next.id === row.id &&
                    next.version === row.version &&
                    next.toldRunId === row.toldRunId
                ) {
                    // A read may have raced this tap. A fresh copy wins only after a new read, never by arrival order.
                    const dropped = reading > 0;
                    ++generation;
                    const held = get(state).records.includes(row);
                    if (held) {
                        state.update((view) => ({
                            ...view,
                            records: view.records.map((old) => (old === row ? next : old)),
                        }));
                    }
                    // What the dropped read would have brought (a newer delivery) is read again
                    if (!held || dropped) reload();
                    return true;
                }
            } catch {
                // Read again on refusal or a lost answer. Never repeat a tap, especially Undo.
            }
            reload();
            return false;
        },
    };
    return list;
}
