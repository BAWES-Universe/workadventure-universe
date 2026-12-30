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
}

interface CheckList extends Readable<CheckView> {
    tap: (row: CheckRecord, action: CheckTap, remindAt?: string) => Promise<boolean>;
    reload: () => void;
}

// One read shared by the check's messages and its open panel. The last unmount drops the list.
const visible = new Map<string, CheckList>();
const empty: CheckView = { records: [], failed: false, messages: [] };

export function checkList(brickId: string, itemId: string): CheckList {
    const key = JSON.stringify([brickId, itemId]);
    const existing = visible.get(key);
    if (existing) return existing;
    let generation = 0;
    let active = false;
    let stopChat: (() => void) | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const invalidate = () => {
        active = false;
        ++generation;
        clearTimeout(retry);
        stopChat?.();
        state.set(empty);
        if (visible.get(key) === list) visible.delete(key);
    };

    async function read(recheck: boolean): Promise<boolean> {
        if (!active) return false;
        clearTimeout(retry);
        const mine = ++generation;
        try {
            const body = await botApiService.getCheckRecords(brickId, itemId);
            if (mine !== generation) return false;
            const rows = (body as { records?: unknown } | null)?.records;
            if (!Array.isArray(rows) || !rows.every(isRecord)) throw new Error("Invalid check records");
            state.update((view) => ({ ...view, records: rows, failed: false }));
            // A live message can beat Orbit's delivery mark. One read-only retry with the initial RTO of RFC 6298 §2.1.
            const messages = get(state).messages;
            const last = messages[messages.length - 1];
            if (!recheck || !last?.check || last.check.itemId !== itemId || rows.some((r) => r.toldEventId === last.id))
                return true;
        } catch {
            if (mine !== generation) return false;
            state.update((view) => ({ ...view, records: [], failed: true }));
            if (!recheck) return false;
        }
        clearTimeout(retry);
        retry = setTimeout(() => void read(false), 1000);
        return false;
    }
    const reload = () => void read(true);

    async function watchChat() {
        try {
            // Chat is optional on the check page. An absent or unloaded message gets the time fallback.
            const room = await (await import("./BrickChat")).loadedBrickChat(brickId);
            if (!active || !room) return;
            let newest: string | undefined;
            stopChat = room.messages.subscribe((messages) => {
                const last = messages[messages.length - 1];
                state.update((view) => ({ ...view, messages }));
                if (
                    last &&
                    last.id !== newest &&
                    !last.isMyMessage &&
                    (newest ||
                        (last.check?.itemId === itemId &&
                            !get(state).records.some((row) => row.toldEventId === last.id)))
                )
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
                    ++generation;
                    if (get(state).records.includes(row)) {
                        state.update((view) => ({
                            ...view,
                            records: view.records.map((old) => (old === row ? next : old)),
                        }));
                    } else reload();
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
