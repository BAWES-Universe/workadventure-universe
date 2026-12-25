import type { AreaData } from "@workadventure/map-editor";
import { isAreaPropertyActive } from "@workadventure/map-editor";
import { hasPermission, Permission, permissionsFrom } from "@workadventure/shared-utils/src/Permissions/permissions";
import { areaSpaceName } from "@workadventure/shared-utils/src/Space/areaSpaceName";
import { VOICE_BOT_TAG } from "../Model/Strategies/VoiceBot";

interface WamLike {
    areas: Record<string, AreaData> | AreaData[];
}

/**
 * The meeting rooms and speaker zones of a room that a user may not join, as the names the front joins them with.
 *
 * An area limited to some roles ("Who can enter") only lets in the players who carry one of its read or write tags,
 * unless they may edit the room. The browser already keeps the others out; this gives the server the same rule so a
 * crafted client cannot join the area's meeting or stage anyway.
 *
 * A name is refused only when every area carrying it is closed to this user (a Stage and its Audience share a name,
 * so being let into either is enough). Names the map does not know are never refused, and neither are bots, which
 * join the room's spaces on their own account. A voice bot is the exception: it takes part in the audio of a meeting
 * room it stands in, so it is let in only where a player with its roles (none) would be.
 */
export function refusedAreaSpaces(
    wam: WamLike | undefined,
    roomUrl: string,
    user: { tags: string[]; uuid: string; canEdit: boolean }
): string[] {
    if (wam === undefined || bypassesAreaSpaceRights(user)) {
        return [];
    }
    const areas = Array.isArray(wam.areas) ? wam.areas : Object.values(wam.areas);
    const byId = new Map(areas.map((area) => [area.id, area]));

    const refused = new Set<string>();
    const allowed = new Set<string>();
    for (const area of areas) {
        const names = spaceNamesOf(area, byId, roomUrl);
        if (names.length === 0) continue;
        const open = canEnter(area, user.tags);
        for (const name of names) {
            (open ? allowed : refused).add(name);
        }
    }
    return [...refused].filter((name) => !allowed.has(name));
}

/**
 * Whether the area-space rules do not apply to this user at all: people who may edit the room, and bots (which join
 * the room's spaces on their own account).
 */
export function bypassesAreaSpaceRights(user: { tags: string[]; uuid: string; canEdit: boolean }): boolean {
    return user.canEdit || (isBot(user) && !isVoiceBot(user));
}

/**
 * The stages of a room this user may listen to but not speak on: every speaker zone that carries the stage's name is
 * limited to roles the user does not have. The browser only lets someone speak from inside the speaker zone; this
 * gives the server the same rule, so a listener cannot start streaming into the stage with a crafted message. A
 * listener who a speaker invites to speak is let through separately (the pusher remembers the invitation).
 */
export function listenOnlyAreaSpaces(
    wam: WamLike | undefined,
    roomUrl: string,
    user: { tags: string[]; uuid: string; canEdit: boolean; permissions?: number }
): string[] {
    // Whoever may edit maps can always host a stage
    if (wam === undefined || bypassesAreaSpaceRights(user) || canEditMaps(user)) {
        return [];
    }
    const areas = Array.isArray(wam.areas) ? wam.areas : Object.values(wam.areas);

    const closedToSpeak = new Set<string>();
    const openToSpeak = new Set<string>();
    for (const area of areas) {
        const open = canEnter(area, user.tags);
        for (const property of area.properties) {
            if (property.type === "speakerMegaphone" && isAreaPropertyActive(property) && property.name !== undefined) {
                (open ? openToSpeak : closedToSpeak).add(areaSpaceName(property.name, roomUrl));
            }
        }
    }
    return [...closedToSpeak].filter((name) => !openToSpeak.has(name));
}

/**
 * The stages of a room whose speakers see the audience's cameras ("See the audience's cameras" on, #1623), by the
 * names the front joins them with. The browser only shows its camera in the Audience of such a Stage; this gives the
 * server the same rule, so a crafted message cannot show a camera to the speakers of a Stage that has it off.
 */
