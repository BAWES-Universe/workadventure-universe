import type { AreaData, EntityData, WAMEntityData } from "@workadventure/map-editor";
import * as Sentry from "@sentry/svelte";
import type { EditMapCommandMessage } from "@workadventure/messages";
import type { Unsubscriber } from "svelte/store";
import { get } from "svelte/store";
import { v4 as uuidv4 } from "uuid";
import { screenSpace } from "../ScreenSpace";
import {
    mapEditorCopiedEntityDataPropertiesStore,
    mapEditorDeleteCustomEntityEventStore,
    mapEditorEntityFileDroppedStore,
    mapEditorEntityModeStore,
    mapEditorEntityUploadEventStore,
    mapEditorModifyCustomEntityEventStore,
    mapEditorReplaceCustomEntityPictureEventStore,
    mapEditorSelectedEntityPrefabStore,
    mapEditorSelectedEntityStore,
    mapEditorVisibilityStore,
} from "../../../../Stores/MapEditorStore";
import { TexturesHelper } from "../../../Helpers/TexturesHelper";
import { CopyEntityEventData, EntitiesManagerEvent } from "../../GameMap/EntitiesManager";
import { CreateEntityFrontCommand } from "../Commands/Entity/CreateEntityFrontCommand";
import { DeleteCustomEntityFrontCommand } from "../Commands/Entity/DeleteCustomEntityFrontCommand";
import { DeleteEntityFrontCommand } from "../Commands/Entity/DeleteEntityFrontCommand";
import { ModifyCustomEntityFrontCommand } from "../Commands/Entity/ModifyCustomEntityFrontCommand";
import { UpdateEntityFrontCommand } from "../Commands/Entity/UpdateEntityFrontCommand";
import { UploadEntityFrontCommand } from "../Commands/Entity/UploadEntityFrontCommand";
import { ReplaceCustomEntityPictureFrontCommand } from "../Commands/Entity/ReplaceCustomEntityPictureFrontCommand";
import type { MapEditorModeManager } from "../MapEditorModeManager";
import { AreaPreview } from "../../../Components/MapEditor/AreaPreview";
import type { Entity } from "../../../ECS/Entity";
import { editObjectsViewStore, editRecentObjectsStore, editTouchPreviewStore } from "../../../../Stores/EditModeStore";
import { withUploader } from "../../../../Components/MapEditor/EditMode/uploadOwner";
import type { Viewer } from "../../../../Components/MapEditor/EditMode/uploadOwner";
import { localUserStore } from "../../../../Connection/LocalUserStore";
import { gameManager } from "../../GameManager";
import { EntityRelatedEditorTool } from "./EntityRelatedEditorTool";

export class EntityEditorTool extends EntityRelatedEditorTool {
    private handleUpdateEntity: (entityData: EntityData) => void;
    private handleCopyEntity: (data: CopyEntityEventData) => void;
    /**
     * Visual representations of map Areas objects
     */
    protected areaPreviews: AreaPreview[] = [];

    protected ctrlKey?: Phaser.Input.Keyboard.Key;
    protected shiftKey?: Phaser.Input.Keyboard.Key;
    protected pointerMoveEventHandler!: (
        pointer: Phaser.Input.Pointer,
        gameObjects: Phaser.GameObjects.GameObject[]
    ) => void;
    protected pointerDownEventHandler!: (
        pointer: Phaser.Input.Pointer,
        gameObjects: Phaser.GameObjects.GameObject[]
    ) => void;

    protected mapEditorEntityUploadStoreUnsubscriber: Unsubscriber | undefined;
    protected mapEditorModifyCustomEntityEventStoreUnsubscriber: Unsubscriber | undefined;
    protected mapEditorDeleteCustomEntityEventStoreUnsubscriber: Unsubscriber | undefined;
    protected mapEditorReplaceCustomEntityPictureEventStoreUnsubscriber: Unsubscriber | undefined;

