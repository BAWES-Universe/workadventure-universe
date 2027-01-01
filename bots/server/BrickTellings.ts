/**
 * Says what Orbit wants a person's own Brick to tell them (that something stopped, that it is working again, that they were given
 * extra). Orbit never speaks in a chat: the bot server asks now and then, says each one in the person's direct chat with the first
 * of their Bricks that has one, and confirms it. Every send of one telling uses the same Matrix transaction id, so a lost
 * confirmation never makes it two messages.
 */

/** The content field the game draws as a card under the message. */
export const BRICK_CARD_KEY = 'universe.brick_card';

export interface BrickCard {
    title?: string;
    line?: string;
    buttons: { label: string; href: string }[];
}

export interface BrickTelling {
    id: string;
    matrixUserId: string;
    botIds: string[];
    text: string;
    card: BrickCard | null;
}

const PLACE = /^#[a-z][\w=-]{0,60}$/;

/** A button goes to a place in Universe or to a secure address; anything else is left out. */
function buttonOf(value: unknown): { label: string; href: string } | null {
    const { label, href } = (value ?? {}) as Record<string, unknown>;
    if (typeof label !== 'string' || !label.trim() || typeof href !== 'string') return null;
    if (!PLACE.test(href) && !/^https:\/\/[^\s]{1,300}$/.test(href)) return null;
    return { label: label.trim().slice(0, 40), href };
}

function cardOf(value: unknown): BrickCard | null {
    if (!value || typeof value !== 'object') return null;
    const { title, line, buttons } = value as Record<string, unknown>;
    const kept = (Array.isArray(buttons) ? buttons : [])
        .map(buttonOf)
        .filter((button): button is { label: string; href: string } => button !== null)
        .slice(0, 2);
    if (kept.length === 0) return null;
    return {
        ...(typeof title === 'string' && title.trim() ? { title: title.trim().slice(0, 80) } : {}),
        ...(typeof line === 'string' && line.trim() ? { line: line.trim().slice(0, 120) } : {}),
        buttons: kept,
    };
}

/** One telling as Orbit gives it, or null when it is not whole. */
export function brickTellingOf(value: unknown): BrickTelling | null {
    const { id, matrixUserId, botIds, text, card } = (value ?? {}) as Record<string, unknown>;
    if (
        typeof id !== 'string' ||
        !id ||
        typeof matrixUserId !== 'string' ||
        !matrixUserId ||
        typeof text !== 'string' ||
        !text.trim()
    )
        return null;
    const bots = (Array.isArray(botIds) ? botIds : []).filter((bot): bot is string => typeof bot === 'string' && !!bot);
    if (bots.length === 0) return null;
    return { id, matrixUserId, botIds: bots, text, card: cardOf(card) };
}

export interface BrickTellingsApi {
    /** What is to be said now; throws when Orbit cannot be asked (it is offered again). */
    tellings(): Promise<BrickTelling[]>;
    keepTelling(id: string, outcome: { said: true } | { said: false; why: string }): Promise<void>;
}

export interface TellingSpeaker {
    say(
        brickId: string,
        matrixUserId: string,
        text: string,
        transactionId: string,
        extra?: { content?: Record<string, unknown> }
    ): Promise<{ ok: true } | { ok: false; reason: string }>;
}

export class BrickTellings {
    private running = false;
    private timer: NodeJS.Timeout | undefined;
    private stopped = false;

    constructor(
        private readonly api: BrickTellingsApi,
        private readonly speaker: TellingSpeaker,
        private readonly log: Pick<Console, 'warn'> = console
    ) {}

    /** Asks Orbit every `everyMs`, one round after another: a slow round never overlaps the next. */
    start(everyMs: number): void {
        this.stopped = false;
        const tick = () => {
            this.timer = setTimeout(() => {
                void this.round().finally(() => {
                    if (!this.stopped) tick();
                });
            }, everyMs);
        };
        tick();
    }

    stop(): void {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
    }

    async round(): Promise<number> {
        if (this.running) return 0;
        this.running = true;
        let said = 0;
        try {
            for (const telling of await this.api.tellings()) {
                try {
                    if (await this.one(telling)) said += 1;
                } catch (error) {
                    this.log.warn(
                        '[BrickTellings] Could not say one:',
                        error instanceof Error ? error.message : 'unknown'
                    );
                }
            }
        } catch (error) {
            this.log.warn(
                '[BrickTellings] Could not ask what to say:',
                error instanceof Error ? error.message : 'unknown'
            );
        } finally {
            this.running = false;
        }
        return said;
    }

    private async one(telling: BrickTelling): Promise<boolean> {
        const extra = telling.card ? { content: { [BRICK_CARD_KEY]: telling.card } } : undefined;
        let why = 'no_chat';
        for (const botId of telling.botIds) {
            const spoke = await this.speaker.say(
                botId,
                telling.matrixUserId,
                telling.text,
                `tell-${telling.id}`,
                extra
            );
            if (!('reason' in spoke)) {
                await this.api.keepTelling(telling.id, { said: true });
                return true;
            }
            // Not known whether it went: tried again later with the same Brick, never from another one
            if (spoke.reason === 'unsure') return false;
            why = spoke.reason;
        }
        await this.api.keepTelling(telling.id, { said: false, why });
        return false;
    }
}
