import type { AreaData, DoorLook, ExitPropertyData } from "@workadventure/map-editor";
import { CustomEntityDirection, type EditMapCommandMessage } from "@workadventure/messages";
import { get, type Unsubscriber } from "svelte/store";
import { v4 as uuidv4 } from "uuid";
import { LL } from "../../../../../i18n/i18n-svelte";
import { doorInHandStore, doorScreenBoxStore, doorSelectedStore } from "../../../../Stores/DoorStore";
import { showUndoToast } from "../../../../Stores/EditModeStore";
import { mapEditorVisibilityStore } from "../../../../Stores/MapEditorStore";
import { mobileLayoutStore } from "../../../../Stores/MobileLayoutStore";
import { withUploader } from "../../../../Components/MapEditor/EditMode/uploadOwner";
import { localUserStore } from "../../../../Connection/LocalUserStore";
import { loadDoorPicture } from "../../Doors/DoorView";
import { doorArea, doorImageUrl, doorOf, doorSize, doorStyle } from "../../Doors/doorStyles";
import type { GameScene } from "../../GameScene";
import { gameManager } from "../../GameManager";
import type { GameMapFrontWrapper } from "../../GameMap/GameMapFrontWrapper";
import { CreateAreaFrontCommand } from "../Commands/Area/CreateAreaFrontCommand";
import { DeleteAreaFrontCommand } from "../Commands/Area/DeleteAreaFrontCommand";
import { UpdateAreaFrontCommand } from "../Commands/Area/UpdateAreaFrontCommand";
import { UploadEntityFrontCommand } from "../Commands/Entity/UploadEntityFrontCommand";
import type { MapEditorModeManager } from "../MapEditorModeManager";
import { screenSpace } from "../ScreenSpace";
import { MapEditorTool } from "./MapEditorTool";
import type { AreaEditorTool } from "./AreaEditorTool";

/** A press that moves less than this is a tap, not a drag (in screen pixels). */
const DRAG_THRESHOLD = 8;
/** A tap places the door with its foot this far below the finger, so the strip people walk into is under it. */
const FOOT_BELOW_TAP = 16;

