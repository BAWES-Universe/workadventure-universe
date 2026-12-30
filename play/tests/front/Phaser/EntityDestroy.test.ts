import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
    // The entity only needs a base class to extend, and the browser environment settings.
    (globalThis as unknown as { Phaser: unknown }).Phaser = {
        GameObjects: {
            Image: class {
                destroy() {}
            },
        },
    };
    (window as unknown as { env: Record<string, unknown> }).env = {};
});

vi.mock("../../../src/front/Stores/ActionsMenuStore", () => ({ actionsMenuStore: {} }));
vi.mock("../../../src/front/Stores/MapEditorStore", () => ({ mapEditorModeStore: {} }));
vi.mock("../../../src/front/Stores/OutlineColorStore", () => ({ createColorStore: () => ({}) }));
vi.mock("../../../src/front/Stores/CoWebsiteStore", () => ({ coWebsites: {} }));
vi.mock("../../../src/front/WebRtc/CoWebsite/SimpleCoWebsite", () => ({ SimpleCoWebsite: class {} }));
vi.mock("../../../src/front/FileViewer/openFileViewer", () => ({
    createMapFileViewer: vi.fn(),
    mapFileOpensInViewer: () => false,
}));
vi.mock("../../../src/front/Artifacts/openArtifactLink", () => ({ openArtifactLink: vi.fn() }));
vi.mock("../../../src/front/Phaser/Game/GameScene", () => ({ GameScene: class {} }));
vi.mock("../../../src/front/Phaser/Entity/SpeechDomElement", () => ({ SpeechDomElement: class {} }));
vi.mock("../../../src/i18n/i18n-svelte", () => ({ default: {} }));
vi.mock("../../../src/front/Utils/TriggerHint", () => ({ getTriggerHint: () => "" }));
vi.mock("../../../src/front/Utils/TouchDevice", () => ({ isTouchDevice: () => false }));
vi.mock("../../../src/front/Utils/ObjectHint", () => ({ getObjectNearHint: () => "", isClickSetting: () => false }));

import { Entity } from "../../../src/front/Phaser/ECS/Entity";

describe("Entity.destroy", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("drops the pending property update, so it never runs on a destroyed entity", () => {
        vi.useFakeTimers();
        const late = vi.fn();
        const entity = Object.assign(Object.create(Entity.prototype) as object, {
            updatePropertyActivableTimeOut: setTimeout(late, 1000),
            outlineColorStoreUnsubscribe: vi.fn(),
        }) as unknown as { destroy(): void };

        entity.destroy();
        vi.runAllTimers();

        expect(late).not.toHaveBeenCalled();
    });

    it("is no longer activatable once it has lost its scene", () => {
        const entity = Object.assign(Object.create(Entity.prototype) as object, {
            activatable: true,
            scene: {},
        }) as unknown as { scene: unknown; isActivatable(): boolean };
        expect(entity.isActivatable()).toBe(true);

        // Phaser's destroy() clears the scene.
        entity.scene = undefined;

        expect(entity.isActivatable()).toBe(false);
    });
});
