/**
 * An App's answer in chat (#2677). A round that fits the Brick's room goes as it came. In one that does not, small answers still go as they
 * came while the others fit cleaned; the rest are read as a goal reads them: what nobody reads is taken out first, whole items only after
 * that. The results share the room here, so the step room does not cut them again in the middle of an item. Also the count of what was taken out or did not reach the model: numbers only, never a word, a name or an id.
 */
import { cleanedLength, fitAppAnswerCounted, isMailTool } from '../server/BrickAppAnswer';
import { captureServerEvent } from './PostHogClient';

/** One piece of a tool result's text: the value it was written from, and how it is written when nothing is done to it. */
export type AnswerPart = (value: unknown, today: string) => string;
export const asToday: AnswerPart = (_value, today) => today;

/**
 * App answers, each counted once, by the worst that happened to it: whole items lost or cut (`shortened`, with the characters that took),
 * something that may be missed left out (`leftOut`), or only what is there twice or says nothing taken out (`cleaned`).
 */
export interface AppLoss {
    shortened: number;
    leftOut: number;
    cleaned: number;
    chars: number;
}

/** Something that asks for `want` characters of a room, and can use up to `most` of it: `take` is told how many it may have, and says how many it used. */
export interface Sharer {
    want: number;
    most?: number;
    take(max: number): number;
}

/**
 * Shares a room, shortest first, so what a short one leaves goes to longer ones. When all that is wanted fits, each may also have what is
 * spare, up to its `most` (to keep what it would otherwise take out); when it does not, each has at most an even share of what is left.
 */
export function shareRoom(sharers: Sharer[], room: number): void {
    const order = [...sharers].sort((a, b) => a.want - b.want);
    let left = room;
    let wanted = order.reduce((total, one) => total + one.want, 0);
    order.forEach((one, i) => {
        const spare = left - wanted;
        const max = spare >= 0 ? Math.min(one.most ?? Infinity, one.want + spare) : Math.max(0, Math.min(one.want, Math.floor(left / (order.length - i))));
        left -= one.take(max);
        wanted -= one.want;
    });
}

interface Piece {
    result: number;
    value: unknown;
    today: string;
    mail: boolean;
    text: string;
    lost: number;
    omitted: boolean;
    cleaned: boolean;
}

/** A piece in at most `max` characters. As it is written today when there is nothing to take out and it fits, or when cleaning it fails. */
function fitPiece(piece: Piece, max: number): number {
    try {
        const asIs = typeof piece.value === 'string' ? piece.value : JSON.stringify(piece.value);
        let fitted = fitAppAnswerCounted(piece.value, max, piece.mail, { chat: true });
        // The note of a cut comes on top of the room asked for: ask again for that much less
        const over = fitted.text.length - max;
        if (fitted.lost && over > 0) fitted = fitAppAnswerCounted(piece.value, Math.max(0, max - over), piece.mail, { chat: true });
        piece.text = fitted.text === asIs ? piece.today : fitted.text;
        piece.lost = fitted.lost;
        piece.omitted = fitted.omitted;
        piece.cleaned = fitted.cleaned;
    } catch {
        piece.text = piece.today;
    }
    return piece.text.length;
}

function wantOf(piece: Piece, links: boolean): number {
    try {
        return cleanedLength(piece.value, piece.mail, { links });
    } catch {
        return piece.today.length;
    }
}

export interface RoundOfResults<R> {
    /** The result as the model reads it, each piece of an App's words written by `part`. */
    format(result: R, part: AnswerPart): string;
    /** The tool server's entry, for a result from one; undefined for any other. */
    app(name: string): { serverName?: string } | undefined;
    /** The review note that goes before a result. */
    note(id: string): string | undefined;
    /** "Room for tool results in one reply". */
    room: number;
    /** What the model said and called in this round: kept in the same room. */
    said: { content: string; reasoning?: string; calls: { name: string; arguments: string }[] };
    loss: AppLoss;
}

/**
 * From the smallest as they came: the pieces that can stay as they came while the room still holds the others cleaned. `total`: all that
 * is wanted with every piece cleaned, which fits.
 */
function keptAsTheyCame(pieces: Piece[], wants: number[], total: number, room: number): Set<Piece> {
    const kept = new Set<Piece>();
    for (const [piece, want] of pieces.map((one, i) => [one, wants[i]!] as const).sort(([a], [b]) => a.today.length - b.today.length)) {
        const withIt = total - want + piece.today.length;
        if (withIt > room) continue;
        kept.add(piece);
        total = withIt;
    }
    return kept;
}