    constructor(mapEditorModeManager: MapEditorModeManager) {
        super(mapEditorModeManager);
        this.shiftKey = this.scene.input.keyboard?.addKey(Phaser.Input.Keyboard.KeyCodes.SHIFT);
        this.ctrlKey = this.scene.input.keyboard?.addKey(Phaser.Input.Keyboard.KeyCodes.CTRL);

        this.handleUpdateEntity = this.updateEntity.bind(this);
        this.handleCopyEntity = this.copyEntity.bind(this);
    }

    public activate(): void {
        super.activate();
        // The areas stay out of sight here: the page draws them as faded frames with their names (AreaFrames, quiet).
        this.createAreaPreviews();
        this.subscribeToEntityUpload();
        this.subscribeToModifyCustomEntityEventStore();
        this.subscribeToDeleteCustomEntityEventStore();
        this.subscribeToReplaceCustomEntityPictureEventStore();

        this.bindEventHandlers();
        this.bindEntitiesManagerEventHandlers();
    }

    public update(time: number, dt: number): void {
        super.update(time, dt);
        // The "Tap again to place" pill follows the preview when the map is dragged underneath it.
        if (this.touchPreviewWaiting) {
            this.publishTouchPreview();
        }
        // With a finger, the preview stays hidden until a tap puts it somewhere: it has no pointer to follow.
        if (
            this.entityPrefabPreview?.visible &&
            !this.touchPreviewWaiting &&
            !this.touchDraggingPreview &&
            this.scene.input.activePointer.wasTouch
        ) {
            this.entityPrefabPreview.setVisible(false);
            this.scene.markDirty();
        }
    }

    protected cleanPreview(): void {
        super.cleanPreview();
        this.touchPreviewWaiting = false;
        this.touchDraggingPreview = false;
        this.touchDownOnPreview = false;
        this.mouseDownPlacing = false;
        editTouchPreviewStore.set(undefined);
    }

    public clear(): void {
        super.clear();
        this.setAreaPreviewsVisibility(false);
        this.deleteAreaPreview();
        this.unbindEventHandlers();
        this.unsubscribeStore();
        this.unbindEntitiesManagerEventHandlers();
    }

