import { brickUsageWords, type usageRowWords } from "../../../i18n/brickUsage";
import { shortDay } from "./Brick";
import {
    availableLabel,
    availableText,
    fullAgainWhen,
    moneyLeft,
    moneyUsedUp,
    renewsWhen,
    type ChatUsage,
    type MyUsage,
    type CreditCategory,
    type ComputerUsage,
    type Money,
} from "./Usage";

// The Usage page and the chat card must agree, including when the answer is from an older Orbit.
type Words = ReturnType<typeof usageRowWords>;
export interface UsageRow {
    title: string;
    hint?: string;
    left: number | null;
}

export function chatRow(chat: ChatUsage, text: Words, locale?: string): UsageRow {
    if (chat.unavailable) return { title: text.unavailable(), left: null };
    const { replies, extra } = chat;
    if (!replies) {
        return {
            title: text[chat.words](),
            hint: chat.fullAgainAt ? text.fullAgain({ when: fullAgainWhen(chat.fullAgainAt, locale) }) : undefined,
            left: chat.left,
        };
    }
    const day = extra?.until ? shortDay(extra.until, locale) : "";
    if (extra?.noLimit) {
        return { title: day ? text.noPersonalLimit({ day }) : text.noPersonalLimitNoDay(), left: 1 };
    }
    const title = !replies.running
        ? text.repliesIdle({ count: replies.total })
        : replies.available === 0
        ? text.repliesNone()
        : replies.total === 1
        ? text.repliesOfOne({ available: replies.available })
        : text.repliesOf({ available: replies.available, total: replies.total });
    const parts: string[] = [];
    if (!replies.running) {
        parts.push(replies.windowHours ? text.windowStartsHours({ hours: replies.windowHours }) : text.windowStarts());
    } else if (chat.fullAgainAt) {
        parts.push(text.repliesResets({ when: fullAgainWhen(chat.fullAgainAt, locale) }));
    }
    if (replies.inProgress > 0) parts.push(text.repliesInProgress({ count: replies.inProgress }));
    if (extra?.multiplier && day) {
        parts.push(
            extra.multiplier === 2 ? text.extraTwice({ day }) : text.extraTimes({ times: extra.multiplier, day })
        );
    }
    return { title, hint: parts.length ? parts.join(" · ") : undefined, left: chat.left };
}

const computerStatus = (computer: ComputerUsage, text: Words) =>
    computer.words === "out"
        ? text.computerOut()
        : computer.words === "low"
        ? text.computerLow()
        : computer.words === "half"
        ? text.computerHalf()
        : text.computerPlenty();

export function computerRow(computer: ComputerUsage, text: Words, locale?: string): UsageRow {
    if (computer.money) return creditRow(computer.money, text, locale);
    return {
        title: computerStatus(computer, text),
        hint: text.startsAgain({ day: shortDay(computer.startsAgainAt, locale) }),
        left: computer.left,
    };
}

export function creditRow(money: Money, text: Words, locale?: string): UsageRow {
    if (money.unavailable) return { title: text.unavailable(), left: null };
    // The Usage page's existing cent in millionths of a dollar.
    const CENT_MICROS = 10_000;
    const oneOff = money.kind === "oneoff";
    const usedUp = moneyUsedUp(money);
    const available = availableLabel(money.availableMicros, locale, text.lessThanCent());
    const total = availableText(money.totalMicros, locale);
    const title =
        usedUp && oneOff
            ? text.startingCreditUsedUp({ total })
            : oneOff
            ? text.startingCredit({ available, total })
            : text.creditOfTotal({ available, total });
    const renew = renewsWhen(money.renewsAt, locale);
    const hint = [
        oneOff
            ? usedUp
                ? text.oneTimeCreditUsedUp()
                : text.oneTimeCredit()
            : renew
            ? text.renews(renew)
            : text.renewsNoTime(),
        money.spentMicros !== undefined && money.heldMicros !== undefined
            ? brickUsageWords(locale).split(
                  availableLabel(money.spentMicros, locale, text.lessThanCent()),
                  availableLabel(money.heldMicros, locale, text.lessThanCent())
              )
            : money.inProgressMicros <= 0
            ? ""
            : money.inProgressMicros < CENT_MICROS
            ? text.inProgressTiny()
            : text.inProgress({ amount: availableText(money.inProgressMicros, locale) }),
    ]
        .filter(Boolean)
        .join(" · ");
    return { title, hint, left: moneyLeft(money) };
}

/** One secondary action. Computer is on the card, so it gets priority when both categories are exhausted. */
export function askCategory(usage: MyUsage | undefined): CreditCategory | undefined {
    const computer = usage?.computer;
    if (computer?.canAskForMore && !computer.asked && !computer.money?.unavailable) return "computer";
    const apps = usage?.apps;
    return apps?.canAskForMore && !apps.asked && !apps.unavailable ? "apps" : undefined;
}

export interface CardRow extends UsageRow {
    label: string;
    count?: string;
}

/** Status words come from Orbit, counts and dates use the same formatting as the page. */
export function cardRows(usage: MyUsage, text: Words, locale?: string): CardRow[] {
    const { chat, computer } = usage;
    const ai = chatRow(chat, text, locale);
    const rows: CardRow[] = [
        chat.replies && !chat.extra?.noLimit && !chat.unavailable
            ? { ...ai, label: text.universeAi(), title: text[chat.words](), count: ai.title }
            : { ...ai, label: text.universeAi() },
    ];
    if (computer) {
        const row = computerRow(computer, text, locale);
        rows.push(
            computer.money?.kind === "monthly" && !computer.money.unavailable
                ? { ...row, label: text.computer(), title: computerStatus(computer, text), count: row.title }
                : { ...row, label: text.computer() }
        );
    }
    return rows;
}
