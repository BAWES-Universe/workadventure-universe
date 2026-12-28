/**
 * A visiting Brick's card (approved 23 Dec): a first thing to try and up to three pieces of its best work, picked by its
 * owner on the Brick's page. What Orbit answers, read defensively. Nothing in here talks to a server or a store.
 */

export const CARD_TRY_MAX = 200;
export const CARD_WORK_MAX = 3;

export interface CardWork {
    id: string;
    title: string;
    kind: string;
}

/** The card as someone else sees it. */
export interface VisitorCard {
    description: string | null;
    tryFirst: string | null;
    work: CardWork[];
}

/** `private`: not published, so it cannot be picked. `link`: published, for people who have its link. */
export type CardShared = "public" | "link" | "private";

export interface CardPiece extends CardWork {
    shared: CardShared;
}

/** The owner's page "On its card". */
export interface CardChoices {
    tryFirst: string | null;
    work: string[];
    pieces: CardPiece[];
}

const words = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

function workOf(value: unknown): CardWork | undefined {
    const { id, title, kind } = (value ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !id) return undefined;
    return { id, title: words(title) ?? "", kind: typeof kind === "string" ? kind : "" };
}

export function parseVisitorCard(value: unknown): VisitorCard | undefined {
    const card = value as { description?: unknown; tryFirst?: unknown; work?: unknown } | null;
    if (!card || typeof card !== "object" || !Array.isArray(card.work)) return undefined;
    return {
        description: words(card.description),
        tryFirst: words(card.tryFirst),
        work: card.work.flatMap((one: unknown) => workOf(one) ?? []).slice(0, CARD_WORK_MAX),
    };
}

export function parseCardChoices(value: unknown): CardChoices | undefined {
    const card = value as { tryFirst?: unknown; work?: unknown; pieces?: unknown } | null;
    if (!card || typeof card !== "object" || !Array.isArray(card.work) || !Array.isArray(card.pieces)) return undefined;
    return {
        tryFirst: words(card.tryFirst),
        work: card.work.filter((id): id is string => typeof id === "string").slice(0, CARD_WORK_MAX),
        pieces: card.pieces.flatMap((one: unknown) => {
            const work = workOf(one);
            const shared = (one as { shared?: unknown } | null)?.shared;
            if (!work) return [];
            return [{ ...work, shared: shared === "public" || shared === "link" ? shared : ("private" as const) }];
        }),
    };
}

/** A tap on a piece: taken off when it is on, put on while there is room. */
export function toggleWork(work: readonly string[], id: string): string[] {
    if (work.includes(id)) return work.filter((one) => one !== id);
    return work.length < CARD_WORK_MAX ? [...work, id] : [...work];
}