    /**
     * React on commands coming from the outside
     */
    public async handleIncomingCommandMessage(editMapCommandMessage: EditMapCommandMessage): Promise<void> {
        const commandId = editMapCommandMessage.id;
        switch (editMapCommandMessage.editMapMessage?.message?.$case) {
            case "createEntityMessage": {
                const createEntityMessage = editMapCommandMessage.editMapMessage?.message.createEntityMessage;
                const entityPrefab = await this.scene
                    .getEntitiesCollectionsManager()
                    .getEntityPrefab(createEntityMessage.collectionName, createEntityMessage.prefabId);

                if (!entityPrefab) {
                    console.warn(
                        `NO PREFAB WAS FOUND FOR: ${createEntityMessage.collectionName} ${createEntityMessage.prefabId}`
                    );
                    return;
                }

                TexturesHelper.loadEntityImage(this.scene, entityPrefab.imagePath, entityPrefab.imagePath)
                    .then(() => {
                        this.entitiesManager
                            .getEntities()
                            .get(createEntityMessage.id)
                            ?.setTexture(entityPrefab.imagePath);
                    })
                    .catch((reason) => {
                        console.warn(reason);
                    });

                const entityData: WAMEntityData = {
                    x: createEntityMessage.x,
                    y: createEntityMessage.y,
                    prefabRef: {
                        id: entityPrefab.id,
                        collectionName: entityPrefab.collectionName,
                    },
                    properties: createEntityMessage.properties,
                    name: createEntityMessage.name,
                };
                // execute command locally
                await this.mapEditorModeManager.executeLocalCommand(
                    new CreateEntityFrontCommand(
                        this.scene.getGameMap(),
                        createEntityMessage.id,
                        entityData,
                        commandId,
                        this.entitiesManager,
                        { width: createEntityMessage.width, height: createEntityMessage.height }
                    )
                );
                break;
            }
            case "deleteEntityMessage": {
                const id = editMapCommandMessage.editMapMessage?.message.deleteEntityMessage.id;
                await this.mapEditorModeManager.executeLocalCommand(
                    new DeleteEntityFrontCommand(this.scene.getGameMap(), id, commandId, this.entitiesManager)
                );
                break;
            }
            case "modifyEntityMessage": {
                const modifyEntityMessage = editMapCommandMessage.editMapMessage?.message.modifyEntityMessage;
                await this.mapEditorModeManager.executeLocalCommand(
                    new UpdateEntityFrontCommand(
                        this.scene.getGameMap(),
                        modifyEntityMessage.id,
                        {
                            ...modifyEntityMessage,
                            properties: modifyEntityMessage.modifyProperties
                                ? modifyEntityMessage.properties
                                : undefined,
                        },
                        commandId,
                        undefined,
                        this.entitiesManager,
                        this.scene
                    )
                );
                break;
            }
            case "uploadEntityMessage": {
                const uploadEntityMessage = editMapCommandMessage.editMapMessage?.message.uploadEntityMessage;
                await this.mapEditorModeManager.executeLocalCommand(
                    new UploadEntityFrontCommand(
                        uploadEntityMessage,
                        this.entitiesManager,
                        this.scene.getEntitiesCollectionsManager()
                    )
                );
                break;
            }
            case "modifyCustomEntityMessage": {
                const modifyCustomEntityMessage =
                    editMapCommandMessage.editMapMessage?.message.modifyCustomEntityMessage;
                await this.mapEditorModeManager.executeLocalCommand(
                    new ModifyCustomEntityFrontCommand(
                        modifyCustomEntityMessage,
                        this.scene.getEntitiesCollectionsManager(),
                        this.scene.getGameMapFrontWrapper(),
                        this.entitiesManager
                    )
                );
                break;
            }
            case "replaceCustomEntityPictureMessage": {
                await this.mapEditorModeManager.executeLocalCommand(
                    new ReplaceCustomEntityPictureFrontCommand(
                        editMapCommandMessage.editMapMessage.message.replaceCustomEntityPictureMessage,
                        this.scene.getCustomEntityCollectionUrl(),
                        this.entitiesManager,
                        this.scene.getEntitiesCollectionsManager(),
                        editMapCommandMessage.id
                    )
                );
                break;
            }
            case "deleteCustomEntityMessage": {
                const deleteCustomEntityMessage =
                    editMapCommandMessage.editMapMessage?.message.deleteCustomEntityMessage;
                await this.mapEditorModeManager.executeLocalCommand(
                    new DeleteCustomEntityFrontCommand(
                        deleteCustomEntityMessage,
                        this.scene.getGameMap(),
                        this.entitiesManager,
                        this.scene.getEntitiesCollectionsManager()
                    )
                );
                break;
            }
        }
    }

    public destroy() {
        super.destroy();
        this.unbindEventHandlers();
        this.unbindEntitiesManagerEventHandlers();
        this.unsubscribeStore();
        this.setAreaPreviewsVisibility(false);
        this.deleteAreaPreview();
    }

    protected bindEntitiesManagerEventHandlers(): void {
        this.entitiesManager.on(EntitiesManagerEvent.UpdateEntity, this.handleUpdateEntity);
        this.entitiesManager.on(EntitiesManagerEvent.CopyEntity, this.handleCopyEntity);
    }

    protected bindEventHandlers() {
        this.pointerMoveEventHandler = (pointer: Phaser.Input.Pointer, gameObjects: Phaser.GameObjects.GameObject[]) =>
            this.handlePointerMoveEvent(pointer, gameObjects);
        this.scene.input.on(Phaser.Input.Events.POINTER_MOVE, this.pointerMoveEventHandler);

        this.pointerDownEventHandler = (pointer: Phaser.Input.Pointer, gameObjects: Phaser.GameObjects.GameObject[]) =>
            this.handlePointerDownEvent(pointer, gameObjects);
        this.scene.input.on(Phaser.Input.Events.POINTER_DOWN, this.pointerDownEventHandler);
        this.scene.input.on(Phaser.Input.Events.POINTER_UP, this.pointerUpHandler);

        this.shiftKey?.on(Phaser.Input.Keyboard.Events.DOWN, () => {
            this.changePreviewTint();
        });

        this.shiftKey?.on(Phaser.Input.Keyboard.Events.UP, () => {
            this.changePreviewTint();
        });
    }

