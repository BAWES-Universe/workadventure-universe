import { FilterType } from "@workadventure/messages";
import type { AreaData } from "@workadventure/map-editor";
import { isAreaPropertyActive } from "@workadventure/map-editor";
import { getSpeakerMegaphoneAreaName } from "@workadventure/map-editor/src/Utils";
import { areaSpaceName } from "@workadventure/shared-utils/src/Space/areaSpaceName";
import { leaveAreaSpaceIfJoined } from "../Phaser/Game/MapEditor/leaveAreaSpace";
import type { SpaceRegistryInterface } from "../Space/SpaceRegistry/SpaceRegistryInterface";

/**
 * Someone who only looks into a room sees and hears who speaks on its stage, as if they stood in the audience, and nothing
 * else of it. Which stages those are is the server's to say (MegaphoneSettings.stageAreaSpaces).
 */

type Areas = Map<string, AreaData>;
interface Spot {
    x: number;
    y: number;
}

/** The space of the stage an area belongs to: the stage itself, or its audience. */
function stagesOf(area: AreaData, areas: Areas, roomUrl: string, only?: "listenerMegaphone"): string[] {
    return area.properties.filter(isAreaPropertyActive).flatMap((property) => {
        const name =
            property.type === "listenerMegaphone"
                ? getSpeakerMegaphoneAreaName(areas, property.speakerZoneName)
                : property.type === "speakerMegaphone" && only === undefined
                ? property.name
                : undefined;
        return name ? [areaSpaceName(name, roomUrl)] : [];
    });
}

function distance({ x, y, width, height }: AreaData, spot: Spot): number {
    const across = Math.max(x - spot.x, 0, spot.x - (x + width));
    const down = Math.max(y - spot.y, 0, spot.y - (y + height));
    return Math.hypot(across, down);
}

/** The stage closest to where they look, among those they may listen to. */
export function stageNearest(spot: Spot, areas: Areas, roomUrl: string, open: ReadonlySet<string>): string | undefined {
    let nearest: { name: string; away: number } | undefined;
    for (const area of areas.values()) {
        const away = distance(area, spot);
        for (const name of stagesOf(area, areas, roomUrl)) {
            if (open.has(name) && (nearest === undefined || away < nearest.away)) nearest = { name, away };
        }
    }
    return nearest?.name;
}

/** Whether this space is a stage with an audience, so that people looking in hear it too. */
export function hasAudience(spaceName: string, areas: Areas, roomUrl: string): boolean {
    return [...areas.values()].some((area) => stagesOf(area, areas, roomUrl, "listenerMegaphone").includes(spaceName));
}

/** Listens to one stage at a time. Changes follow one another, however fast the one that is wanted changes. */
export class StageListener {
    private wanted: string | undefined;
    private joined: string | undefined;
    private joining: AbortController | undefined;
    private busy = false;

    constructor(private readonly spaces: Pick<SpaceRegistryInterface, "exist" | "get" | "joinSpace" | "leaveSpace">) {}

    public listenTo(stage: string | undefined): void {
        if (stage === this.wanted) return;
        this.wanted = stage;
        this.joining?.abort();
        if (this.busy) return;
        this.busy = true;
        this.catchUp()
            .catch((error: unknown) => console.warn("Could not listen to the stage", error))
            .finally(() => {
                this.busy = false;
            });
    }

    private async catchUp(): Promise<void> {
        const { joined, wanted } = this;
        if (joined === wanted) return;
        if (joined !== undefined) {
            this.joined = undefined;
            await leaveAreaSpaceIfJoined(this.spaces, joined).catch((error: unknown) =>
                console.warn("Could not leave the stage", error)
            );
        } else if (wanted !== undefined) {
            this.joining = new AbortController();
            try {
                await this.spaces.joinSpace(
                    wanted,
                    FilterType.LIVE_STREAMING_USERS,
                    ["cameraState", "microphoneState", "screenShareState"],
                    this.joining.signal
                );
                this.joined = wanted;
            } catch (error) {
                // Not again until another one is wanted
                if (this.wanted === wanted) throw error;
            } finally {
                this.joining = undefined;
            }
        }
        return this.catchUp();
    }
}
