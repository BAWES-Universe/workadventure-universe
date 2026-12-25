import { botIdFromChatId } from "../../Bots/BotChatStatus";
import type { TranslationFunctions } from "../../../../i18n/i18n-types";
import { dayOf } from "./Apps";

/**
 * Two ways into one App: the person's own sign-in and quick connect (approved pictures q-chat and q-page). The Brick says which
 * it would use and why, a card under its words lets the person tap it, and the App's page shows both.
 */
export const APP_ROUTE_KEY = "universe.app_route";

export type RouteSignIn = "quick" | "signIn" | "key" | "link";
export type RouteAbility = "reads" | "adds" | "changes";

/** The card a Brick's message carries: the way it suggests. */
export interface AppRoute {
    appName: string;
    serverId: string;
    connectionId: string;
    signIn: RouteSignIn;
    signedInAt: string | null;
    can: RouteAbility[];
}

/** One way into an App, as Orbit lists them for the Brick's owner. */
export interface RouteChoice {
    serverId: string;
    signIn: RouteSignIn;
    /** Ways into the same App share one. */
    group: string;
    selected: boolean;
    picked: boolean;
    best: boolean;
    canChoose: boolean;
    issue: string | null;
    can: RouteAbility[];
    signedInAt: string | null;
}

export interface RouteChoices {
    revision: string;
    choices: RouteChoice[];
}

const SIGN_INS: readonly string[] = ["quick", "signIn", "key", "link"];
const ABILITIES: readonly string[] = ["reads", "adds", "changes"];

const isId = (value: unknown): value is string => typeof value === "string" && /^[\w-]{1,64}$/.test(value);
const abilitiesOf = (value: unknown): RouteAbility[] =>
    Array.isArray(value) ? value.filter((one): one is RouteAbility => ABILITIES.includes(one as string)) : [];
const dateOf = (value: unknown): string | null =>
    typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;

/** The card a bot's message carries; undefined for anyone else's message or one that lacks a part. */
export function readAppRoute(
    sender: string | null | undefined,
    content: Record<string, unknown>
): AppRoute | undefined {
    const card = content[APP_ROUTE_KEY];
    if (botIdFromChatId(sender) === undefined || content.msgtype !== "m.text") return undefined;
    if (!card || typeof card !== "object") return undefined;
    const { appName, serverId, connectionId, signIn, signedInAt, can } = card as Record<string, unknown>;
    if (typeof appName !== "string" || !appName.trim() || !isId(serverId) || !isId(connectionId)) return undefined;
    if (typeof signIn !== "string" || !SIGN_INS.includes(signIn)) return undefined;
    return {
        appName: appName.trim().slice(0, 60),
        serverId,
        connectionId,
        signIn: signIn as RouteSignIn,
        signedInAt: dateOf(signedInAt),
        can: abilitiesOf(can),
    };
}

/** Orbit's answer to "which ways does this Brick have"; undefined when it is not one. */
export function parseRouteChoices(answer: unknown): RouteChoices | undefined {
    if (!answer || typeof answer !== "object") return undefined;
    const { revision, choices } = answer as Record<string, unknown>;
    if (typeof revision !== "string" || !Array.isArray(choices)) return undefined;
    return {
        revision,
        choices: choices.flatMap((entry): RouteChoice[] => {
            if (!entry || typeof entry !== "object") return [];
            const one = entry as Record<string, unknown>;
            if (!isId(one.serverId) || typeof one.group !== "string") return [];
            if (typeof one.signIn !== "string" || !SIGN_INS.includes(one.signIn)) return [];
            return [
                {
                    serverId: one.serverId,
                    signIn: one.signIn as RouteSignIn,
                    group: one.group,
                    selected: one.selected === true,
                    picked: one.picked === true,
                    best: one.best === true,
                    canChoose: one.canChoose === true,
                    issue: typeof one.issue === "string" ? one.issue : null,
                    can: abilitiesOf(one.can),
                    signedInAt: dateOf(one.signedInAt),
                },
            ];
        }),
    };
}

