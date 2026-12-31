import type { PrivateCallHistory } from "@workadventure/messages";

export interface CallLine {
    missed: boolean;
    durationMs: number;
}

export function lineOf(value: unknown): CallLine | undefined {
    if (!value || typeof value !== "object") return;
    const line = value as Partial<CallLine>;
    if (typeof line.missed !== "boolean" || typeof line.durationMs !== "number") return;
    if (!Number.isFinite(line.durationMs) || line.durationMs < 0) return;
    return { missed: line.missed, durationMs: line.durationMs };
}

export function finishedLine(durationMs: number, ar: boolean): string {
    const minutes = Math.max(1, Math.ceil(durationMs / 60_000));
    if (ar) return minutes === 1 ? "مكالمة خاصة، دقيقة واحدة" : `مكالمة خاصة، ${minutes} د`;
    return `Private call, ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

export function callMessage(history: PrivateCallHistory, ar: boolean) {
    const { missed, durationMs, callerName } = history;
    const body = missed
        ? ar
            ? `مكالمة فائتة من ${callerName}`
            : `Missed call from ${callerName}`
        : finishedLine(durationMs, ar);
    // No address, media name or room hint in the message. Callback uses the actual event sender.
    return { txnId: "universe.call." + history.callId, body, "universe.call": { missed, durationMs } };
}
