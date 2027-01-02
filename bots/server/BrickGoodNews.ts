/**
 * Good news about a person's own work on Discover, said by their Brick in their own chat (31 Dec 2026). Orbit holds every rule
 * (at most one a week, the first star from the next day with no name and no time, then milestones, at the person's noon); this part asks, says the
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
    /** The milestone reached: 5, 25 or 100. */
    count?: number;
    /** For people: how many of them made their own copy, from five up to the milestone. */
    copies?: number;
    /** For people, on work from before counting began: when it began. */
    since?: string;
    /** The person's time zone, when known, to write `since` as their date. */
    timeZone?: string;
}

export interface BrickGoodNewsApi {
    /** What is due; throws when Orbit cannot be asked (nothing is lost: it is handed out again). */
    claim(): Promise<GoodNews[]>;
    /** The news went out. Only after it did. True when Orbit kept it. */
    keepTold(id: string): Promise<boolean>;
}

const TITLE_MAX = 80;

const fromFive = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 5;

/** One piece of Orbit's answer, kept only when it has what saying it needs. */
export function goodNewsOf(raw: unknown): GoodNews | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const one = raw as Record<string, unknown>;
    const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
    if (!text(one.id) || !text(one.brickId) || !text(one.userId) || !text(one.matrixUserId) || !text(one.title)) return null;
    if (one.news !== 'first_star' && one.news !== 'people' && one.news !== 'made' && one.news !== 'trending') return null;
    const milestone = one.news === 'people' || one.news === 'made';
    // A milestone is never under five, and never said without its number
    if (milestone && !fromFive(one.count)) return null;
    const people = one.news === 'people';
    return {
        id: one.id,
        brickId: one.brickId,
        userId: one.userId,
        matrixUserId: one.matrixUserId,
        news: one.news,
        title: one.title,
        ...(milestone ? { count: one.count as number } : {}),
        ...(people && fromFive(one.copies) && one.copies <= (one.count as number) ? { copies: one.copies } : {}),
        ...(people && text(one.since) && !Number.isNaN(Date.parse(one.since)) ? { since: one.since } : {}),
        ...(text(one.timeZone) ? { timeZone: one.timeZone } : {}),
    };
}

/** "Dec 31" as the person's clock reads it; UTC when their time zone is unknown or not one this machine knows. */
function dayOf(since: string, locale: string, timeZone: string | undefined): string {
    const write = (zone: string) => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: zone }).format(new Date(since));
    try {
        return write(timeZone ?? 'UTC');
    } catch {
        return write('UTC');
    }
}

/** The words, in Arabic for work with an Arabic title and English otherwise. Nobody is named and no time is given. */
export function goodNewsText(news: Pick<GoodNews, 'news' | 'title' | 'count' | 'copies' | 'since' | 'timeZone'>): string {
    const flat = news.title.replace(/\s+/g, ' ').trim();
    // Counted and cut as whole characters, so a title of emoji is not cut early
    const letters = Array.from(flat);
    const title = letters.length > TITLE_MAX ? `${letters.slice(0, TITLE_MAX - 1).join('')}…` : flat;
    if (detectLanguage(title) === 'ar') {
        const number = (value: number | undefined) => new Intl.NumberFormat('ar-u-nu-arab').format(value ?? 0);
        const since = news.since ? ` منذ ${dayOf(news.since, 'ar-u-ca-gregory-nu-arab', news.timeZone)}` : '';
        // "The number of … reached N" reads right for every number, with no plural to get wrong
        const words = {
            first_star: () => `حصل «${title}» على نجمته الأولى.`,
            people: () => `وصل عدد من فتحوا «${title}» إلى ${number(news.count)}${since}.${news.copies ? ` وصنع ${number(news.copies)} منهم نسخة خاصة بهم.` : ''}`,
            made: () => `وصل عدد «البريكات» المصنوعة من قالبك «${title}» إلى ${number(news.count)}.`,
            trending: () => `«${title}» ضمن «صاعد الآن» هذا الأسبوع.`,
        };
        return words[news.news]();
    }
    const since = news.since ? ` since ${dayOf(news.since, 'en-US', news.timeZone)}` : '';
    const words = {
        first_star: () => `"${title}" just got its first star.`,
        people: () => `"${title}" just reached ${news.count} people${since}.${news.copies ? ` ${news.copies} of them made their own copy.` : ''}`,
        made: () => `Your template "${title}" just reached ${news.count} Bricks.`,
        trending: () => `"${title}" is in Trending this week.`,
    };
    return words[news.news]();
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
