import { derived } from "svelte/store";
import type { Readable } from "svelte/store";
import { NAME_MAX } from "../../../external-modules/bots/roomBricksModel";

/**
 * A Brick a team shares (step 1): what Orbit says about it, read strictly. Nothing here talks to a server or reads a
 * store, so every rule can be unit tested.
 */

export type BrickPart = "runs" | "uses";

/** One layer of a person's WOKA. */
export interface Texture {
    id: string;
    url: string;
}

/** A Brick someone else shares with the person, that they are in. */
export interface SharedBrickCard {
    id: string;
    name: string;
    description: string | null;
    characterTextureId: string | null;
    enabled: boolean;
    hello: string | null;
    createdAt: string;
    part: BrickPart;
    holderName: string | null;
    people: number;
}

/** A Brick the person is asked to join, with who is in it, so they see that before they answer. */
export interface BrickInvite {
    id: string;
    name: string;
    description: string | null;
    characterTextureId: string | null;
    part: BrickPart;
    invitedBy: string | null;
    with: string[];
    universe: string | null;
    /** They are in it, and the person leaving asks them to take it over. */
    handOver: boolean;
    /** The AI key it runs on is lent somewhere, so their chats there would use it. */
    keyLent: boolean;
}

/** A Brick the person was in and no longer is: their chat with it stays theirs to read. */
export interface FormerBrick {
    id: string;
    name: string;
    characterTextureId: string | null;
}

export interface TeamLists {
    shared: SharedBrickCard[];
    invites: BrickInvite[];
    former: FormerBrick[];
    /** How many people are in each of the person's own Bricks that is shared, by Brick id. */
    ownShared: Map<string, number>;
    /** The room of each Brick's team chat (step 2), by Brick id, for the Bricks the person is in. */
    teamChats: Map<string, string>;
}

export const NO_TEAM: TeamLists = { shared: [], invites: [], former: [], ownShared: new Map(), teamChats: new Map() };

export interface BrickPerson {
    uuid: string;
    name: string;
    textures: Texture[];
    part: BrickPart;
    holder: boolean;
    you: boolean;
    invited: boolean;
    /** The holder asked them to take it over. */
    askedToHold: boolean;
}

export interface BrickPeople {
    brick: { id: string; name: string; characterTextureId: string | null };
    you: "holder" | BrickPart | "invited";
    people: BrickPerson[];
    teams: { universeId: string; name: string }[];
    needsSuccessor: boolean;
    /** The AI key it runs on is lent somewhere: there, everyone it talks to is answered on it. */
    keyLent: boolean;
    /** The AI key of theirs their own chats with it use. Null on a Brick they hold, or from an older Orbit. */
    myKey: MyKey | null;
}

export interface MyKey {
    /** The id of the key they chose, or null for as usual. */
    chosen: string | null;
    /** The key they chose is no longer there. */
    gone: boolean;
    /** Their own AI keys. */
    options: { id: string; name: string }[];
}

export interface Candidate {
    uuid: string;
    name: string;
    friend: boolean;
    universe: string | null;
    textures: Texture[];
}

export interface Candidates {
    people: Candidate[];
    universes: { universeId: string; name: string }[];
}

export interface SharedSettings {
    name: string;
    description: string;
    chatInstructions: string;
    characterTextureId: string | null;
}

type Raw = Record<string, unknown>;
const rec = (value: unknown): Raw => (value && typeof value === "object" ? (value as Raw) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown, max = 300): string | null =>
    typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
const part = (value: unknown): BrickPart => (value === "runs" ? "runs" : "uses");
const idAndName = (value: Raw): { id: string; name: string } | undefined => {
    const id = text(value.id, 255);
    const name = text(value.name, NAME_MAX);
    return id && name ? { id, name } : undefined;
};
const texturesOf = (value: unknown): Texture[] =>
    list(value).flatMap((entry): Texture[] => {
        const { id, url } = rec(entry);
        return typeof id === "string" && typeof url === "string" ? [{ id, url }] : [];
    });