    private viewer(): Viewer {
        return {
            uuid: localUserStore.getLocalUser()?.uuid,
            name: gameManager.getPlayerName() ?? "",
            canEditMap: this.scene.connection?.userCanEdit ?? false,
            tags: this.scene.connection?.getAllTags() ?? [],
        };
    }

    protected subscribeToEntityUpload() {
        this.mapEditorEntityUploadStoreUnsubscriber = mapEditorEntityUploadEventStore.subscribe(
            (uploadEntityMessage) => {
                if (uploadEntityMessage) {
                    (async () => {
                        await this.mapEditorModeManager.executeCommand(
                            new UploadEntityFrontCommand(
                                withUploader(
                                    uploadEntityMessage,
                                    get(
                                        this.scene.getEntitiesCollectionsManager().getEntitiesPrefabsVariantStore()
                                    ).flatMap((variant) => variant.prefabs),
                                    this.viewer()
                                ),
                                this.entitiesManager,
                                this.scene.getEntitiesCollectionsManager()
                            )
                        );
                        mapEditorEntityUploadEventStore.set(undefined);
                    })().catch((e) => {
                        console.error(e);
                        Sentry.captureException(e);
                    });
                }
            }
        );
    }

    protected subscribeToModifyCustomEntityEventStore() {
        this.mapEditorModifyCustomEntityEventStoreUnsubscriber = mapEditorModifyCustomEntityEventStore.subscribe(
            (modifyCustomEntityMessage) => {
                if (modifyCustomEntityMessage) {
                    (async () => {
                        await this.mapEditorModeManager.executeCommand(
                            new ModifyCustomEntityFrontCommand(
                                modifyCustomEntityMessage,
                                this.scene.getEntitiesCollectionsManager(),
                                this.scene.getGameMapFrontWrapper(),
                                this.entitiesManager
                            )
                        );
                        mapEditorModifyCustomEntityEventStore.set(undefined);
                    })().catch((e) => {
                        console.error(e);
                        Sentry.captureException(e);
                    });
                }
            }
        );
    }

    /** Sent only: the object changes when map-storage answers, since the new picture is not there before that. */
    protected subscribeToReplaceCustomEntityPictureEventStore() {
        this.mapEditorReplaceCustomEntityPictureEventStoreUnsubscriber =
            mapEditorReplaceCustomEntityPictureEventStore.subscribe((message) => {
                if (!message) return;
                this.scene.connection?.emitMapEditorReplaceCustomEntityPicture(uuidv4(), message);
                mapEditorReplaceCustomEntityPictureEventStore.set(undefined);
            });
    }

    protected subscribeToDeleteCustomEntityEventStore() {
        this.mapEditorDeleteCustomEntityEventStoreUnsubscriber = mapEditorDeleteCustomEntityEventStore.subscribe(
            (deleteCustomEntityMessage) => {
                if (deleteCustomEntityMessage) {
                    (async () => {
                        const command = new DeleteCustomEntityFrontCommand(
                            deleteCustomEntityMessage,
                            this.scene.getGameMap(),
                            this.entitiesManager,
                            this.scene.getEntitiesCollectionsManager()
                        );
                        if (this.scene.connection?.userCanEdit && !deleteCustomEntityMessage.wholeUpload) {
                            await this.mapEditorModeManager.executeCommand(command);
                        } else if (this.scene.connection) {
                            // Deleting a whole upload (#1690) goes through map-storage for everyone: it either
                            // removes every copy in every room or nothing, so this room only loses the upload once
                            // map-storage has answered.
                            // An uploader's delete (#1628) waits for map-storage: it may still refuse it because of a
                            // copy in another room, and the room only loses the object once it is really gone.
                            command.emitEvent(this.scene.connection);
                        }
                        mapEditorDeleteCustomEntityEventStore.set(undefined);
                    })().catch((e) => {
                        console.error(e);
                        Sentry.captureException(e);
                    });
                }
            }
        );
    }

