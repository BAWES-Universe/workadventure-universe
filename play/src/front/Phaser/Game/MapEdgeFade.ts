import type Phaser from "phaser";
import { DEPTH_OVERLAY_INDEX } from "./DepthIndexes";

const TEXTURE = "map-edge-fade";
/** How much of the map it covers, in the map's own pixels: less than what is under an avatar on the last row. */
const HEIGHT = 40;
/** What shows where there is no map: the colour of the home. */
const INK = 0x14121e;

/**
 * The map's lower edge, melting into what is under it instead of ending in a line. Only there while the view goes below
 * the map, when the phone's buttons or a page cover the lower part of the screen (MapUnderControls.ts).
 */
export class MapEdgeFade {
    private image: Phaser.GameObjects.Image | undefined;

    constructor(private readonly scene: Phaser.Scene) {}

    public show(map: { width: number; height: number }): void {
        if (!this.image) {
            this.drawTexture();
            this.image = this.scene.add
                .image(0, map.height, TEXTURE)
                .setOrigin(0, 1)
                .setDisplaySize(map.width, HEIGHT)
                .setDepth(DEPTH_OVERLAY_INDEX + 1);
        }
        // A room may have a colour of its own around its map.
        const { alpha, color } = this.scene.cameras.main.backgroundColor;
        this.image.setTint(alpha > 0 ? color : INK).setVisible(true);
    }

    public hide(): void {
        this.image?.setVisible(false);
    }

    private drawTexture(): void {
        if (this.scene.textures.exists(TEXTURE)) return;
        const texture = this.scene.textures.createCanvas(TEXTURE, 1, HEIGHT);
        if (!texture) return;
        const gradient = texture.context.createLinearGradient(0, 0, 0, HEIGHT);
        gradient.addColorStop(0, "rgba(255, 255, 255, 0)");
        gradient.addColorStop(0.5, "rgba(255, 255, 255, 0.28)");
        gradient.addColorStop(1, "rgba(255, 255, 255, 1)");
        texture.context.fillStyle = gradient;
        texture.context.fillRect(0, 0, 1, HEIGHT);
        texture.refresh();
    }
}