export function parseTeamLists(value: unknown): TeamLists {
    const answer = rec(value);
    const shared = list(answer.shared).flatMap((entry): SharedBrickCard[] => {
        const one = rec(entry);
        const named = idAndName(one);
        if (!named) return [];
        return [
            {
                ...named,
                description: text(one.description),
                characterTextureId: text(one.characterTextureId, 100),
                enabled: one.enabled !== false,
                hello: text(one.hello),
                createdAt: typeof one.createdAt === "string" ? one.createdAt : "",
                part: part(one.part),
                holderName: text(one.holderName, NAME_MAX),
                people: typeof one.people === "number" && one.people > 0 ? one.people : 2,
            },
        ];
    });
    const invites = list(answer.invites).flatMap((entry): BrickInvite[] => {
        const one = rec(entry);
        const named = idAndName(one);
        if (!named) return [];
        return [
            {
                ...named,
                description: text(one.description),
                characterTextureId: text(one.characterTextureId, 100),
                part: part(one.part),
                invitedBy: text(one.invitedBy, NAME_MAX),
                with: list(one.with).flatMap((name) => text(name, NAME_MAX) ?? []),
                universe: text(one.universe, NAME_MAX),
                handOver: one.handOver === true,
                keyLent: one.keyLent === true,
            },
        ];
    });
    const former = list(answer.former).flatMap((entry): FormerBrick[] => {
        const one = rec(entry);
        const named = idAndName(one);
        return named ? [{ ...named, characterTextureId: text(one.characterTextureId, 100) }] : [];
    });
    const ownShared = new Map<string, number>();
    for (const [id, count] of Object.entries(rec(answer.ownShared))) {
        if (typeof count === "number" && count > 0) ownShared.set(id, count);
    }
    const teamChats = new Map<string, string>();
    for (const [id, roomId] of Object.entries(rec(answer.teamChats))) {
        if (typeof roomId === "string" && roomId.startsWith("!")) teamChats.set(id, roomId);
    }
    return { shared, invites, former, ownShared, teamChats };
}

export function parsePeople(value: unknown): BrickPeople | undefined {
    const answer = rec(value);
    const brick = rec(answer.brick);
    const named = idAndName(brick);
    const you = answer.you;
    if (!named || (you !== "holder" && you !== "runs" && you !== "uses" && you !== "invited")) return undefined;
    return {
        brick: { ...named, characterTextureId: text(brick.characterTextureId, 100) },
        you,
        people: list(answer.people).flatMap((entry): BrickPerson[] => {
            const one = rec(entry);
            const uuid = text(one.uuid, 100);
            if (!uuid) return [];
            return [
                {
                    uuid,
                    name: text(one.name, NAME_MAX) ?? "?",
                    textures: texturesOf(one.characterTextures),
                    part: part(one.part),
                    holder: one.holder === true,
                    you: one.you === true,
                    invited: one.invited === true,
                    askedToHold: one.askedToHold === true,
                },
            ];
        }),
        teams: list(answer.teams).flatMap((entry) => {
            const one = rec(entry);
            const universeId = text(one.universeId, 100);
            const name = text(one.name, NAME_MAX);
            return universeId && name ? [{ universeId, name }] : [];
        }),
        needsSuccessor: answer.needsSuccessor === true,
        keyLent: answer.keyLent === true,
        myKey: parseMyKey(answer.myKey),
    };
}

function parseMyKey(value: unknown): MyKey | null {
    if (!value || typeof value !== "object") return null;
    const answer = rec(value);
    return {
        chosen: text(answer.chosen, 100),
        gone: answer.gone === true,
        options: list(answer.options).flatMap((entry) => {
            const named = idAndName(rec(entry));
            return named ? [named] : [];
        }),
    };
}

export function parseCandidates(value: unknown): Candidates {
    const answer = rec(value);
    return {
        people: list(answer.people).flatMap((entry): Candidate[] => {
            const one = rec(entry);
            const uuid = text(one.uuid, 100);
            const name = text(one.name, NAME_MAX);
            if (!uuid || !name) return [];
            return [
                {
                    uuid,
                    name,
                    friend: one.friend === true,
                    universe: text(one.universe, NAME_MAX),
                    textures: texturesOf(one.characterTextures),
                },
            ];
        }),
        universes: list(answer.universes).flatMap((entry) => {
            const one = rec(entry);
            const universeId = text(one.universeId, 100);
            const name = text(one.name, NAME_MAX);
            return universeId && name ? [{ universeId, name }] : [];
        }),
    };
}

export function parseSharedSettings(value: unknown): SharedSettings | undefined {
    const brick = rec(rec(value).brick);
    const named = idAndName(brick);
    if (!named) return undefined;
    return {
        name: named.name,
        description: typeof brick.description === "string" ? brick.description : "",
        chatInstructions: typeof brick.chatInstructions === "string" ? brick.chatInstructions : "",
        characterTextureId: text(brick.characterTextureId, 100),
    };
}

/** "Adam", "Adam and Sara", "Adam, Omar and Lina": the names, joined as the language does. */
export function joinNames(names: readonly string[], locale: string | undefined): string {
    try {
        return new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(names);
    } catch {
        return names.join(", ");
    }
}

/** Why Orbit refused, when it said (`code`). */
export function refusalCode(error: unknown): string | undefined {
    const code = (error as { code?: unknown } | null | undefined)?.code;
    return typeof code === "string" ? code : undefined;
}

/**
 * Whether anybody besides the person and their Brick is in a chat, or invited to it: the line that says only they can see
 * it is left out then.
 */
export function someoneElseIn(
    members: readonly { id: string; membership: Readable<string> }[],
    known: readonly (string | null | undefined)[]
): Readable<boolean> {
    return derived(
        members.filter((member) => !known.includes(member.id)).map((member) => member.membership),
        (memberships: string[]) => memberships.some((one) => one === "join" || one === "invite")
    );
}
