import type { AreaData, LivekitRoomPropertyData } from "@workadventure/map-editor";
import { isAreaPropertyActive } from "@workadventure/map-editor";
import { areaSpaceName } from "@workadventure/shared-utils/src/Space/areaSpaceName";
import { resolveMeetingAreaName } from "../../Chat/Components/TopRow/TopRowSummary";

/**
 * Linked meeting rooms. Meeting rooms of one map whose Room Names are the same share a call; "Talks with" picks the
 * other room from a list and writes its name, so nothing new is stored.
 */
export interface MeetingRoom {
    areaId: string;
    propertyId: string;
    /** What the call is named after: the Room Name, else the setting's own id. */
    callName: string;
    /** The area's name, else its Room Name; "" when it has neither. */
    name: string;
    /** Not everyone gets in: see isRestrictedArea. */
    restricted: boolean;
}

type MeetingProperty = Pick<LivekitRoomPropertyData, "id" | "roomName">;

export function callNameOf(property: MeetingProperty): string {
    return property.roomName.trim() === "" ? property.id : property.roomName;
}

/** Two names give one call when they give one space, as the server sees it (capitals and spaces do not tell apart). */
function sameCall(a: string, b: string): boolean {
    return areaSpaceName(a, "") === areaSpaceName(b, "");
}

/** Private: only some people get in ("Who can enter" with roles, a room people can lock, or a personal desk). */
export function isRestrictedArea(area: AreaData): boolean {
    return area.properties.filter(isAreaPropertyActive).some((property) => {
        if (property.type === "restrictedRightsPropertyData") {
            return (property.readTags?.length ?? 0) + (property.writeTags?.length ?? 0) > 0;
        }
        return property.type === "lockableAreaPropertyData" || property.type === "personalAreaPropertyData";
    });
}

/** The meeting rooms of a map that are switched on. */
export function meetingRooms(areas: Iterable<AreaData>): MeetingRoom[] {
    const rooms: MeetingRoom[] = [];
    for (const area of areas) {
        for (const property of area.properties) {
            if (property.type !== "livekitRoomProperty" || !isAreaPropertyActive(property)) continue;
            rooms.push({
                areaId: area.id,
                propertyId: property.id,
                callName: callNameOf(property),
                name: resolveMeetingAreaName(area.name, property.roomName, ""),
                restricted: isRestrictedArea(area),
            });
        }
    }
    return rooms;
}

/** The other rooms this meeting room talks with. */
export function linkedRooms(rooms: MeetingRoom[], property: MeetingProperty): MeetingRoom[] {
    const callName = callNameOf(property);
    return rooms.filter((room) => room.propertyId !== property.id && sameCall(room.callName, callName));
}

/**
 * The Room Name to save for a choice in "Talks with": the chosen room's, or for "Only this area" (no area id) none.
 * A room that was picked from the list is linked through this room's id: going back to no name would keep that
 * link, so this room then takes a new name of its own.
 */
export function roomNameToTalkWith(
    rooms: MeetingRoom[],
    property: MeetingProperty,
    areaId: string,
    newName: () => string
): string {
    const chosen = rooms.find((room) => room.areaId === areaId && room.propertyId !== property.id);
    if (chosen) return chosen.callName;
    const othersUseOurId = rooms.some(
        (room) => room.propertyId !== property.id && sameCall(room.callName, property.id)
    );
    return othersUseOurId ? newName() : "";
}
