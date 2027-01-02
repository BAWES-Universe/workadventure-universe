import type { AreaData, AreaDataProperties, AreaDataProperty } from "@workadventure/map-editor";
import { isAreaPropertyActive } from "@workadventure/map-editor";
import type { Area } from "../../Entity/Area";

/** A change under a stationary player should carry the same context as leaving and entering the area. */
export function applyAreaUpdate(
    data: AreaData,
    previous: AreaDataProperties | undefined,
    next: AreaDataProperties | undefined,
    area: Area | undefined,
    effects: {
        leave: (property: AreaDataProperty, area: Area | undefined, data: AreaData) => void;
        change: (before: AreaDataProperty, after: AreaDataProperty, data: AreaData, area?: Area) => void;
        enter: (property: AreaDataProperty, data: AreaData, area?: Area) => void;
    }
): void {
    if (!next) return;
    const active = next.filter(isAreaPropertyActive);
    const processed = new Set<string>();
    for (const property of previous ?? []) {
        if (!isAreaPropertyActive(property)) continue;
        const replacement = active.find((candidate) => candidate.id === property.id);
        if (!replacement) {
            effects.leave(property, area, data);
        } else if (JSON.stringify(property) !== JSON.stringify(replacement)) {
            effects.change(property, replacement, data, area);
        }
        processed.add(property.id);
    }
    for (const property of active) {
        if (!processed.has(property.id)) effects.enter(property, data, area);
    }
}
