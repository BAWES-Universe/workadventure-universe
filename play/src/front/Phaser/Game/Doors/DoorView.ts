import type { AreaData, DoorLook } from "@workadventure/map-editor";
import type { GameScene } from "../GameScene";
import type { UsernameDomLayerClient } from "../UsernameDomLayer";
import { getDisplayScale } from "../../Components/UsernameDisplayMetrics";
import { PLAYER_NAME_HEIGHT, PLAYER_NAME_PADDING_RIGHT } from "../../Components/UsernameDisplaySizes";
import { prefersReducedMotion } from "../../Components/prefersReducedMotion";
import { doorImageUrl, doorSize } from "./doorStyles";

/** The texture of a door's picture, or undefined while it loads (`loaded` is then called once it is there). */
export function loadDoorPicture(scene: GameScene, url: string, loaded: () => void): string | undefined {
    const key = `door:${url}`;
    if (scene.textures.exists(key)) return key;
    scene.load.once(`filecomplete-image-${key}`, loaded);
    scene.load.image(key, url);
    scene.load.start();
    return undefined;
}

/** A soft round light, white so each door can tint it. */
function glowTexture(scene: GameScene): string {
    const key = "door-glow";
    if (!scene.textures.exists(key)) {
        const size = 128;
        const texture = scene.textures.createCanvas(key, size, size);
        const context = texture?.getContext();
        if (texture && context) {
            const half = size / 2;
            const light = context.createRadialGradient(half, half, 0, half, half, half);
            light.addColorStop(0, "rgba(255, 255, 255, 0.9)");
            light.addColorStop(0.55, "rgba(255, 255, 255, 0.55)");
            light.addColorStop(1, "rgba(255, 255, 255, 0)");
            context.fillStyle = light;
            context.fillRect(0, 0, size, size);
            texture.refresh();
        }
    }
    return key;
}

/** How long a door takes to open. */
const OPEN_MS = 350;

/**
 * A door on the map: its picture standing on its area, a soft glow behind a portal, and where it goes written above
 * it, in the same layer as people's names so it stays readable at every zoom.
 */
export class DoorView implements UsernameDomLayerClient {
    private sprite: Phaser.GameObjects.Image | undefined;
    private glow: Phaser.GameObjects.Image | undefined;
    private glowTween: Phaser.Tweens.Tween | undefined;
    private readonly label: HTMLDivElement;
    private readonly labelText: HTMLSpanElement;
    private door: DoorLook;
    private centre = 0;
    private base = 0;
    private top = 0;
    private destroyed = false;

    constructor(private readonly scene: GameScene, area: AreaData, door: DoorLook) {
        this.door = door;
        this.labelText = document.createElement("span");
        this.labelText.className = "username-display-name";
        this.label = document.createElement("div");
        this.label.className = "username-display door-label";
        this.label.dataset.testid = "door-label";
        this.label.append(this.labelText);
        scene.usernameDomLayer.addUsername(this.label);
        scene.usernameDomLayer.register(this);
        this.update(area, door);
        // As the other map labels do: sized now, then again whenever the zoom changes.
        this.applyStyles();
        scene.usernameDomLayer.requestStyles(this);
    }

    public update(area: AreaData, door: DoorLook): void {
        this.door = door;
        this.centre = area.x + area.width / 2;
        this.base = area.y + area.height;
        this.labelText.textContent = door.label ?? "";
        this.label.style.display = door.label ? "" : "none";
        this.draw();
    }

    /** The picture's box on the map, for picking it with a tap. */
    public box(): { x: number; y: number; width: number; height: number } {
        const width = this.sprite?.displayWidth ?? doorSize(this.door).width;
        return { x: this.centre - width / 2, y: this.top, width, height: this.base - this.top };
    }

    public contains(x: number, y: number): boolean {
        const box = this.box();
        return x >= box.x && x <= box.x + box.width && y >= box.y && y <= this.base;
    }