/** Without the keys that hold nothing: the map's messages can't carry an undefined value. */
function compact<T extends object>(value: T): T {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/**
 * The Doors tool: pick a door, tap the map, say where it goes. A door is an area with an exit that has a look, so
 * it saves, syncs, undoes and works for visitors as every exit does.
 */
export class DoorEditorTool extends MapEditorTool {
    private readonly scene: GameScene;
    private active = false;
    private press:
        | { x: number; y: number; worldX: number; worldY: number; doorId: string | undefined; dragging: boolean }
        | undefined;
    private ghost: Phaser.GameObjects.Image | undefined;
    private ghostPoint: { x: number; y: number } | undefined;
    private inHandUnsubscriber: Unsubscriber | undefined;

    constructor(
        private readonly mapEditorModeManager: MapEditorModeManager,
        private readonly areaEditorTool: AreaEditorTool
    ) {
        super();
        this.scene = mapEditorModeManager.getScene();
    }

    public activate(): void {
        this.active = true;
        this.scene.input.on(Phaser.Input.Events.POINTER_DOWN, this.pointerDown);
        this.scene.input.on(Phaser.Input.Events.POINTER_MOVE, this.pointerMove);
        this.scene.input.on(Phaser.Input.Events.POINTER_UP, this.pointerUp);
        this.inHandUnsubscriber = doorInHandStore.subscribe((look) => {
            this.destroyGhost();
            if (look) {
                doorSelectedStore.set(undefined);
                this.drawGhost();
            }
        });
    }

    public clear(): void {
        if (!this.active) return;
        this.active = false;
        this.scene.input.off(Phaser.Input.Events.POINTER_DOWN, this.pointerDown);
        this.scene.input.off(Phaser.Input.Events.POINTER_MOVE, this.pointerMove);
        this.scene.input.off(Phaser.Input.Events.POINTER_UP, this.pointerUp);
        this.inHandUnsubscriber?.();
        this.inHandUnsubscriber = undefined;
        this.press = undefined;
        doorInHandStore.set(undefined);
        doorSelectedStore.set(undefined);
        doorScreenBoxStore.set(undefined);
        this.destroyGhost();
        this.scene.markDirty();
    }

    public destroy(): void {
        this.clear();
    }

    public subscribeToGameMapFrontWrapperEvents(_gameMapFrontWrapper: GameMapFrontWrapper): void {}

    public handleIncomingCommandMessage(_editMapCommandMessage: EditMapCommandMessage): Promise<void> {
        return Promise.resolve();
    }

    public update(): void {
        const selected = get(doorSelectedStore);
        const box = selected ? this.areasManager()?.getDoorBox(selected) : undefined;
        const next = box ? screenSpace(this.scene).rect(box.x, box.y, box.width, box.height) : undefined;
        const last = get(doorScreenBoxStore);
        if (
            next?.x !== last?.x ||
            next?.y !== last?.y ||
            next?.width !== last?.width ||
            next?.height !== last?.height
        ) {
            doorScreenBoxStore.set(next);
        }
        // Undone, or removed by someone else.
        if (selected && !this.areaData(selected)) doorSelectedStore.set(undefined);
    }

    public handleKeyDownEvent(event: KeyboardEvent): void {
        if (event.key === "Escape") {
            if (get(doorInHandStore)) doorInHandStore.set(undefined);
            else doorSelectedStore.set(undefined);
            return;
        }
        const selected = get(doorSelectedStore);
        if (selected && (event.key === "Delete" || event.key === "Backspace")) {
            this.deleteDoor(selected);
        }
    }

    /** A door under the pointer is dragged to move it; anywhere else, the drag moves the view. */
    public canDragToLookAround(pointer: Phaser.Input.Pointer): boolean {
        return this.areasManager()?.getDoorAt(pointer.worldX, pointer.worldY) === undefined;
    }

    private areasManager() {
        return this.scene.getGameMapFrontWrapper().areasManager;
    }

    private areaData(areaId: string): AreaData | undefined {
        return this.scene.getGameMap().getGameMapAreas()?.getArea(areaId);
    }

    private pointerDown = (pointer: Phaser.Input.Pointer) => {
        if (pointer.rightButtonDown()) return;
        this.press = {
            x: pointer.x,
            y: pointer.y,
            worldX: pointer.worldX,
            worldY: pointer.worldY,
            doorId: get(doorInHandStore) ? undefined : this.areasManager()?.getDoorAt(pointer.worldX, pointer.worldY),
            dragging: false,
        };
    };

    private pointerMove = (pointer: Phaser.Input.Pointer) => {
        if (get(doorInHandStore) && !pointer.wasTouch) {
            this.ghostPoint = { x: pointer.worldX, y: pointer.worldY };
            this.drawGhost();
        }
        const press = this.press;
        if (!press?.doorId || !pointer.isDown) return;
        if (!press.dragging && Math.hypot(pointer.x - press.x, pointer.y - press.y) < DRAG_THRESHOLD) return;
        press.dragging = true;
        doorSelectedStore.set(press.doorId);
        const { dx, dy } = this.dragDistance(pointer, press);
        this.areasManager()?.dragDoor(press.doorId, dx, dy);
    };

    private dragDistance(pointer: Phaser.Input.Pointer, press: { worldX: number; worldY: number }) {
        return { dx: Math.round(pointer.worldX - press.worldX), dy: Math.round(pointer.worldY - press.worldY) };
    }

    private pointerUp = (pointer: Phaser.Input.Pointer) => {
        const press = this.press;
        this.press = undefined;
        if (!press) return;
        if (press.doorId && press.dragging) {
            const { dx, dy } = this.dragDistance(pointer, press);
            this.moveDoor(press.doorId, dx, dy);
            return;
        }
        // A drag that moved the view is not a tap on what it ended over.
        if (this.mapEditorModeManager.isDraggingToLookAround) return;
        if (get(doorInHandStore)) {
            this.placeDoor(pointer.worldX, pointer.worldY);
            return;
        }
        const doorId = this.areasManager()?.getDoorAt(pointer.worldX, pointer.worldY);
        doorSelectedStore.set(doorId);
        if (doorId) mapEditorVisibilityStore.set(true);
    };

    private drawGhost(): void {
        const look = get(doorInHandStore);
        const point = this.ghostPoint;
        if (!look || !point) return;
        const key = loadDoorPicture(this.scene, doorImageUrl(look), () => this.drawGhost());
        if (key === undefined) return;
        const size = doorSize(look, this.scene.textures.get(key).getSourceImage());
        this.ghost ??= this.scene.add.image(0, 0, key).setOrigin(0.5, 1).setAlpha(0.6);
        this.ghost
            .setTexture(key)
            .setPosition(point.x, point.y + FOOT_BELOW_TAP)
            .setDisplaySize(size.width, size.height)
            .setDepth(Number.MAX_SAFE_INTEGER);
        this.scene.markDirty();
    }

    private destroyGhost(): void {
        this.ghost?.destroy();
        this.ghost = undefined;
        this.scene.markDirty();
    }

    /** Placing or moving a door onto yourself must not send you through it: it waits until you walk in again. */
    private keepPlayerHere(area: AreaData): void {
        const player = this.scene.CurrentPlayer;
        if (
            player.x >= area.x &&
            player.x <= area.x + area.width &&
            player.y >= area.y &&
            player.y <= area.y + area.height &&
            !this.scene.landingAreas.some((landing) => landing.id === area.id)
        ) {
            this.scene.landingAreas.push(area);
        }
    }

    private placeDoor(x: number, y: number): void {
        const look = get(doorInHandStore);
        if (!look) return;
        const names = get(LL).mapEditor.edit.doors.styles;
        const style = doorStyle(look.style);
        const area: AreaData = {
            id: uuidv4(),
            name: style ? names[style.id]() : names.own(),
            visible: true,
            ...doorArea(look, x, y + FOOT_BELOW_TAP),
            properties: [{ id: uuidv4(), type: "exit", url: "", areaName: "", door: compact(look) }],
        };
        this.keepPlayerHere(area);
        doorInHandStore.set(undefined);
        this.mapEditorModeManager
            .executeCommand(
                new CreateAreaFrontCommand(
                    this.scene.getGameMap(),
                    area,
                    undefined,
                    this.areaEditorTool,
                    true,
                    this.scene.getGameMapFrontWrapper()
                )
            )
            .then(() => {
                if (!this.active) return;
                doorSelectedStore.set(area.id);
                // The panel was tucked away on a phone so the map could be tapped.
                if (get(mobileLayoutStore)) mapEditorVisibilityStore.set(true);
            })
            .catch((e) => console.error(e));
    }

    private sendUpdate(areaId: string, change: Partial<AreaData>): void {
        this.mapEditorModeManager
            .executeCommand(
                new UpdateAreaFrontCommand(
                    this.scene.getGameMap(),
                    { ...change, id: areaId },
                    undefined,
                    undefined,
                    this.areaEditorTool,
                    this.scene.getGameMapFrontWrapper()
                )
            )
            .catch((e) => console.error(e));
    }

    /** Changes where a door goes or how it looks. */
    public changeDoor(areaId: string, change: { url?: string; areaName?: string; door?: Partial<DoorLook> }): void {
        const area = this.areaData(areaId);
        const exit = area && doorOf(area);
        if (!area || !exit) return;
        const door = compact({ ...exit.door, ...change.door });
        const next: ExitPropertyData = compact({ ...exit, ...change, door });
        // A new size or picture keeps the door standing where it was.
        const box = doorArea(door, area.x + area.width / 2, area.y + area.height);
        this.keepPlayerHere({ ...area, ...box });
        this.sendUpdate(areaId, {
            ...box,
            properties: area.properties.map((property) => (property.id === exit.id ? next : property)),
        });
    }

    public turnDoor(areaId: string): void {
        const area = this.areaData(areaId);
        const exit = area && doorOf(area);
        if (!exit) return;
        this.changeDoor(areaId, { door: { turned: !exit.door.turned } });
    }

    private moveDoor(areaId: string, dx: number, dy: number): void {
        const area = this.areaData(areaId);
        if (!area || (dx === 0 && dy === 0)) {
            this.areasManager()?.dragDoor(areaId);
            return;
        }
        const moved = { ...area, x: area.x + dx, y: area.y + dy };
        this.keepPlayerHere(moved);
        this.sendUpdate(areaId, { x: moved.x, y: moved.y });
    }

    public deleteDoor(areaId: string): void {
        if (!this.areaData(areaId)) return;
        doorSelectedStore.set(undefined);
        this.mapEditorModeManager
            .executeCommand(
                new DeleteAreaFrontCommand(
                    this.scene.getGameMap(),
                    areaId,
                    undefined,
                    this.areaEditorTool,
                    this.scene.getGameMapFrontWrapper()
                )
            )
            .then(() => showUndoToast(get(LL).mapEditor.edit.doors.removed()))
            .catch((e) => console.error(e));
    }

    /** Uploads a picture of one's own the way Objects does, and returns its address. */
    public async addDoorPicture(file: File, tag: string): Promise<string> {
        const id = uuidv4();
        const imagePath = `${id}-${file.name}`;
        const message = {
            id,
            file: new Uint8Array(await file.arrayBuffer()),
            direction: CustomEntityDirection.Down,
            name: file.name.replace(/\.[a-z0-9]+$/i, ""),
            tags: [tag],
            imagePath,
            color: "",
        };
        await this.mapEditorModeManager.executeCommand(
            new UploadEntityFrontCommand(
                withUploader(message, [], {
                    uuid: localUserStore.getLocalUser()?.uuid,
                    name: gameManager.getPlayerName() ?? "",
                    canEditMap: this.scene.connection?.userCanEdit ?? false,
                    tags: this.scene.connection?.getAllTags() ?? [],
                }),
                this.scene.getGameMapFrontWrapper().getEntitiesManager(),
                this.scene.getEntitiesCollectionsManager()
            )
        );
        return new URL(imagePath, this.scene.getCustomEntityCollectionUrl()).toString();
    }
}
