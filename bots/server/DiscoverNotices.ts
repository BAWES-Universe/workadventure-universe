import type { SaidNotices } from './ReportDelivery';

/**
 * The one message a maker's Brick sends when a check said no to a page (Share panel board 5A): fixed words, no model.
 * Orbit says whom to tell and about what (api/bricks/discover/notices); it is said only in that person's private chat
 * with that Brick. The game draws the words in the reader's language with "Fix it" or "Remove it" and "See why".
 */

export const DISCOVER_NOTICE_KEY = 'universe.discover_notice';

/** What the game reads on the message. */
export interface DiscoverNoticeField {
    v: 1;
    artifact: string;
    version: number;
    reason: DiscoverNoticeReason;
    title: string;
}

export interface OfferedNotice {
    key: string;
    botId: string;
    address: string;
    /** The private chat the page was made in; absent when it was not made in one. */
    room?: string;
    artifactId: string;
    version: number;
    reason: string;
    title: string;
}

export interface NoticeExtra {
    room?: string;
    discover: DiscoverNoticeField;
    /** What the Brick remembers it said: the words, and which page they are about. */
    kept: string;
}

export type NoticeSaid = { ok: boolean; reason?: string };

const CAUSES = {
    policy_scam: ['It looks like a scam.', 'يبدو أنه احتيال.'],
    policy_hate: ['It has hateful content.', 'فيه محتوى كراهية.'],
    policy_violence: ['It shows graphic violence.', 'فيه مشاهد عنف صادمة.'],
    policy_sexual: ['It has sexual content.', 'فيه محتوى جنسي.'],
    policy: ['It doesn’t fit the Discover rules.', 'لا يتوافق مع قواعد «اكتشف».'],
    secret_found: [
        'It may contain a password or key, and anyone with the link could find it.',
        'قد يحتوي على كلمة مرور أو مفتاح، ويمكن لأي شخص لديه الرابط أن يجده.',
    ],
} as const;

export type DiscoverNoticeReason = keyof typeof CAUSES;

const isReason = (reason: string): reason is DiscoverNoticeReason => Object.prototype.hasOwnProperty.call(CAUSES, reason);

/** A name fit to stand inside a sentence: one short line. */
const isTitle = (title: unknown): title is string => typeof title === 'string' && /^[^\p{Cc}\u2028\u2029]{1,200}$/u.test(title);

/** The plain words, for any other chat app and for what is shown before the game draws its own. */
export function discoverNoticeWords(title: string, reason: DiscoverNoticeReason): string {
    const [en, ar] = CAUSES[reason];
    return `${title} isn’t on Discover. ${en}\n«${title}» ليس في «اكتشف». ${ar}`;
}

/** What goes in the Brick's memory of the chat, so that "Fix it" is understood. */
export function keptDiscoverNotice(title: string, reason: DiscoverNoticeReason, artifactId: string): string {
    return (
        `${title} isn’t on Discover. ${CAUSES[reason][0]}\n` +
        `[About artifact ${artifactId}. If they ask you to fix this or remove it, change that artifact. Never publish it: ` +
        'tell them to try it before they publish, and that when they publish, Discover checks it by itself.]'
    );
}

/** Takes one waiting notice from Orbit and says it. Orbit offers it again until it is told it was dealt with. */
export async function deliverDiscoverNotice(
    orbit: (body: { action: 'claim' } | { action: 'done'; key: string }) => Promise<{ notice?: OfferedNotice | null }>,
    say: (botId: string, address: string, text: string, key: string, extra: NoticeExtra) => Promise<NoticeSaid>,
    said: SaidNotices
): Promise<void> {
    // An Orbit from before this has no such address: nothing is said
    const notice = await orbit({ action: 'claim' })
        .then((answer) => answer.notice)
        .catch(() => undefined);
    if (!notice || !/^[0-9a-f]{64}$/.test(notice.key)) return;
    // One that cannot be put into words is dealt with, or it would be offered for ever
    if (!isReason(notice.reason) || !isTitle(notice.title)) {
        await orbit({ action: 'done', key: notice.key }).catch(() => undefined);
        return;
    }
    const { key, botId, address, room, artifactId, version, reason, title } = notice;
    let done = await said.has(key).catch(() => false);
    if (!done) {
        const extra: NoticeExtra = {
            discover: { v: 1, artifact: artifactId, version, reason, title },
            kept: keptDiscoverNotice(title, reason, artifactId),
        };
        const words = discoverNoticeWords(title, reason);
        const tell = (inRoom?: string) =>
            say(botId, address, words, key, { ...extra, ...(inRoom ? { room: inRoom } : {}) }).catch(
                (): NoticeSaid => ({ ok: false, reason: 'unsure' })
            );
        let answer = await tell(room);
        // The chat it was made in is gone (cleared): their private chat with this Brick now, if there is one
        if (!answer.ok && room && answer.reason === 'origin_gone') answer = await tell();
        // Could not tell just now: Orbit offers it again
        if (!answer.ok && answer.reason === 'unsure') return;
        // Said, or there is no private chat to say it in (the Share panel says it anyway)
        if (answer.ok) await said.add(key);
        done = true;
    }
    if (done) await orbit({ action: 'done', key }).catch(() => undefined);
}