    private draw(): void {
        const url = doorImageUrl(this.door);
        const key = loadDoorPicture(this.scene, url, () => {
            if (!this.destroyed && doorImageUrl(this.door) === url) this.draw();
        });
        if (key === undefined) {
            this.sprite?.setVisible(false);
            return;
        }
        const size = doorSize(this.door, this.scene.textures.get(key).getSourceImage());
        this.top = this.base - size.height;
        if (!this.sprite) {
            this.sprite = this.scene.add.image(this.centre, this.base, key).setOrigin(0.5, 1);
        }
        this.sprite
            .setTexture(key)
            .setPosition(this.centre, this.base)
            .setDisplaySize(size.width, size.height)
            .setFlipX(this.door.turned === true)
            .setVisible(true)
            // Sorted with people and objects by where its foot is, so one can stand in front of it.
            .setDepth(this.base - 16);
        this.drawGlow(size);
        this.scene.usernameDomLayer.requestTransform(this);
        this.scene.markDirty();
    }

    private drawGlow(size: { width: number; height: number }): void {
        this.glowTween?.stop();
        this.glowTween = undefined;
        this.glow?.destroy();
        this.glow = undefined;
        if (!this.door.color) return;
        const color = Phaser.Display.Color.HexStringToColor(this.door.color).color;
        this.glow = this.scene.add
            .image(this.centre, this.base - size.height / 2, glowTexture(this.scene))
            .setDisplaySize(size.width * 1.7, size.height * 1.4)
            .setTint(color)
            .setAlpha(0.8)
            .setDepth(this.base - 17)
            .setBlendMode(Phaser.BlendModes.ADD);
        if (!prefersReducedMotion()) {
            this.glowTween = this.scene.tweens.add({
                targets: this.glow,
                alpha: { from: 0.8, to: 0.4 },
                duration: 1400,
                yoyo: true,
                repeat: -1,
                onUpdate: () => this.scene.markDirty(),
            });
        }
    }

    public applyStyles(): void {
        if (this.destroyed) return;
        const layer = this.scene.usernameDomLayer;
        const scale = getDisplayScale(layer.getZoomModifier(), layer.getAncestorScale()) / this.getTransformScale();
        this.label.style.setProperty("--username-dom-scale", scale.toString());
        this.label.style.height = `${PLAYER_NAME_HEIGHT * scale}px`;
        this.label.style.padding = `0 ${PLAYER_NAME_PADDING_RIGHT * scale}px`;
        this.applyTransform();
    }

    public applyTransform(): void {
        if (this.destroyed) return;
        this.label.style.transform = `translate3d(${this.centre}px, ${
            this.top
        }px, 0) translate(-50%, -100%) scale(${this.getTransformScale()})`;
    }

    private getTransformScale(): number {
        return Math.min(1 / this.scene.usernameDomLayer.getAncestorScale(), 1);
    }

    /** The door opens as someone walks in: light swells out of it. Resolves when it is time to go through. */
    public open(): Promise<void> {
        const sprite = this.sprite;
        if (!sprite || this.destroyed || prefersReducedMotion()) return Promise.resolve();
        const { displayWidth, displayHeight } = sprite;
        const light = this.scene.add
            .image(this.centre, this.base - displayHeight / 2, glowTexture(this.scene))
            .setDisplaySize(displayWidth * 0.4, displayHeight * 0.5)
            .setAlpha(0)
            .setDepth(this.base - 15)
            .setBlendMode(Phaser.BlendModes.ADD);
        if (this.door.color) light.setTint(Phaser.Display.Color.HexStringToColor(this.door.color).color);
        this.scene.tweens.add({
            targets: light,
            alpha: 1,
            scaleX: light.scaleX * 4,
            scaleY: light.scaleY * 2.8,
            duration: OPEN_MS,
            ease: "Quad.easeIn",
            onUpdate: () => this.scene.markDirty(),
            onComplete: () => light.destroy(),
        });
        // A timer, not the tween: a hidden tab stops drawing, and the way through must not wait for that.
        return new Promise((resolve) => {
            setTimeout(resolve, OPEN_MS);
        });
    }

    public destroy(): void {
        this.destroyed = true;
        this.glowTween?.stop();
        this.glow?.destroy();
        this.sprite?.destroy();
        this.scene.usernameDomLayer?.unregister(this);
        this.label.remove();
        this.scene.markDirty();
    }
}
