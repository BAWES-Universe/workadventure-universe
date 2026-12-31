/**
 * Apps a map Brick's owner lets it use, and who may use each (Orbit `/api/bots/:id/shared-apps`, approved 24 Dec 2026). Nothing
 * here talks to a server: reading the answer, the choices of the sheet and what each row says, so every rule can be unit tested.
 */

export const AUDIENCES = ["everyone", "roles", "onlyMe"] as const;
export type Audience = (typeof AUDIENCES)[number];

const CHOICES = ["rightAway", "asksFirst", "off"] as const;
export type ShareChoice = (typeof CHOICES)[number];

export const SHARE_HEADINGS = ["lookUp", "make", "change", "deleteSend"] as const;
export type ShareHeading = (typeof SHARE_HEADINGS)[number];
export type ShareSettings = Record<ShareHeading, ShareChoice> & {
    /** Pay or delete for good: a tap, or never */
    payDelete?: "asksFirst" | "off";
};

/** A new share asks for everything */
export const ALL_ASK: ShareSettings = {
    lookUp: "asksFirst",
    make: "asksFirst",
    change: "asksFirst",
    deleteSend: "asksFirst",
    payDelete: "asksFirst",
};

export interface SharedApp {
    serverId: string;
    connectionId: string;
    name: string;
    audience: Audience;
    roleIds: string[];
    settings: ShareSettings;
    /** The person looking is the one whose App it is: only they can change it */
    mine: boolean;
    ownerName: string | null;
}

export interface MyShareable {
    connectionId: string;
    name: string;
}

export interface ShareRole {
    id: string;
    name: string;
}

export interface MapShares {
    botName: string;
    /** The room the Brick is in, when Orbit says it */
    place?: string;
    roles: ShareRole[];
    shares: SharedApp[];
    /** The person's connected Apps this Brick does not have yet */
    mine: MyShareable[];
}

export interface ShareChange {
    audience: Audience;
    roleIds: string[];
    /** Left out: what the Brick may do stays as it is */
    settings?: ShareSettings;
}

type Raw = Record<string, unknown>;
const isRaw = (value: unknown): value is Raw => !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const list = (value: unknown): Raw[] => (Array.isArray(value) ? value.filter(isRaw) : []);
const choice = (value: unknown): ShareChoice =>
    (CHOICES as readonly unknown[]).includes(value) ? (value as ShareChoice) : "asksFirst";

/** Undefined for an answer that is not the list, so a page never offers to share from something it could not read */
export function parseMapShares(value: unknown): MapShares | undefined {
    if (!isRaw(value) || !isRaw(value.bot) || !Array.isArray(value.shares) || !Array.isArray(value.mine))
        return undefined;
    return {
        botName: text(value.bot.name) ?? "Brick",
        ...(text(value.bot.room) ? { place: text(value.bot.room) } : {}),
        roles: list(value.roles).flatMap((role) => {
            const id = text(role.id);
            const name = text(role.name);
            return id && name ? [{ id, name }] : [];
        }),
        shares: list(value.shares).flatMap((share) => {
            const serverId = text(share.serverId);
            const connectionId = text(share.connectionId);
            const audience = (AUDIENCES as readonly unknown[]).includes(share.audience)
                ? (share.audience as Audience)
                : undefined;
            if (!serverId || !connectionId || !audience) return [];
            const settings = isRaw(share.settings) ? share.settings : {};
            return [
                {
                    serverId,
                    connectionId,
                    name: text(share.name) ?? "",
                    audience,
                    roleIds: Array.isArray(share.roleIds)
                        ? share.roleIds.filter((id): id is string => typeof id === "string")
                        : [],
                    settings: {
                        lookUp: choice(settings.lookUp),
                        make: choice(settings.make),
                        change: choice(settings.change),
                        deleteSend: choice(settings.deleteSend),
                        payDelete: settings.payDelete === "off" ? ("off" as const) : ("asksFirst" as const),
                    },
                    mine: share.mine === true,
                    ownerName: text(share.ownerName) ?? null,
                },
            ];
        }),
        mine: list(value.mine).flatMap((app) => {
            const connectionId = text(app.connectionId);
            const name = text(app.name);
            return connectionId && name ? [{ connectionId, name }] : [];
        }),
    };
}

export interface WhoWords {
    everyone: () => string;
    onlyYou: () => string;
    onlyName: (args: { name: string }) => string;
    onlyOwner: () => string;
    onlyRoles: (args: { roles: string }) => string;
}

/** "Everyone", "Staff only", "Only you": who may use a shared App, as its row says it */
export function whoLine(share: SharedApp, roles: ShareRole[], words: WhoWords): string {
    if (share.audience === "everyone") return words.everyone();
    // "Only you" is said to the App's own person alone: an owner whose name is not known is still someone else
    const owner = () =>
        share.mine ? words.onlyYou() : share.ownerName ? words.onlyName({ name: share.ownerName }) : words.onlyOwner();
    if (share.audience === "onlyMe") return owner();
    const names = roles.filter((role) => share.roleIds.includes(role.id)).map((role) => role.name);
    // Every chosen role is gone: then only the person whose App it is can use it
    return names.length ? words.onlyRoles({ roles: names.join(", ") }) : owner();
}
