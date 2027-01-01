import { describe, expect, it, vi } from "vitest";
import { Character } from "../Character";

// The game engine is not there in a test: Character and what it imports only need these names to load
vi.hoisted(() => {
    class Stub {
        setOrigin() {}
    }
    const GameObjects = new Proxy({}, { get: () => Stub });
    vi.stubGlobal("Phaser", { GameObjects, Scene: Stub, Math: {}, Physics: { Arcade: {} } });
});
vi.mock("../Sprite", () => ({ Sprite: class {} }));

describe("the layers a character is drawn with", () => {
    it("draws a texture asked for twice once, so that every sprite can be taken off again", () => {
        const add = vi.fn();
        const character = {
            sprites: new Map<string, unknown>(),
            add,
            scene: {
                textures: { exists: () => true },
                anims: { exists: () => true, create: vi.fn() },
                sys: { updateList: { add: vi.fn() } },
            },
        };
        const prototype = Character.prototype as unknown as Record<string, (this: unknown, textures: string[]) => void>;
        prototype["addTextures"].call(character, ["male1", "male1", "hat1", "male1"]);
        expect(add).toHaveBeenCalledTimes(2);
        expect([...character.sprites.keys()]).toEqual(["male1", "hat1"]);
    });
});