    protected handlePointerMoveEvent(
        pointer: Phaser.Input.Pointer,
        gameObjects: Phaser.GameObjects.GameObject[]
    ): void {
        // TODO: add shadow when moving into the area
        // .setDropShadow(4, 4, 0x000000);
        if (!this.entityPrefabPreview || !this.entityPrefab) {
            return;
        }

        // With a finger, the preview waits where it was tapped and only follows a drag that started on it.
        if (pointer.wasTouch) {
            if (!this.touchDraggingPreview || !pointer.isDown) return;
        }
        this.movePreviewTo(pointer.worldX, pointer.worldY);
        if (pointer.wasTouch) this.publishTouchPreview();
    }

    /** Move the preview to a world position, snapping to the tile grid when the object or Shift asks for it. */
    private movePreviewTo(worldX: number, worldY: number): void {
        if (!this.entityPrefabPreview || !this.entityPrefab) {
            return;
        }
        if (this.entityPrefab.collisionGrid || this.shiftKey?.isDown) {
            const offset = this.getEntityPrefabAlignWithGridOffset();
            this.entityPrefabPreview.setPosition(
                Math.floor(worldX / 32) * 32 + offset.x,
                Math.floor(worldY / 32) * 32 + offset.y
            );
        } else {
            this.entityPrefabPreview.setPosition(Math.floor(worldX), Math.floor(worldY));
        }
        this.entityPrefabPreview.setDepth(
            this.entityPrefabPreview.y +
                this.entityPrefabPreview.displayHeight * 0.5 +
                (this.entityPrefab.depthOffset ?? 0)
        );
        this.changePreviewTint();
    }

    // Placing with a finger: the first tap puts the preview down, a drag on it moves it, a tap on it (or Done) places it.
    private touchPreviewWaiting = false;
    private touchDraggingPreview = false;
    private touchDownOnPreview = false;
    /** A left press with a mouse while placing: the release places unless the press dragged the map. */
    private mouseDownPlacing = false;

    /** Where the waiting preview is on screen, for the "Tap again to place" pill. */
    private publishTouchPreview(): void {
        if (!this.entityPrefabPreview || !this.touchPreviewWaiting) {
            editTouchPreviewStore.set(undefined);
            return;
        }
        const topLeft = this.entityPrefabPreview.getTopLeft();
        const next = screenSpace(this.scene).rect(
            topLeft.x ?? 0,
            topLeft.y ?? 0,
            this.entityPrefabPreview.displayWidth,
            this.entityPrefabPreview.displayHeight
        );
        const last = get(editTouchPreviewStore);
        if (
            last &&
            last.x === next.x &&
            last.y === next.y &&
            last.width === next.width &&
            last.height === next.height
        ) {
            return;
        }
        editTouchPreviewStore.set(next);
    }

    private isPointerOnPreview(pointer: Phaser.Input.Pointer): boolean {
        if (!this.entityPrefabPreview || !this.touchPreviewWaiting) return false;
        const bounds = this.entityPrefabPreview.getBounds();
        // A finger is wider than the picture: a tap just beside a thin object still counts.
        const margin = 12 / screenSpace(this.scene).scale;
        return (
            pointer.worldX >= bounds.left - margin &&
            pointer.worldX <= bounds.right + margin &&
            pointer.worldY >= bounds.top - margin &&
            pointer.worldY <= bounds.bottom + margin
        );
    }

    /** A finger on the waiting preview drags the preview, not the map. */
    public canDragToLookAround(pointer: Phaser.Input.Pointer): boolean {
        return !(pointer.wasTouch && this.isPointerOnPreview(pointer));
    }

