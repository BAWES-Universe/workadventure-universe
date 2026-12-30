import type { DoorLook } from "@workadventure/map-editor";
import { doorStyle } from "@workadventure/map-editor";

// The shapes live with the map's data: the back server draws "door back" areas with the same sizes.
export {
    DOOR_SIZES,
    DOOR_STYLES,
    doorArea,
    doorOf,
    doorSize,
    doorStyle,
    type DoorKind,
    type DoorStyleId,
} from "@workadventure/map-editor";

export const DOOR_COLORS = ["#22d3ee", "#8b5cf6", "#f59e0b", "#ec4899"] as const;

export function doorImageUrl(door: DoorLook): string {
    return door.style === "own" && door.image
        ? door.image
        : `/resources/doors/${doorStyle(door.style)?.id ?? "wood"}.png`;
}
