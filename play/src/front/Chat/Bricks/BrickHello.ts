import type { TranslationFunctions } from "../../../i18n/i18n-types";
import type { BotAsk } from "../Bots/BotAsk";
import { STARTER_IDEAS, type AppOffer, type BrickOffer, type ComputerTimeOut } from "./Brick";

/**
 * The fixed words of a person's own Brick (game #1995): its hello, the ways to start under it, and the ideas under its
 * "what I can do" answer. The game shows them itself, so they cost nothing and nothing is sent until the person taps
 * or writes. They list only what a Brick can do today; more arrive with the issues that build them. A Brick can keep a reminder,
 * a briefing, a watch or a goal for its owner (#2002), so the hello and the ideas say so.
 */

/**
 * The hello, shown as the Brick's first words while its chat is empty, and as the line under its name in Chats. A Brick
 * that was made with its own first words (#1996) says those.
 */
export function brickHello(
    brickName: string,
    ll: TranslationFunctions,
    personName?: string | null,
    ownHello?: string | null
): string {
    if (ownHello?.trim()) return ownHello.trim();
    const name = personName?.trim();
    return name ? ll.chat.brick.hello({ name, brick: brickName }) : ll.chat.brick.helloNoName({ brick: brickName });
}

/** A card the game makes itself never runs out and is never edited by the bot server. */
export function ownCard(id: string, title: string, choices: { id: string; label: string; line: string }[]): BotAsk {
    return {
        id,
        revision: 0,
        title,
        lines: [],
        options: [],
        question: { choices, multiple: false },
        expiresAt: Number.MAX_SAFE_INTEGER,
        waitMinutes: 0,
    };
}

export const BRICK_STARTERS_CARD = "brick.starters";
/** The starter that asks the Brick for another Brick (#1996): sent as the person's own words. */
export const STARTER_MAKE = "make";
/** The starter that opens the Apps page (#2001). Nothing is sent: the page opens. */
export const STARTER_APPS = "apps";
/** The starter that gives the Brick a goal (#2002): sent as the person's own words, and the Brick asks what the goal is. */
export const STARTER_GOAL = "goal";
export const BRICK_IDEAS_CARD = "brick.ideas";

/** The ways to start under the hello, on the question card. Only starters that work today. */
export function brickStartersCard(ll: TranslationFunctions): BotAsk {
    return ownCard(BRICK_STARTERS_CARD, ll.chat.brick.startTitle(), [
        { id: STARTER_IDEAS, label: ll.chat.brick.seeWhatICanDo(), line: ll.chat.brick.seeWhatICanDoLine() },
        { id: STARTER_APPS, label: ll.chat.brick.connectMyApps(), line: ll.chat.brick.connectMyAppsLine() },
        { id: STARTER_GOAL, label: ll.chat.brick.giveGoal(), line: ll.chat.brick.giveGoalLine() },
        { id: STARTER_MAKE, label: ll.chat.brick.makeAnother(), line: ll.chat.brick.makeAnotherLine() },
    ]);
}

export const BRICK_OFFER_CARD = "brick.offer";
export const OFFER_MAKE = "make";
export const OFFER_NOT_NOW = "not_now";

/** A Brick's suggestion on the question card (#1996): make the Brick it describes, or not now. */
export function brickOfferCard(offer: BrickOffer, ll: TranslationFunctions): BotAsk {
    return ownCard(BRICK_OFFER_CARD, offer.ask, [
        { id: OFFER_MAKE, label: ll.chat.brick.offerMake({ name: offer.name }), line: offer.line },
        { id: OFFER_NOT_NOW, label: ll.chat.brick.offerNotNow(), line: ll.chat.brick.offerNotNowLine() },
    ]);
}

export const BRICK_APP_CARD = "brick.app";
export const APP_CONNECT = "connect";
export const APP_OTHER = "other";
export const APP_NOT_NOW = "not_now";

/**
 * A Brick's offer to connect an App (#2001) on the question card: "Connect your calendar?" with the App's own sign-in, a
 * second choice when the kind of App has others, and "Not now". One they asked for by name is "Connect Notion?" with two.
 * An App they already connected is "Let it use", never a second sign-in.
 */
export function brickAppCard(offer: AppOffer, ll: TranslationFunctions): BotAsk {
    const text = ll.chat.brick.appCard;
    const choices: { id: string; label: string; line: string }[] = [
        offer.state === "connected"
            ? { id: APP_CONNECT, label: text.letUse({ name: offer.name }), line: text.letUseLine() }
            : {
                  id: APP_CONNECT,
                  label: text.connect({ name: offer.name }),
                  line: text.connectLine({ name: offer.name }),
              },
    ];
    if (offer.other && !offer.asked) {
        choices.push({ id: APP_OTHER, label: offer.other.label, line: offer.other.line });
    }
    choices.push({
        id: APP_NOT_NOW,
        label: text.notNow(),
        line: offer.asked ? text.notNowAsked() : text.notNowOffered(),
    });
    return ownCard(BRICK_APP_CARD, offer.ask || text.askByName({ name: offer.name }), choices);
}

export const BRICK_NEW_JOB_CARD = "brick.new_job";
export const NEW_JOB_START = "start";
/** "Not now" on the card that asks before a paid start: nothing is sent, the card closes. */
export const NEW_JOB_NOT_NOW = "not_now";

