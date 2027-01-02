import { describe, expect, it, vi } from "vitest";
import type { AreaData, AreaDataProperty } from "@workadventure/map-editor";
import type { Area } from "../../../Entity/Area";
import { applyAreaUpdate } from "../applyAreaUpdate";

const desk: AreaDataProperty = {
    type: "personalAreaPropertyData",
    id: "desk",
    accessClaimMode: "dynamic",
    allowedTags: [],
    ownerId: null,
};
const extension: AreaDataProperty = { type: "extensionModule", id: "lamp", subtype: "light", data: {} };
const data: AreaData = {
    id: "work",
    name: "Work",
    visible: true,
    properties: [desk, extension],
    x: 10,
    y: 10,
    width: 20,
    height: 20,
};

describe("editing the area under a player", () => {
    it("clears the actual desk and tells the extension which area lost its effect", () => {
        const unHighLightArea = vi.fn();
        const area = { unHighLightArea } as unknown as Area;
        const moduleLeave = vi.fn();
        const effects = {
            leave: (property: AreaDataProperty, live?: Area, current?: AreaData) => {
                if (property.type === "personalAreaPropertyData") live?.unHighLightArea();
                if (property.type === "extensionModule") moduleLeave(current);
            },
            change: vi.fn(),
            enter: vi.fn(),
        };
        const off = data.properties.map((property) => ({ ...property, disabled: true }));
        applyAreaUpdate(data, data.properties, off, area, effects);
        applyAreaUpdate(data, off, [], area, effects);
        expect(unHighLightArea).toHaveBeenCalledTimes(1);
        expect(moduleLeave).toHaveBeenCalledExactlyOnceWith(data);
        expect(effects.enter).not.toHaveBeenCalled();
        expect(effects.change).not.toHaveBeenCalled();
        applyAreaUpdate(data, off, data.properties, area, effects);
        expect(effects.enter).toHaveBeenCalledWith(desk, data, area);
        expect(effects.enter).toHaveBeenCalledWith(extension, data, area);
    });

    it("retains area data on removal even when there is no drawn area", () => {
        const effects = { leave: vi.fn(), change: vi.fn(), enter: vi.fn() };
        applyAreaUpdate(data, data.properties, [desk], undefined, effects);
        expect(effects.leave).toHaveBeenCalledExactlyOnceWith(extension, undefined, data);
        expect(effects.change).not.toHaveBeenCalled();
        expect(effects.enter).not.toHaveBeenCalled();
    });

    it("updates an active desk in place and ignores a notification without a property list", () => {
        const effects = { leave: vi.fn(), change: vi.fn(), enter: vi.fn() };
        const area = {} as Area;
        const changed = { ...desk, buttonLabel: "Work" };
        applyAreaUpdate(data, [desk], [changed], area, effects);
        applyAreaUpdate(data, [changed], undefined, area, effects);
        expect(effects.change).toHaveBeenCalledExactlyOnceWith(desk, changed, data, area);
        expect(effects.leave).not.toHaveBeenCalled();
        expect(effects.enter).not.toHaveBeenCalled();
    });
});