    /** Stop placing: the "Done" of the placing bar. */
    public stopPlacing(): void {
        this.cleanPreview();
    }

    /** Put a copy of an object right beside it (the "Copy" action). */
    public duplicateEntity(entity: Entity): void {
        const data = entity.getEntityData();
        const step = Math.max(32, Math.ceil(entity.displayWidth / 32) * 32);
        this.copyEntity({
            position: { x: data.x + step, y: data.y },
            prefabRef: data.prefabRef,
            properties: structuredClone(data.properties ?? []),
            entityDimensions: { width: entity.width, height: entity.height },
        });
    }

    /** Place the waiting preview where it is (the "Done" of the placing bar, or a tap on the preview). */
    public placeWaitingPreview(): void {
        if (!this.entityPrefabPreview || !this.entityPrefab || !this.touchPreviewWaiting) return;
        this.placePreview();
    }

    private readonly pointerUpHandler = (pointer: Phaser.Input.Pointer) => {
        if (!pointer.wasTouch) {
            const placing = this.mouseDownPlacing;
            this.mouseDownPlacing = false;
            if (!placing || !this.entityPrefabPreview || !this.entityPrefab) return;
            // A press that dragged (the map, or from an object on it) is not a click: nothing is placed.
            if (this.mapEditorModeManager.isDraggingToLookAround || pointer.getDistance() > 8) return;
            if (!this.canEntityBePlaced()) {
                // Show why nothing was placed: the preview turns red where it cannot go.
                this.changePreviewTint();
                return;
            }
            this.placePreview();
            return;
        }
        const wasDraggingPreview = this.touchDraggingPreview;
        const downOnPreview = this.touchDownOnPreview;
        this.touchDraggingPreview = false;
        this.touchDownOnPreview = false;
        if (!this.entityPrefabPreview || !this.entityPrefab) return;
        const dragged = pointer.getDistance() > 8;
        if (downOnPreview && !dragged) {
            // A tap on the waiting preview places it.
            this.placePreview();
            return;
        }
        if (wasDraggingPreview) {
            this.publishTouchPreview();
            return;
        }
        if (dragged || this.mapEditorModeManager.isDraggingToLookAround) return;
        // A tap on the empty map puts the preview there, or moves it there, without placing it.
        if (pointer.downElement?.tagName !== "CANVAS") return;
        this.movePreviewTo(pointer.worldX, pointer.worldY);
        this.entityPrefabPreview.setVisible(true);
        this.touchPreviewWaiting = true;
        this.publishTouchPreview();
    };

    protected changePreviewTint(): void {
        if (!this.entityPrefabPreview || !this.entityPrefab) {
            return;
        }
        if (!this.canEntityBePlaced()) {
            this.entityPrefabPreview.setTint(0xff0000);
        } else {
            if (this.shiftKey?.isDown) {
                this.entityPrefabPreview.setTint(0xffa500);
            } else {
                this.entityPrefabPreview.clearTint();
            }
        }
        this.scene.markDirty();
    }

    protected handlePointerDownEvent(
        pointer: Phaser.Input.Pointer,
        gameObjects: Phaser.GameObjects.GameObject[]
    ): void {
        if (get(mapEditorEntityModeStore) === "EDIT" && gameObjects.length === 0) {
            mapEditorEntityModeStore.set("ADD");
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
            mapEditorSelectedEntityStore.set(undefined);
        }

        // Nothing to place: a tap on the map, an area included, is left alone. The Objects tool only acts on objects.
        if (!this.entityPrefabPreview || !this.entityPrefab) {
            return;
        }

        if (pointer.wasTouch) {
            // Nothing is placed on the way down: see touchPointerUpHandler.
            this.touchDownOnPreview = this.isPointerOnPreview(pointer);
            this.touchDraggingPreview = this.touchDownOnPreview;
            return;
        }

        if (pointer.rightButtonDown()) {
            this.cleanPreview();
            return;
        }
        // Nothing is placed on the way down with a mouse either: the same press may turn into a drag that pans the
        // map, and an object must not be left where the drag started. The release places (pointerUpHandler).
        this.mouseDownPlacing = pointer.leftButtonDown();
    }

