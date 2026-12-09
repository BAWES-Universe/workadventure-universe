/**
 * Who a bot listens to when several people are in its nearby chat (game #1220, option b).
 *
 * On its own with one person, a bot works as it always did: everything that person says is for it. With two or more
 * people in the bubble it only hears the person who is talking to it: they start with its name, they summoned it, or
 * they are inside the follow-up window right after it answered them. What anyone else says is dropped unread: no
 * transcript, no memory, no personal facts, no AI call. Everyone in the bubble still sees the bot's answer.
 *
 * Two more ways to be heard, both carried by the message and never guessed from its words: the sender picked the bot from
 * the @ list (the message lists who it mentions, anywhere in the line), or replied to one of the bot's own messages.
 * Someone else's @, a plain name later in a sentence, and people talking to each other stay unread.
 *
 * One instance per bot. `BotClient` asks it before a chat line reaches the behavior, and a voice bot asks it before
 * a spoken turn is offered back to the person as their line (see `VoiceCalls.hears`).
 */

/** How long, after the bot answers someone, they can go on without saying its name. Seconds; the default is 30. */
export const DEFAULT_FOLLOW_UP_SECONDS = 30;
/** The longest a window may be, the same limit the game applies to the number it is told. */
export const MAX_FOLLOW_UP_SECONDS = 24 * 60 * 60;

/** The follow-up window from `BOT_FOLLOW_UP_SECONDS`. 0 means the name is needed every time; anything unusable is the default. */
export function followUpSeconds(env: NodeJS.ProcessEnv = process.env): number {
    const text = env.BOT_FOLLOW_UP_SECONDS?.trim();
    if (!text || !/^\d+$/.test(text)) return DEFAULT_FOLLOW_UP_SECONDS;
    const parsed = Number.parseInt(text, 10);
    return parsed <= MAX_FOLLOW_UP_SECONDS ? parsed : DEFAULT_FOLLOW_UP_SECONDS;
}

/** Why a line was let through (or not). Only `ignored` stops it. */
export type Attention = 'alone' | 'named' | 'mentioned' | 'reply' | 'summoned' | 'follow-up' | 'ignored';

/** What the line itself says about who it is for, as its sender's game wrote it (not guessed from the words). */
export interface LineHints {
    /** The message lists this bot's own space user id among the people it mentions. */
    mentionsMe?: boolean;
    /** The message is a typed reply to one of this bot's own messages. */
    repliesToMe?: boolean;
}

/** The most lines per person kept as "was for the bot" (see `addressed`). */
/** How long a line addressed with an @ or a reply can wait for its turn and still be for the bot. */
const ADDRESSED_LINE_SECONDS = 120;
const MAX_ADDRESSED_PER_PERSON = 8;

/**
 * Words people put before a name when they call someone ("hey Nora, ...", "يا نورة"), in the languages people use with
 * bots most. Written as `plainWords` leaves them: lowercase, accents and Arabic marks dropped ("أهلا" is "اهلا", "hé" is "he").
 */
const CALLING_WORDS = [
    // English
    'hey', 'hi', 'hello', 'ok', 'okay', 'yo', 'hey there', 'hi there', 'hello there',
    // Arabic, and the same words typed in Latin letters
    'يا', 'هلا', 'هاي', 'اهلا', 'مرحبا', 'السلام عليكم', 'ya', 'hala', 'hala wallah', 'marhaba', 'ahlan', 'salam',
    // French
    'salut', 'bonjour', 'coucou', 'dis', 'he', 'eh', 'allo',
    // Spanish
    'hola', 'oye', 'oiga', 'buenas', 'ey',
];