/** The ways into the same App as this grant, when there are two or more. */
export function waysInto(all: RouteChoices | undefined, serverId: string | undefined): RouteChoice[] {
    const group = all?.choices.find((one) => one.serverId === serverId)?.group;
    const ways = group === undefined ? [] : all?.choices.filter((one) => one.group === group) ?? [];
    return ways.length > 1 ? ways : [];
}

/** The one marked: what is in use, unless several are and the person has not picked. */
export function chosenWay(ways: RouteChoice[]): RouteChoice | undefined {
    const inUse = ways.filter((one) => one.selected);
    return inUse.length === 1 ? inUse[0] : undefined;
}

function listOf(words: string[], locale: string | undefined): string {
    const where = locale?.toLowerCase().startsWith("en") ? "en-GB" : locale;
    return new Intl.ListFormat(where, { style: "long", type: "conjunction" }).format(words);
}

/** "Reads only", "Reads, adds and changes"; empty when it is not known. */
export function doesLine(can: RouteAbility[], ll: TranslationFunctions, locale: string | undefined): string {
    const text = ll.chat.brick.appRoute;
    if (can.length === 0) return "";
    if (can.length === 1 && can[0] === "reads") return text.readsOnly();
    const words = { reads: text.reads(), adds: text.adds(), changes: text.changes() };
    const line = listOf(
        can.map((one) => words[one]),
        locale
    );
    return line.charAt(0).toLocaleUpperCase(locale) + line.slice(1);
}

/** "Signed in 22 Dec" for the person's own sign-in, "Added 4 Dec" otherwise. */
export function sinceLine(
    way: { signIn: RouteSignIn; signedInAt: string | null },
    ll: TranslationFunctions,
    locale: string | undefined
): string {
    const day = dayOf(way.signedInAt, locale);
    if (!day) return "";
    const text = ll.chat.brick.appRoute;
    return way.signIn === "signIn" ? text.signedIn({ day }) : text.added({ day });
}

export function wayName(signIn: RouteSignIn, ll: TranslationFunctions): string {
    const text = ll.chat.brick.appRoute;
    if (signIn === "quick") return text.quick();
    if (signIn === "key") return text.yourKey();
    return signIn === "link" ? text.yourConnection() : text.yourSignIn();
}

/** The card's title and the line under it: "Your Linear" / "Signed in 22 Dec. Can read and add." */
export function routeCardWords(
    card: AppRoute,
    ll: TranslationFunctions,
    locale: string | undefined
): { title: string; line: string } {
    const text = ll.chat.brick.appRoute;
    const name = card.appName;
    const words = { reads: text.read(), adds: text.add(), changes: text.change() };
    const can = card.can.length
        ? text.can({
              list: listOf(
                  card.can.map((one) => words[one]),
                  locale
              ),
          })
        : "";
    const since = sinceLine(card, ll, locale);
    return {
        title: card.signIn === "quick" ? text.cardQuick({ name }) : text.cardYours({ name }),
        line: [since ? since + "." : "", can].filter(Boolean).join(" "),
    };
}

/** What the person's tap says in the chat, so the Brick carries on. */
export function pickedWords(card: AppRoute, ll: TranslationFunctions): string {
    const text = ll.chat.brick.appRoute;
    const name = card.appName;
    if (card.signIn === "quick") return text.useQuick({ name });
    if (card.signIn === "key") return text.useMyKey({ name });
    return card.signIn === "link" ? text.useMyConnection({ name }) : text.useMySignIn({ name });
}

export interface PickSteps {
    read: (botId: string) => Promise<unknown>;
    pick: (botId: string, serverId: string, revision: string) => Promise<unknown>;
}

/** Keeps the person's pick. "gone": that way is no longer there or cannot be picked. "failed": Orbit did not take it. */
export async function pickWay(botId: string, serverId: string, steps: PickSteps): Promise<"done" | "gone" | "failed"> {
    try {
        const all = parseRouteChoices(await steps.read(botId));
        if (!all) return "failed";
        const way = all.choices.find((one) => one.serverId === serverId);
        if (!way) return "gone";
        if (way.picked && way.selected) return "done";
        await steps.pick(botId, serverId, all.revision);
        return "done";
    } catch (error) {
        console.warn("Could not keep which way into an App", error);
        return "failed";
    }
}