    /** Create the object where the preview is, and keep placing. */
    private placePreview(): void {
        if (!this.entityPrefabPreview || !this.entityPrefab) {
            return;
        }
        if (!this.canEntityBePlaced()) {
            this.changePreviewTint();
            return;
        }
        const x = Math.floor(this.entityPrefabPreview.x);
        const y = Math.floor(this.entityPrefabPreview.y);

        const entityId = uuidv4();

        const properties = get(mapEditorCopiedEntityDataPropertiesStore);

        const entityData: WAMEntityData = {
            x: Math.floor(x - this.entityPrefabPreview.displayWidth * 0.5),
            y: Math.floor(y - this.entityPrefabPreview.displayHeight * 0.5),
            prefabRef: this.entityPrefab,
            properties: properties ?? [],
            name: properties?.find((p) => p.type === "openFile")?.name ?? undefined,
        };

        editRecentObjectsStore.add(this.entityPrefab);
        this.touchPreviewWaiting = false;
        this.publishTouchPreview();
        this.mapEditorModeManager
            .executeCommand(
                new CreateEntityFrontCommand(
                    this.scene.getGameMap(),
                    entityId,
                    entityData,
                    undefined,
                    this.entitiesManager,
                    { width: this.entityPrefabPreview.width, height: this.entityPrefabPreview.height }
                )
            )
            .then(() => {
                const openEntity = this.entitiesManager.getEntities().get(entityId);
                if (get(mapEditorEntityFileDroppedStore)) {
                    // A dropped file is placed once: placing ends and the new object's settings open, with the file
                    // in them, as the old editor did.
                    mapEditorEntityFileDroppedStore.set(false);
                    mapEditorCopiedEntityDataPropertiesStore.set(undefined);
                    mapEditorSelectedEntityPrefabStore.set(undefined);
                    mapEditorEntityModeStore.set("EDIT");
                    mapEditorSelectedEntityStore.set(openEntity);
                    editObjectsViewStore.set("settings");
                    mapEditorVisibilityStore.set(true);
                }
            })
            .catch((e) => console.error(e));
    }

    /**
     * A file dropped on the map in edit mode: its object goes where the file was dropped (window CSS pixels), once its
     * picture is loaded. Where it cannot go, it stays in hand there, red, to be put down like any other object.
     */
    public async placeDroppedFileAt(clientX: number, clientY: number): Promise<void> {
        const entityPrefab = this.entityPrefab;
        if (!entityPrefab) {
            return;
        }
        await TexturesHelper.loadEntityImage(this.scene, entityPrefab.imagePath, entityPrefab.imagePath);
        if (this.entityPrefab !== entityPrefab) {
            return;
        }
        if (!this.entityPrefabPreview) {
            this.entityPrefabPreview = this.scene.add.image(0, 0, entityPrefab.imagePath);
        }
        const view = this.scene.cameras.main.worldView;
        const canvas = this.scene.game.canvas.getBoundingClientRect();
        const scale = view.width > 0 && canvas.width > 0 ? canvas.width / view.width : this.scene.cameras.main.zoom;
        this.movePreviewTo(view.x + (clientX - canvas.left) / scale, view.y + (clientY - canvas.top) / scale);
        this.entityPrefabPreview.setVisible(true);
        this.scene.markDirty();
        this.placePreview();
    }

    protected unbindEventHandlers(): void {
        this.scene.input.off(Phaser.Input.Events.POINTER_MOVE, this.pointerMoveEventHandler);
        this.shiftKey?.off(Phaser.Input.Keyboard.Events.DOWN);
        this.shiftKey?.off(Phaser.Input.Keyboard.Events.UP);
        this.scene.input.off(Phaser.Input.Events.POINTER_DOWN, this.pointerDownEventHandler);
        this.scene.input.off(Phaser.Input.Events.POINTER_UP, this.pointerUpHandler);
        this.touchPreviewWaiting = false;
        this.touchDraggingPreview = false;
        editTouchPreviewStore.set(undefined);
    }