/** Lowercase letters and numbers only, one space between words, accents dropped: "Hey, Núra!" -> "hey nura". */
function plainWords(text: string): string {
    return text
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

export class BotAttention {
    private readonly name: string;
    /** Who is in each space: people only. The caller leaves out this bot and other bots (see `personJoined`). */
    private readonly people = new Map<string, Set<number>>();
    /** When the bot last answered each person, by space. */
    private readonly answeredAt = new Map<string, Map<number, number>>();
    /** Who told the bot they are done, by space: nothing but its name (or a summon) reaches it from them until they say it. */
    private readonly closed = new Map<string, Set<number>>();
    /**
     * The last few lines each person addressed to the bot with an @ or a reply, by space. A line waiting for its turn is asked
     * again later without its hints (`stillForBot`), which takes it off the list: a line said later with the same words is a new line,
     * and is not for the bot.
     */
    private readonly addressed = new Map<string, Map<number, { text: string; at: number }[]>>();
    /** Who was already told the bot did not read a line of theirs, by space: once per person per visit. */
    private readonly explained = new Map<string, Set<number>>();
    /** Who the bot last answered in each space, and when: a line from someone else right after is easily taken for a follow-up. */
    private readonly lastAnswer = new Map<string, { userId: number; at: number }>();

    constructor(
        botName: string,
        /** Seconds a person can go on without the name after the bot answered them, until Orbit says otherwise (see `useFollowUpSeconds`). */
        private followUp: number,
        /** Whether the bot is on a summon to this person right now. The summon itself says when that ends. */
        private readonly isSummonedBy: (userId: number) => boolean = () => false,
        /** Whether the bot is answering this person right now, or has their earlier line waiting its turn. */
        private readonly isBusyWith: (userId: number) => boolean = () => false,
        private readonly now: () => number = Date.now
    ) {
        this.name = plainWords(botName);
    }

    /** Seconds a person can go on without the name after the bot answered them. */
    get followUpSeconds(): number {
        return this.followUp;
    }

    /** Orbit's follow-up window for this bot (its voice limits), which replaces the one from the environment. Anything else is ignored. */
    useFollowUpSeconds(seconds: number): void {
        if (Number.isInteger(seconds) && seconds >= 0 && seconds <= MAX_FOLLOW_UP_SECONDS) this.followUp = seconds;
    }

    // ---- who is in the bubble ----

    /** Someone is in the space. Only people: the bot does not tell people from bots by an id (ids repeat from room to room) but by who they are, so it is the caller that leaves bots out. */
    personJoined(spaceName: string, userId: number): void {
        let set = this.people.get(spaceName);
        if (!set) this.people.set(spaceName, (set = new Set()));
        set.add(userId);
    }

    personLeft(spaceName: string, userId: number): void {
        this.people.get(spaceName)?.delete(userId);
        this.answeredAt.get(spaceName)?.delete(userId);
        this.closed.get(spaceName)?.delete(userId);
        this.addressed.get(spaceName)?.delete(userId);
        this.explained.get(spaceName)?.delete(userId);
        if (this.lastAnswer.get(spaceName)?.userId === userId) this.lastAnswer.delete(spaceName);
    }

    /** The bot left the space: nobody's window carries over to the next time. */
    spaceLeft(spaceName: string): void {
        this.people.delete(spaceName);
        this.answeredAt.delete(spaceName);
        this.closed.delete(spaceName);
        this.addressed.delete(spaceName);
        this.explained.delete(spaceName);
        this.lastAnswer.delete(spaceName);
    }

    /** More than the speaker is in the bubble. The speaker counts even if their join was not seen yet. */
    private isGroup(spaceName: string, speakerId: number): boolean {
        const set = this.people.get(spaceName);
        if (!set) return false;
        for (const id of set) if (id !== speakerId) return true;
        return false;
    }

    // ---- who the bot listens to ----

    /** Whether the words begin with the bot's name, with or without a calling word or an @ before it. */
    isNamed(text: string): boolean {
        if (!this.name) return false;
        const words = plainWords(text);
        for (const prefix of ['', ...CALLING_WORDS.map((word) => `${word} `)]) {
            if (words === `${prefix}${this.name}` || words.startsWith(`${prefix}${this.name} `)) return true;
        }
        return false;
    }

    /** Decides without changing anything: asking twice about the same line gives the same answer. */
    attention(spaceName: string, speakerId: number, text: string, hints: LineHints = {}): Attention {
        if (!this.isGroup(spaceName, speakerId)) return 'alone';
        if (this.isNamed(text)) return 'named';
        // Picked from the @ list (anywhere in the line) or a typed reply to the bot's own message: as good as its name
        if (hints.mentionsMe) return 'mentioned';
        if (hints.repliesToMe) return 'reply';
        if (this.isSummonedBy(speakerId)) return 'summoned';
        // They told the bot they are done: not even the answer to an earlier line, or a line of theirs waiting, brings them back
        if (this.closed.get(spaceName)?.has(speakerId)) return 'ignored';
        // A follow-up sent while the bot is still answering is part of that conversation (it may change or add to the ask)
        if (this.isBusyWith(speakerId)) return 'follow-up';
        const last = this.answeredAt.get(spaceName)?.get(speakerId);
        if (last !== undefined && this.now() - last < this.followUp * 1000) return 'follow-up';
        return 'ignored';
    }

    /**
     * Whether what this person said is for the bot. Their name from someone who had said they were done is what brings
     * them back (asking again about the same line gives the same answer: it is already back).
     */
    hears(spaceName: string, speakerId: number, text: string, hints: LineHints = {}): boolean {
        const attention = this.attention(spaceName, speakerId, text, hints);
        if (attention === 'named' || attention === 'mentioned' || attention === 'reply') {
            this.closed.get(spaceName)?.delete(speakerId);
            if (hints.mentionsMe || hints.repliesToMe) this.rememberAddressed(spaceName, speakerId, text);
        }
        return attention !== 'ignored';
    }

    private rememberAddressed(spaceName: string, speakerId: number, text: string): void {
        let people = this.addressed.get(spaceName);
        if (!people) this.addressed.set(spaceName, (people = new Map()));
        const lines = (people.get(speakerId) ?? []).filter((line) => line.text !== text);
        lines.push({ text, at: this.now() });
        people.set(speakerId, lines.slice(-MAX_ADDRESSED_PER_PERSON));
    }

    /**
     * Whether a line that was waiting for its turn is still for the bot, asked again without the hints it came with. A line the person
     * addressed to the bot (an @ or a reply) is, once: it is then taken off the list, so the same words said later are a new line.
     * Once they said they are done, or for anything else, it is decided as a line from now (their name brings them back, as in `hears`).
     */
    stillForBot(spaceName: string, speakerId: number, text: string): boolean {
        // "Done" comes first: after they said they were done, a waiting line is for the bot only if it says the name, as any line
        if (this.closed.get(spaceName)?.has(speakerId)) return this.hears(spaceName, speakerId, text);
        const people = this.addressed.get(spaceName);
        const lines = people?.get(speakerId);
        const at = lines?.findIndex((line) => line.text === text && this.now() - line.at < ADDRESSED_LINE_SECONDS * 1000) ?? -1;
        if (people && lines && at >= 0) {
            people.set(speakerId, lines.filter((_, index) => index !== at));
            return true;
        }
        return this.hears(spaceName, speakerId, text);
    }

    /**
     * Whether to tell this person, once, that the bot did not read the line they just sent (call it for a line `hears` turned away):
     * only where it is easy to think the bot should have, which is the bot's name later in the sentence, or a line right after the
     * bot answered someone else. Once per person per visit, and never for a line the bot is working on or that is not words.
     */
    shouldExplain(spaceName: string, speakerId: number, text: string): boolean {
        if (!this.isGroup(spaceName, speakerId) || !text.trim()) return false;
        if (this.explained.get(spaceName)?.has(speakerId)) return false;
        if (this.attention(spaceName, speakerId, text) !== 'ignored') return false;
        const last = this.lastAnswer.get(spaceName);
        const rightAfterOthers = last !== undefined && last.userId !== speakerId && this.now() - last.at < this.followUp * 1000;
        if (!this.namesLater(text) && !rightAfterOthers) return false;
        let set = this.explained.get(spaceName);
        if (!set) this.explained.set(spaceName, (set = new Set()));
        set.add(speakerId);
        return true;
    }

    /** Whether the bot's name is a whole word somewhere in the line (the start is `isNamed`'s). */
    private namesLater(text: string): boolean {
        if (!this.name) return false;
        return ` ${plainWords(text)} `.includes(` ${this.name} `);
    }

    /**
     * Whether a voice note is for the bot, which decides if its clip is ever fetched and sent to a hearing provider. On its own with
     * one person, every note is for it. With others in the bubble only a note that replies to the bot's own message is (as good as its
     * name: it brings back someone who said they were done), or one from the person the bot is summoned to. A follow-up window never
     * is: it was made for typed lines and speech the person chose to send, and a note in a group can be meant for anyone.
     */
    noteIsForBot(spaceName: string, speakerId: number, repliesToBot: boolean): boolean {
        if (!this.isGroup(spaceName, speakerId)) return true;
        if (repliesToBot) {
            this.closed.get(spaceName)?.delete(speakerId);
            return true;
        }
        return this.isSummonedBy(speakerId);
    }

    /** Whether this person shares the bubble with at least one other person (#1670: only then does a window exist to end). */
    inGroup(spaceName: string, speakerId: number): boolean {
        return this.isGroup(spaceName, speakerId);
    }

    /**
     * The person told the bot they are done talking with it (#1670): their window is over at once, and they need the
     * name again. Nobody else's window is touched, and a summon is not ended by it (see `endable`). It stays over until
     * they say the name: an answer still on its way to them (a line said while the bot was thinking about "stop") does
     * not open a window again, so their talk with others around is not taken for the bot's.
     */
    ended(spaceName: string, speakerId: number): void {
        this.answeredAt.get(spaceName)?.delete(speakerId);
        let set = this.closed.get(spaceName);
        if (!set) this.closed.set(spaceName, (set = new Set()));
        set.add(speakerId);
    }

    /** Whether "stop" from this person can end something: others are here and the bot is not on a summon to them. */
    endable(spaceName: string, speakerId: number): boolean {
        return this.isGroup(spaceName, speakerId) && !this.isSummonedBy(speakerId);
    }

    /**
     * The person asked the bot to keep listening to them in their group, and it now does (round 8): the tap counts as saying its name, so one
     * fresh follow-up window opens and they just answer. It also brings back someone who had said they were done, as the name does.
     */
    listenGranted(spaceName: string, speakerId: number): void {
        this.closed.get(spaceName)?.delete(speakerId);
        let answers = this.answeredAt.get(spaceName);
        if (!answers) this.answeredAt.set(spaceName, (answers = new Map()));
        answers.set(speakerId, this.now());
    }

    /** The bot has answered this person: they can go on without its name for the follow-up window (not after they said they are done: see `ended`). */
    answered(spaceName: string, speakerId: number): void {
        this.lastAnswer.set(spaceName, { userId: speakerId, at: this.now() });
        if (this.closed.get(spaceName)?.has(speakerId)) return;
        let answers = this.answeredAt.get(spaceName);
        if (!answers) this.answeredAt.set(spaceName, (answers = new Map()));
        answers.set(speakerId, this.now());
    }
}
