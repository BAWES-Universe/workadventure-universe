/**
 * An App's answer in chat, read as a goal reads it (#2677): what nobody reads is taken out first, whole items only after that. One round's
 * results share the Brick's room here, so the step room does not cut them again in the middle of an item. Also the count of what still did
 * not reach the model: numbers only, never a word, a name or an id.
 */
import { cleanedLength, fitAppAnswerCounted, isMailTool } from '../server/BrickAppAnswer';
import { captureServerEvent } from './PostHogClient';

/** One piece of a tool result's text: the value it was written from, and how it is written when nothing is done to it. */
export type AnswerPart = (value: unknown, today: string) => string;
export const asToday: AnswerPart = (_value, today) => today;

/** App answers that lost whole items or were cut, and the characters that took. */
export interface AppLoss {
    shortened: number;
    chars: number;
}

/** Something that asks for `want` characters of a room: `take` is told how many it may have, and says how many it used. */
export interface Sharer {
    want: number;
    take(max: number): number;
}

/**
 * Shares a room, shortest first, so what a short one leaves goes to longer ones. When all that is wanted fits, each may also have what is
 * spare (to keep what it would otherwise take out); when it does not, each has at most an even share of what is left.
 */
export function shareRoom(sharers: Sharer[], room: number): void {
    const order = [...sharers].sort((a, b) => a.want - b.want);
    let left = room;
    let wanted = order.reduce((total, one) => total + one.want, 0);
    order.forEach((one, i) => {
        const spare = left - wanted;
        const max = spare >= 0 ? one.want + spare : Math.max(0, Math.min(one.want, Math.floor(left / (order.length - i))));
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
}

/** A piece in at most `max` characters. As it is written today when there is nothing to take out and it fits, or when cleaning it fails. */
function fitPiece(piece: Piece, max: number): number {
    try {
        const asIs = typeof piece.value === 'string' ? piece.value : JSON.stringify(piece.value);
        let fitted = fitAppAnswerCounted(piece.value, max, piece.mail);
        // The note of a cut comes on top of the room asked for: ask again for that much less
        const over = fitted.text.length - max;
        if (fitted.lost && over > 0) fitted = fitAppAnswerCounted(piece.value, Math.max(0, max - over), piece.mail);
        piece.text = fitted.text === asIs ? piece.today : fitted.text;
        piece.lost = fitted.lost;
    } catch {
        piece.text = piece.today;
    }
    return piece.text.length;
}

function wantOf(piece: Piece): number {
    try {
        return cleanedLength(piece.value, piece.mail);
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

/** The text of each result of one round, in order: App answers cleaned and, with everything else in the round, sized to the room. */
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
            if (app) pieces.push({ result: at, value, today: asWritten, mail: isMailTool(result.name, app.serverName), text: asWritten, lost: 0 });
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
    const tooMuch = pieces.reduce((total, one) => total + one.today.length, 0) + otherChars > full;
    const wants = pieces.map((piece) => (tooMuch ? wantOf(piece) : piece.today.length));
    // What fits the whole room, as it is or once cleaned, is not shortened. Only when something must be is the tenth a goal's answer leaves
    // free kept too (less when what the model said and called already takes more than that)
    const fits = !tooMuch || wants.reduce((total, want) => total + want, otherChars) <= full;
    const room = fits ? full : Math.max(0, Math.min(Math.floor(round.room * 0.9), round.room - beside) - around);
    shareRoom(
        [
            ...pieces.map((piece, i) => ({ want: wants[i]!, take: (max: number) => fitPiece(piece, max) })),
            // Other results are not shortened here, but they take their share: the step room cuts them to about that
            ...others.map((one) => ({ want: one.length, take: (max: number) => Math.min(one.length, max) })),
        ],
        room
    );

    const lost = new Set<number>();
    for (const piece of pieces) {
        if (!piece.lost) continue;
        lost.add(piece.result);
        round.loss.chars += piece.lost;
    }
    round.loss.shortened += lost.size;

    let next = 0;
    return results.map((result, at) => {
        if (!pieces.some((piece) => piece.result === at)) return today[at]!;
        return round.format(result, () => pieces[next++]!.text);
    });
}

/** One event for a reply or run that could not give its model everything, and none otherwise. Never throws, never waited for. */
export function reportRoomLoss(
    place: 'direct' | 'room' | 'goal',
    roomChars: number,
    room: { cut: number; setAside: number; chars: number },
    apps: AppLoss = { shortened: 0, chars: 0 }
): void {
    try {
        if (!room.cut && !room.setAside && !apps.shortened) return;
        // One id for everyone: which Brick, person or conversation it was is not sent
        captureServerEvent('bot-server', 'tool_results_shortened', {
            results_cut: room.cut,
            results_set_aside: room.setAside,
            app_answers_shortened: apps.shortened,
            characters_lost: room.chars + apps.chars,
            place,
            room_chars: roomChars,
        });
    } catch {
        // Counting must never break a reply
    }
}
