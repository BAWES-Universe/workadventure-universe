import type {
    ChangeAppearanceQuery,
    CharacterTextureMessage,
    CompanionTextureCollection,
    CompanionTextureMessage,
    SetPlayerDetailsMessage,
    WokaList,
    WokaMine,
} from "@workadventure/messages";
import { wokaPartNames } from "@workadventure/messages";
import { cleanUserName, longestNameRead } from "@workadventure/shared-utils/src/String/cleanUserName";

/**
 * A player changing their name, avatar or companion while they stay in the room. The browser only says what it picked
 * (a name and ids): the name is checked here, and the pictures are looked up in the lists this person may choose from.
 * Addresses a browser sends are never passed on to the others.
 */

export interface AppearanceSources {
    wokaList(roomUrl: string, identifier: string): Promise<WokaList | undefined>;
    /** What a signed-in player wears and wore lately: it can hold pictures the picker no longer lists. */
    wokaMine(identifier: string, roomUrl: string): Promise<WokaMine | undefined>;
    companionList(roomUrl: string, identifier: string): Promise<CompanionTextureCollection[] | undefined>;
}

/** A change that is turned down: the player is told, and it is not a fault to report. */
export class AppearanceRefusal extends Error {}

export interface NameRules {
    maxLength: number;
    /** The sign-in fixes the name (force_opid): it cannot be changed in the room. */
    isFixed: boolean;
}

export interface AppearancePerson {
    roomUrl: string;
    identifier: string;
    isLogged: boolean;
}

export interface Appearance {
    name?: string;
    characterTextures?: CharacterTextureMessage[];
    companionTexture?: CompanionTextureMessage;
    removeCompanion?: boolean;
}

/** The details a browser may send: everything but the look and the name, which only the server fills. */
export function withoutAppearance(details: SetPlayerDetailsMessage): SetPlayerDetailsMessage {
    return { ...details, name: "", characterTextures: [], companionTexture: undefined, removeCompanion: false };
}

/** What the others are to see, or an Error that says why the change cannot be shown. */
export async function resolveAppearance(
    query: ChangeAppearanceQuery,
    person: AppearancePerson,
    sources: AppearanceSources,
    nameRules: NameRules
): Promise<Appearance> {
    const appearance: Appearance = {};

    if (query.name !== undefined) {
        // The length as it was sent is checked first: a browser can send megabytes, and cleaning them takes long.
        if (nameRules.isFixed || query.name.length > longestNameRead(nameRules.maxLength)) {
            throw new AppearanceRefusal("This name is not valid");
        }
        const name = cleanUserName(query.name, nameRules.maxLength);
        if (name.length === 0 || name.length > nameRules.maxLength) {
            throw new AppearanceRefusal("This name is not valid");
        }
        appearance.name = name;
    }

    if (query.characterTextureIds.length > 0) {
        appearance.characterTextures = await resolveWoka(query.characterTextureIds, person, sources);
    }

    if (query.companionTextureId === "") {
        appearance.removeCompanion = true;
    } else if (query.companionTextureId !== undefined) {
        const collections = await sources.companionList(person.roomUrl, person.identifier);
        const companion = collections
            ?.flatMap((collection) => collection.textures)
            .find((texture) => texture.id === query.companionTextureId);
        if (!companion) {
            throw new AppearanceRefusal("This companion is not available here");
        }
        appearance.companionTexture = { id: companion.id, url: companion.url };
    }

    return appearance;
}

async function resolveWoka(
    ids: string[],
    person: AppearancePerson,
    sources: AppearanceSources
): Promise<CharacterTextureMessage[]> {
    // An avatar is one picture per part at most, each a different one.
    if (ids.length > wokaPartNames.length || new Set(ids).size !== ids.length) {
        throw new AppearanceRefusal("This avatar is not available here");
    }

    const urls = new Map<string, string>();
    const list = await sources.wokaList(person.roomUrl, person.identifier);
    for (const part of Object.values(list ?? {})) {
        for (const collection of part.collections) {
            for (const texture of collection.textures) {
                urls.set(texture.id, texture.url);
            }
        }
    }

    if (person.isLogged && ids.some((id) => !urls.has(id))) {
        const mine = await sources.wokaMine(person.identifier, person.roomUrl);
        // Orbit leaves what may not be worn here out of the suggestion and the recent ones, but not out of "current".
        const current = mine?.current?.wearableHere ? mine.current : undefined;
        const outfits = [current, mine?.suggestion, ...(mine?.recent ?? [])];
        for (const outfit of outfits) {
            for (const texture of outfit?.textures ?? []) {
                urls.set(texture.id, texture.url);
            }
        }
    }

    return ids.map((id) => {
        const url = urls.get(id);
        if (!url) {
            throw new AppearanceRefusal("This avatar is not available here");
        }
        return { id, url };
    });
}