    protected unbindEntitiesManagerEventHandlers(): void {
        this.entitiesManager.off(EntitiesManagerEvent.UpdateEntity, this.handleUpdateEntity);
        this.entitiesManager.off(EntitiesManagerEvent.CopyEntity, this.handleCopyEntity);
    }

    protected createAreaPreviews(): AreaPreview[] {
        this.areaPreviews = [];
        const areaConfigs = this.scene.getGameMapFrontWrapper().getAreas();

        if (areaConfigs) {
            for (const config of Array.from(areaConfigs.values())) {
                this.createAreaPreview(config);
            }
        }

        this.setAreaPreviewsVisibility(false);

        return this.areaPreviews;
    }

    protected createAreaPreview(areaConfig: AreaData): AreaPreview {
        const areaPreview = new AreaPreview(
            this.scene,
            structuredClone(areaConfig),
            false,
            this.shiftKey,
            this.ctrlKey
        );
        this.areaPreviews.push(areaPreview);
        return areaPreview;
    }

    protected setAreaPreviewsVisibility(visible: boolean): void {
        // NOTE: I would really like to use Phaser Layers here but it seems that there's a problem with Areas still being
        //       interactive when we hide whole Layer and thus forEach is needed.
        this.areaPreviews.forEach((area) => area.setVisible(visible));
    }

    protected deleteAreaPreview(): void {
        this.areaPreviews.forEach((preview) => preview.destroy());
    }

    protected getAreasFromPosition(x: number, y: number): AreaData[] {
        const areasPreview = this.scene.getGameMapFrontWrapper().getAreas();
        if (!areasPreview) {
            return [];
        }
        return Array.from(areasPreview.values()).filter((area: AreaData) => {
            return x >= area.x && x <= area.x + area.width && y >= area.y && y <= area.y + area.height;
        });
    }

    private canEntityBePlaced(): boolean {
        const gameMapFrontWrapper = this.scene.getGameMapFrontWrapper();
        if (!this.entityPrefabPreview || !this.entityPrefab) {
            return false;
        }
        return gameMapFrontWrapper.canEntityBePlacedOnMap(
            this.entityPrefabPreview.getTopLeft(),
            this.entityPrefabPreview.displayWidth,
            this.entityPrefabPreview.displayHeight,
            this.entityPrefab.collisionGrid,
            undefined,
            this.shiftKey?.isDown
        );
    }

    private updateEntity(entityData: EntityData) {
        // Create commande to update entity data
        this.mapEditorModeManager
            .executeCommand(
                new UpdateEntityFrontCommand(
                    this.scene.getGameMap(),
                    entityData.id,
                    {
                        ...entityData,
                    },
                    undefined,
                    undefined,
                    this.entitiesManager,
                    this.scene
                )
            )
            .catch((e) => console.error(e));
    }

    private copyEntity = (data: CopyEntityEventData) => {
        if (!CopyEntityEventData.parse(data)) {
            return;
        }
        const entityData: WAMEntityData = {
            x: data.position.x,
            y: data.position.y,
            prefabRef: data.prefabRef,
            properties: data.properties ?? [],
        };
        this.mapEditorModeManager
            .executeCommand(
                new CreateEntityFrontCommand(
                    this.scene.getGameMap(),
                    undefined,
                    entityData,
                    undefined,
                    this.entitiesManager,
                    data.entityDimensions
                )
            )
            .catch((e) => console.error(e));
        this.cleanPreview();
    };

    private unsubscribeStore() {
        this.mapEditorEntityUploadStoreUnsubscriber?.();
        this.mapEditorModifyCustomEntityEventStoreUnsubscriber?.();
        this.mapEditorDeleteCustomEntityEventStoreUnsubscriber?.();
        this.mapEditorReplaceCustomEntityPictureEventStoreUnsubscriber?.();
    }
}