/** The text of each result of one round, in order: as today when the round fits, else App answers cleaned where needed and sized to the room. */
export function appResultsInChat<R extends { id: string; name: string }>(results: R[], round: RoundOfResults<R>): string[] {
    const pieces: Piece[] = [];
    const others: { length: number }[] = [];
    // What is written around the pieces (names, addresses, links, review notes) is never shortened
    let around = 0;
    const today = results.map((result, at) => {
        const app = round.app(result.name);
        const before = pieces.length;
        let frame = 0;
        const text = round.format(result, (value, asWritten) => {
            if (app) pieces.push({ result: at, value, today: asWritten, mail: isMailTool(result.name, app.serverName), text: asWritten, lost: 0, omitted: false, cleaned: false });
            frame += asWritten.length;
            return asWritten;
        });
        const note = round.note(result.id);
        const noted = note ? note.length + 2 : 0;
        if (pieces.length > before) around += text.length - frame + noted;
        else others.push({ length: text.length + noted });
        return text;
    });
    if (pieces.length === 0) return today;

    const { content, reasoning, calls } = round.said;
    const beside = content.length + (reasoning?.length ?? 0) + calls.reduce((total, call) => total + call.name.length + call.arguments.length, 0);
    const full = Math.max(0, round.room - beside - around);
    const otherChars = others.reduce((total, one) => total + one.length, 0);
    if (pieces.reduce((total, one) => total + one.today.length, otherChars) <= full) return today;

    const sum = (wants: number[]) => wants.reduce((total, want) => total + want, otherChars);
    const fitsFull = (wants: number[]) => sum(wants) <= full;
    const linked = pieces.map((piece) => wantOf(piece, true));
    // Link addresses are given up only when the cleaned answers do not fit with them
    const allLinked = fitsFull(linked);
    const wants = allLinked ? linked : pieces.map((piece) => wantOf(piece, false));
    // What fits the whole room once cleaned loses no item. Only when something must is the tenth a goal's answer leaves free kept too
    // (less when what the model said and called already takes more than that)
    const fits = allLinked || fitsFull(wants);
    const room = fits ? full : Math.max(0, Math.min(Math.floor(round.room * 0.9), round.room - beside) - around);
    // When cleaning makes it fit, only as much is cleaned as the room needs
    const kept = fits ? keptAsTheyCame(pieces, wants, sum(wants), room) : new Set<Piece>();
    shareRoom(
        [
            ...pieces.flatMap((piece, i) => (kept.has(piece) ? [] : [{ want: wants[i]!, most: allLinked ? undefined : linked[i], take: (max: number) => fitPiece(piece, max) }])),
            // Other results are not shortened here, but they take their share: the step room cuts them to about that
            ...others.map((one) => ({ want: one.length, take: (max: number) => Math.min(one.length, max) })),
        ],
        [...kept].reduce((left, piece) => left - piece.today.length, room)
    );

    const shortened = new Set<number>();
    const leftOut = new Set<number>();
    const cleaned = new Set<number>();
    for (const piece of pieces) {
        if (piece.omitted) leftOut.add(piece.result);
        if (piece.cleaned) cleaned.add(piece.result);
        if (!piece.lost) continue;
        shortened.add(piece.result);
        round.loss.chars += piece.lost;
    }
    // An answer is counted in one of the three only: the worst of what happened to its blocks
    round.loss.shortened += shortened.size;
    round.loss.leftOut += [...leftOut].filter((result) => !shortened.has(result)).length;
    round.loss.cleaned += [...cleaned].filter((result) => !shortened.has(result) && !leftOut.has(result)).length;

    let next = 0;
    return results.map((result, at) => {
        if (!pieces.some((piece) => piece.result === at)) return today[at]!;
        return round.format(result, () => pieces[next++]!.text);
    });
}

/** One event for a reply or run that took something out to fit, or could not give its model everything, and none otherwise. Never throws, never waited for. */
export function reportRoomLoss(
    place: 'direct' | 'room' | 'goal',
    roomChars: number,
    room: { cut: number; setAside: number; chars: number },
    apps: AppLoss = { shortened: 0, leftOut: 0, cleaned: 0, chars: 0 }
): void {
    try {
        if (!room.cut && !room.setAside && !apps.shortened && !apps.leftOut && !apps.cleaned) return;
        // One id for everyone: which Brick, person or conversation it was is not sent
        captureServerEvent('bot-server', 'tool_results_shortened', {
            results_cut: room.cut,
            results_set_aside: room.setAside,
            app_answers_shortened: apps.shortened,
            app_answers_content_left_out: apps.leftOut,
            app_answers_cleaned: apps.cleaned,
            characters_lost: room.chars + apps.chars,
            place,
            room_chars: roomChars,
        });
    } catch {
        // Counting must never break a reply
    }
}