/**
 * The one button under a Brick's answer that Orbit would not carry a job on (GPT's sixth answer, finding 6): starting it
 * afresh. Why it cannot carry on is in the answer's own words, so the card only offers the next step.
 *
 * With `ask` (the Brick has a job on record and did not start this one) it is the question that comes BEFORE a paid start, with "Not now" beside the start: the start's line says when it starts
 * ("Starts when “…” ends" while a job runs), and "Not now" says nothing new starts.
 */
export function brickNewJobCard(
    job: { title: string; ask?: boolean; running?: string },
    ll: TranslationFunctions
): BotAsk {
    const text = ll.chat.brick.newJobCard;
    if (!job.ask) {
        return ownCard(BRICK_NEW_JOB_CARD, text.ask({ title: job.title }), [
            { id: NEW_JOB_START, label: text.start(), line: text.startLine() },
        ]);
    }
    return ownCard(BRICK_NEW_JOB_CARD, text.ask({ title: job.title }), [
        {
            id: NEW_JOB_START,
            label: text.start(),
            line: job.running ? text.startsWhen({ running: job.running }) : text.startLine(),
        },
        { id: NEW_JOB_NOT_NOW, label: text.notNow(), line: text.notNowLine() },
    ]);
}

/**
 * What a tap on the new-job card does: "start" sends the person's words for that job; "close" (Not now, only on the card that asks first) sends NOTHING and starts nothing; any other
 * choice, or Not now on a card that has no such button, does nothing.
 */
export function newJobTap(
    job: { ask?: boolean } | undefined,
    choice: string | undefined
): "start" | "close" | undefined {
    if (!job) return undefined;
    if (choice === NEW_JOB_START) return "start";
    return job.ask && choice === NEW_JOB_NOT_NOW ? "close" : undefined;
}

export const BRICK_COMPUTER_TIME_CARD = "brick.computer_time";
export const COMPUTER_TIME_ASK = "ask";
export const COMPUTER_TIME_WAIT = "wait";

/**
 * The morning the reminder is set for, as people say it ("1 Dec"): the first 9:00 on their clock at or after the renewal, which
 * is the day after when it renews later than that where they are. The bot server sets it the same way.
 */
export function reminderDay(renewsAt: string, locale?: string, timeZone?: string): string {
    const renews = new Date(renewsAt);
    const clock = new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone,
    }).format(renews);
    const day = clock > "09:00" ? new Date(renews.getTime() + 24 * 60 * 60 * 1000) : renews;
    return day.toLocaleDateString(locale?.toLowerCase().startsWith("en") ? "en-GB" : locale, {
        day: "numeric",
        month: "short",
        timeZone,
    });
}

/** Calls `passed` once the computer time has renewed, however far off that is. Returns what stops the wait. */
export function whenRenewed(renewsAt: string, passed: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
        const left = Date.parse(renewsAt) - Date.now();
        // A browser takes no longer wait than about 24 days at once
        if (left > 0) timer = setTimeout(wait, Math.min(left, 2 ** 31 - 1));
        else passed();
    };
    wait();
    return () => clearTimeout(timer);
}

/**
 * This month's computer time is used up: ask the Universe team for more, or wait until it renews and be reminded that
 * morning. Each line says whether the job starts again by itself.
 */
export function computerTimeCard(offer: ComputerTimeOut, ll: TranslationFunctions, locale?: string): BotAsk {
    const text = ll.chat.brick.computerTime;
    return ownCard(BRICK_COMPUTER_TIME_CARD, text.title(), [
        { id: COMPUTER_TIME_ASK, label: text.ask(), line: offer.resumes ? text.askResumes() : text.askLine() },
        {
            id: COMPUTER_TIME_WAIT,
            label: text.wait({ date: reminderDay(offer.renewsAt, locale) }),
            line: offer.resumes ? text.waitResumes() : text.waitLine(),
        },
    ]);
}

export const BRICK_IDEAS = ["brief", "watch", "goal", "write", "web", "file", "think"] as const;
export type BrickIdea = (typeof BRICK_IDEAS)[number];

/** The ideas under the Brick's "what I can do" answer, in its own voice. */
export function brickIdeasCard(ll: TranslationFunctions): BotAsk {
    const ideas = ll.chat.brick.ideas;
    return ownCard(BRICK_IDEAS_CARD, ll.chat.brick.ideasTitle(), [
        { id: "brief", label: ideas.brief(), line: ideas.briefLine() },
        { id: "watch", label: ideas.watch(), line: ideas.watchLine() },
        { id: "goal", label: ideas.goal(), line: ideas.goalLine() },
        { id: "write", label: ideas.write(), line: ideas.writeLine() },
        { id: "web", label: ideas.web(), line: ideas.webLine() },
        { id: "file", label: ideas.file(), line: ideas.fileLine() },
        { id: "think", label: ideas.think(), line: ideas.thinkLine() },
    ]);
}

/** What a tap on an idea sends, in the person's words; undefined for anything that is not an idea. */
export function brickIdeaWords(idea: string, ll: TranslationFunctions): string | undefined {
    const ideas = ll.chat.brick.ideas;
    switch (idea) {
        case "brief":
            return ideas.briefAsk();
        case "watch":
            return ideas.watchAsk();
        case "goal":
            return ideas.goalAsk();
        case "write":
            return ideas.writeAsk();
        case "web":
            return ideas.webAsk();
        case "file":
            return ideas.fileAsk();
        case "think":
            return ideas.thinkAsk();
        default:
            return undefined;
    }
}