export function attendeeCameraAreaSpaces(wam: WamLike | undefined, roomUrl: string): string[] {
    if (wam === undefined) {
        return [];
    }
    const areas = Array.isArray(wam.areas) ? wam.areas : Object.values(wam.areas);
    const names = new Set<string>();
    for (const area of areas) {
        for (const property of area.properties) {
            if (
                property.type === "speakerMegaphone" &&
                isAreaPropertyActive(property) &&
                property.name !== undefined &&
                property.seeAttendees === true
            ) {
                names.add(areaSpaceName(property.name, roomUrl));
            }
        }
    }
    return [...names];
}

/**
 * The stages someone who only looks into the room may listen to, by the names the front joins them with: those with an
 * audience this user may walk into. Looking in must never reach further than walking in does, so a stage nobody listens
 * to is not one of them, and neither is a name that a meeting room of the map carries too.
 */
export function stageAreaSpaces(
    wam: WamLike | undefined,
    roomUrl: string,
    user: { tags: string[]; uuid: string; canEdit: boolean }
): string[] {
    if (wam === undefined) {
        return [];
    }
    const areas = Array.isArray(wam.areas) ? wam.areas : Object.values(wam.areas);
    const byId = new Map(areas.map((area) => [area.id, area]));
    const stages = new Set<string>();
    const meetings = new Set<string>();
    for (const area of areas) {
        for (const property of area.properties) {
            const [name] = spaceNamesOf({ ...area, properties: [property] }, byId, roomUrl);
            if (name === undefined) continue;
            if (property.type === "livekitRoomProperty") {
                meetings.add(name);
            } else if (
                property.type === "listenerMegaphone" &&
                (bypassesAreaSpaceRights(user) || canEnter(area, user.tags))
            ) {
                stages.add(name);
            }
        }
    }
    return [...stages].filter((name) => !meetings.has(name));
}

function canEditMaps(user: { tags: string[]; permissions?: number }): boolean {
    return hasPermission(user.permissions ?? permissionsFrom(undefined, user.tags), Permission.EDIT_MAPS);
}

export function isBot(user: { tags: string[]; uuid: string }): boolean {
    return user.tags.includes("bot") || user.uuid.startsWith("bot-");
}

/** A voice bot: a bot whose token carries the voice tag (the bot server signs it; a person's token never has "bot"). */
function isVoiceBot(user: { tags: string[]; uuid: string }): boolean {
    return isBot(user) && user.tags.includes(VOICE_BOT_TAG);
}

function canEnter(area: AreaData, userTags: string[]): boolean {
    // A rule that is switched off in the editor is no restriction (the wam is read raw: `disabled` is plain JSON here).
    const rights = area.properties
        .filter(isAreaPropertyActive)
        .find((property) => property.type === "restrictedRightsPropertyData");
    if (rights === undefined) {
        return true;
    }
    // Older map files may predate these fields (the wam is read raw, not through the schema defaults).
    const allowedTags = [...(rights.writeTags ?? []), ...(rights.readTags ?? [])];
    // No role listed: the area is not limited (the game treats it the same way), so nobody is shut out.
    if (allowedTags.length === 0) {
        return true;
    }
    return allowedTags.some((tag) => userTags.includes(tag));
}

/** The spaces an area's meeting room or speaker zone is joined under (see AreasPropertiesListener in the front). */
function spaceNamesOf(area: AreaData, byId: Map<string, AreaData>, roomUrl: string): string[] {
    const names: string[] = [];
    for (const property of area.properties) {
        // A setting that is switched off in the editor does nothing: its space is not joined.
        if (!isAreaPropertyActive(property)) continue;
        switch (property.type) {
            case "livekitRoomProperty": {
                const roomName = property.roomName.trim().length === 0 ? property.id : property.roomName;
                names.push(areaSpaceName(roomName, roomUrl));
                break;
            }
            case "speakerMegaphone": {
                if (property.name !== undefined) {
                    names.push(areaSpaceName(property.name, roomUrl));
                }
                break;
            }
            case "listenerMegaphone": {
                // The listener names the stage by its area id
                const stage = byId.get(property.speakerZoneName);
                const stageName = stage?.properties
                    .filter(isAreaPropertyActive)
                    .find((candidate) => candidate.type === "speakerMegaphone");
                if (stageName !== undefined && stageName.type === "speakerMegaphone" && stageName.name !== undefined) {
                    names.push(areaSpaceName(stageName.name, roomUrl));
                }
                break;
            }
            default:
                break;
        }
    }
    return names;
}
