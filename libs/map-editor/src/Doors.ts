import type { AreaData, DoorLook, ExitPropertyData } from "./types";
import { isAreaPropertyActive } from "./Utils";

export type DoorKind = "door" | "gate" | "portal";

/** The built-in doors, with their picture's size in map pixels at size "m". */
export const DOOR_STYLES = [
    { id: "butterfly", kind: "portal", width: 132, height: 198 },
    { id: "star", kind: "portal", width: 112, height: 132 },
    { id: "wood", kind: "door", width: 104, height: 136 },
    { id: "glass", kind: "door", width: 112, height: 120 },
    { id: "gate", kind: "gate", width: 128, height: 112 },
    { id: "arch", kind: "gate", width: 104, height: 132 },
    { id: "lift", kind: "door", width: 104, height: 124 },
    { id: "stairs", kind: "door", width: 112, height: 104 },
] as const satisfies readonly { id: string; kind: DoorKind; width: number; height: number }[];

export type DoorStyleId = (typeof DOOR_STYLES)[number]["id"];

export const DOOR_SIZES = { s: 0.7, m: 1, l: 1.4 } as const;

/** The strip at a door's foot that takes people through, in map pixels. */
export const DOOR_THRESHOLD_HEIGHT = 32;

export function doorStyle(id: string) {
    return DOOR_STYLES.find((style) => style.id === id);
}

/** The picture's size on the map. An uploaded one is drawn as wide as a wooden door, keeping its shape. */
export function doorSize(
    door: DoorLook,
    natural?: { width: number; height: number }
): { width: number; height: number } {
    const scale = DOOR_SIZES[door.size ?? "m"];
    const style = doorStyle(door.style);
    if (style) {
        return { width: style.width * scale, height: style.height * scale };
    }
    const width = 104 * scale;
    return { width, height: natural && natural.width > 0 ? (width * natural.height) / natural.width : width };
}

/** The area a door stands on: its foot, centred under the picture, with its bottom at `base`. */
export function doorArea(door: DoorLook, centre: number, base: number) {
    const width = Math.max(32, Math.round(doorSize(door).width * 0.6));
    return {
        x: Math.round(centre - width / 2),
        y: Math.round(base - DOOR_THRESHOLD_HEIGHT),
        width,
        height: DOOR_THRESHOLD_HEIGHT,
    };
}

/** The exit of an area that is drawn as a door, if it is one. */
export function doorOf(area: Pick<AreaData, "properties">): (ExitPropertyData & { door: DoorLook }) | undefined {
    return area.properties.find(
        (property): property is ExitPropertyData & { door: DoorLook } =>
            property.type === "exit" && property.door !== undefined && isAreaPropertyActive(property)
    );
}
