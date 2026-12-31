/**
 * Good news about a person's own work on Discover, said by their Brick in their own chat (31 Dec 2026). Orbit holds every rule
 * (at most one a week, the first star from the next day with no name and no time, then milestones); this part asks, says the
 * fixed words and confirms. No model is used. An Orbit from before has no such page: nothing is said.
 */
import { detectLanguage } from '../matrix/BotStatusNotes';
import type { BrickSpeaker } from './BrickRunner';

export interface GoodNews {
    id: string;
    brickId: string;
    userId: string;
    matrixUserId: string;
    news: 'first_star' | 'people' | 'made' | 'trending';
    title: string;
    /** For a milestone: how many there are now. */
    count?: number;
}

export interface BrickGoodNewsApi {
    /** What is due; throws when Orbit cannot be asked (nothing is lost: it is handed out again). */
    claim(): Promise<GoodNews[]>;
    /** The news went out. Only after it did. True when Orbit kept it. */
    keepTold(id: string): Promise<boolean>;
}

const TITLE_MAX = 80;

/** One piece of Orbit's answer, kept only when it has what saying it needs. */
export function goodNewsOf(raw: unknown): GoodNews | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const one = raw as Record<string, unknown>;
    const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
    if (!text(one.id) || !text(one.brickId) || !text(one.userId) || !text(one.matrixUserId) || !text(one.title)) return null;
    if (one.news !== 'first_star' && one.news !== 'people' && one.news !== 'made' && one.news !== 'trending') return null;
    const milestone = one.news === 'people' || one.news === 'made';
    // A milestone is never under five, and never said without its number
    if (milestone && (typeof one.count !== 'number' || !Number.isInteger(one.count) || one.count < 5)) return null;
    return {
        id: one.id,
        brickId: one.brickId,
        userId: one.userId,
        matrixUserId: one.matrixUserId,
        news: one.news,
        title: one.title,
        ...(milestone ? { count: one.count as number } : {}),
    };
}

/** The words, in Arabic for work with an Arabic title and English otherwise. Nobody is named and no time is given. */
export function goodNewsText(news: Pick<GoodNews, 'news' | 'title' | 'count'>): string {
    const flat = news.title.replace(/\s+/g, ' ').trim();
    const title = flat.length > TITLE_MAX ? `${Array.from(flat).slice(0, TITLE_MAX - 1).join('')}…` : flat;
    const count = news.count ?? 0;
    if (detectLanguage(title) === 'ar') {
        // "The number of … reached N" reads right for every number, with no plural to get wrong
        const words = {
            first_star: `خبر سار: حصل «${title}» على أول نجمة.`,
            people: `خبر سار: وصل عدد من فتحوا «${title}» إلى ${count}.`,
            made: `خبر سار: وصل عدد الـ Bricks المصنوعة من قالبك «${title}» إلى ${count}.`,
            trending: `خبر سار: «${title}» ضمن «صاعد الآن» هذا الأسبوع.`,
        };
        return words[news.news];
    }
    const words = {
        first_star: `Good news: "${title}" got its first star.`,
        people: `Good news: ${count} people have opened "${title}".`,
        made: `Good news: ${count} Bricks have been made from your template "${title}".`,
        trending: `Good news: "${title}" is in Trending this week.`,
    };
    return words[news.news];
}

export const transactionIdOfNews = (id: string) => `brick-news:${id}`;

export class BrickGoodNews {
    private running = false;
    private timer: NodeJS.Timeout | undefined;
    private stopped = false;

    constructor(
        private readonly api: BrickGoodNewsApi,
        private readonly speaker: BrickSpeaker,
        private readonly log: Pick<Console, 'warn'> = console
    ) {}

    start(everyMs: number): void {
        this.stopped = false;
        const next = () => {
            if (this.stopped) return;
            this.timer = setTimeout(async () => {
                await this.tick();
                next();
            }, everyMs);
            this.timer.unref?.();
        };
        next();
    }

    stop(): void {
        this.stopped = true;
        if (this.timer) clearTimeout(this.timer);
    }

    /** One round. Never throws: news is the least urgent thing this server says. */
    async tick(): Promise<void> {
        if (this.running) return;
        this.running = true;
        try {
            for (const news of await this.api.claim()) {
                if (this.stopped) break;
                try {
                    await this.tell(news);
                } catch (error) {
                    this.log.warn(`[BrickGoodNews] Could not say news ${news.id}:`, error instanceof Error ? error.message : error);
                }
            }
        } catch (error) {
            this.log.warn('[BrickGoodNews] Could not ask Orbit for news:', error instanceof Error ? error.message : error);
        } finally {
            this.running = false;
        }
    }

    /** Confirmed only after it went out. One that can never be said is confirmed too; `unsure` is left to be handed out again. */
    private async tell(news: GoodNews): Promise<void> {
        const spoke = await this.speaker.say(news.brickId, news.matrixUserId, goodNewsText(news), transactionIdOfNews(news.id));
        if ('eventId' in spoke) {
            await this.api.keepTold(news.id);
        } else if (spoke.reason !== 'unsure') {
            this.log.warn(`[BrickGoodNews] News ${news.id} cannot be said in chat (${spoke.reason}); kept as told`);
            await this.api.keepTold(news.id);
        }
    }
}
