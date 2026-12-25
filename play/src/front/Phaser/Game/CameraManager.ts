import { get } from "svelte/store";
import { mapEditorModeStore } from "../../Stores/MapEditorStore";
import { Easing } from "../../types";
import { HtmlUtils } from "../../WebRtc/HtmlUtils";
import { mapCoveredBelowStore } from "../../Home/HomeNavSize";
import { roomBelowMap } from "../../Home/MapUnderControls";
import { measureBiggestAvailableArea } from "../../Stores/BiggestAvailableAreaStore";
import type { Box } from "../../WebRtc/LayoutManager";
import type { Player } from "../Player/Player";
import { hasMovedEventName } from "../Player/Player";
import type { WaScaleManagerFocusTarget, WaScaleManager } from "../Services/WaScaleManager";
import { waScaleManager, WaScaleManagerEvent } from "../Services/WaScaleManager";
import type { ActiveEventList } from "../UserInput/UserInputManager";
import { UserInputEvent } from "../UserInput/UserInputManager";
import { debugZoom } from "../../Utils/Debuggers";
import type { RemotePlayer } from "../Entity/RemotePlayer";
import { MapEdgeFade } from "./MapEdgeFade";
import type { GameScene } from "./GameScene";
import Clamp = Phaser.Math.Clamp;

export enum CameraMode {
    /**
     * Camera looks at certain point but is not locked and will start following the player on his movement
     */
    Positioned = "Positioned",
    /**
     * Camera is actively following the player
     */
    Follow = "Follow",
    /**
     * Camera is focusing on certain point and will not break this focus even on player movement
     */
    Focus = "Focus",

    /**
     * Camera is free and can be moved anywhere on the map by the user (only in the exploration mode)
     */
    Exploration = "Exploration",
}

export enum CameraManagerEvent {
    CameraUpdate = "CameraUpdate",
}

export interface CameraManagerEventCameraUpdateData {
    x: number;
    y: number;
    width: number;
    height: number;
    zoom: number;
}

/**
 * The CameraManager is responsible for managing the camera in the game.
 * It allows to set the camera to follow the player, to focus on a specific point or to be in exploration mode.
 *
 * The CameraManager handles the transitions / animations between the different camera modes.
 * It also handles the smooth zoom in and out of the camera.
 */
export class CameraManager extends Phaser.Events.EventEmitter {
    private camera: Phaser.Cameras.Scene2D.Camera;
    private waScaleManager: WaScaleManager;

    private cameraMode: CameraMode = CameraMode.Positioned;
    /** Bumped each time exploration mode starts, so a glide back to a player knows if someone else asked for it. */
    private explorationRequests = 0;
    /** The other player the camera follows (their woka menu is open), if any. */
    private followedRemotePlayerUuid: string | undefined;

    private restoreZoomTween?: Phaser.Tweens.Tween;
    private startFollowTween?: Phaser.Tweens.Tween;

    private playerToFollow?: Player | RemotePlayer;
    private cameraLocked: boolean;
    private zoomLocked: boolean;

    private readonly EDITOR_MODE_SCROLL_SPEED: number = 5;

    private unsubscribeMapEditorModeStore: () => void;
    private unsubscribeMapCoveredBelowStore: () => void;

    // Whether a pan or tween effect is in progress
    private animationInProgress = false;
    // Are we yet arrived to targetZoomModifier?
    private targetReachInProgress = false;
    // The target zoom we should reach. Each step, we get closer to this target.
    private targetZoomModifier: number | undefined;
    private targetDirection: "zoom_out" | "zoom_in" | undefined;
    private cameraZoomSpeed = 1;
    private _resistanceStartZoomLevel = 0.6;
    private _resistanceEndZoomLevel = 0.3;
    // The resistance strength is the speed at which the camera will go back to the resistance start zoom level.
    private _resistanceStrength = 1;
    // The callback to be called when the resistance zone is overcome
    private resistanceCallback?: () => void;
    private animateCallback: (time: number, delta: number) => void;
    // The date when the resistance wall was broken
    private wallDownDate = 0;
    private resistanceZoneEnterDate = 0;
    // Two fingers are on the screen: the zone does not pull the zoom back until they lift.
    private pinchInProgress = false;
    private cameraSpeed: { x: number; y: number } | undefined;
    // If set to false, the resistance wall will never be active
    private enableResistanceWall = false;
    private resistanceRadiusAroundWoka: number | undefined;
    private player: Player | undefined;

    // The point of the scene the explorer mode is focusing on.
    private explorerFocusOn: { x: number; y: number } = { x: 0, y: 0 };
    // If set, the camera will move toward this target.
    // With inFreeSpace, the target lands in the space the panels and cards leave free instead of the screen's middle.
    private explorerFocusOnTarget:
        | { x: number; y: number; zoom: number; inFreeSpace?: boolean; onMap?: boolean }
        | undefined;
    // True while a drag on the map, while editing, holds the camera off the player.
    private freedByDrag = false;
    // The player-moved listener that drag set, so that following resumes once and the listener can be dropped.
    private dragListener: { player: Player | RemotePlayer; handler: () => void } | undefined;
    // The focus (a focusable area) a drag while editing took the camera off, to go back to when the drag is over.
    private dragFocus:
        | { target: WaScaleManagerFocusTarget; margin: number; offset: { x: number; y: number } }
        | undefined;
    private focusMargin = 0;
    private focusTargetSpeed = 0.2;
    // The share of the way a glide's free-space offset moves toward a new measurement on each frame.
    private static readonly FREE_SPACE_EASING = 0.25;

    // The tween for the camera offset
    private cameraOffsetCurrentTween?: Phaser.Tweens.Tween;

    constructor(
        private scene: GameScene,
        private mapSize: { width: number; height: number },
        waScaleManager: WaScaleManager
    ) {
        super();
        this.animateCallback = this.animate.bind(this);

        this.camera = scene.cameras.main;
        this.edgeFade = new MapEdgeFade(scene);
        this.cameraLocked = false;
        this.zoomLocked = false;

        this.waScaleManager = waScaleManager;

        this.initCamera();

        this.bindEventHandlers();

        // Subscribe to map editor mode store to change camera bounds when the map editor is opened or closed
        this.unsubscribeMapEditorModeStore = mapEditorModeStore.subscribe((isOpened) => {
            // The editor leaves room to scroll the map out from under its panel; a map smaller than the screen
            // stays in the middle, where it sits while playing, so opening the editor never moves it.
            this.editorBounds = isOpened;
            this.mapBounds = undefined;
            // Define new bounds for camera if the map editor is opened
            if (isOpened) {
                this.mapBoundsActive = true;
                this.applyMapBounds();
            } else {
                // We set the bounds back after a call to start following the player
                //this.camera.setBounds(0, 0, this.mapSize.width, this.mapSize.height);
            }
        });

        this.coveredBelow = get(mapCoveredBelowStore);
        this.unsubscribeMapCoveredBelowStore = mapCoveredBelowStore.subscribe((covered) =>
            this.setCoveredBelow(covered)
        );

        this.scene.cameras.main.on(Phaser.Cameras.Scene2D.Events.PAN_START, () => {
            this.animationInProgress = true;
        });
        this.scene.cameras.main.on(Phaser.Cameras.Scene2D.Events.PAN_COMPLETE, () => {
            this.animationInProgress = false;
        });

        // Set zoom out to the maximum possible value
        const targetZoomModifier = this.waScaleManager.getTargetZoomModifierFor(
            this.mapSize.width,
            this.mapSize.height
        );
        this.waScaleManager.maxZoomOut = targetZoomModifier;
        this.targetZoomModifier = undefined;

        // A new scene's camera starts at zoom 1. Hand it to the scale manager so a zoom kept from the previous map
        // applies now, and later resizes keep re-fitting this camera.
        this.waScaleManager.applyNewSize(this.camera);
    }

    public destroy(): void {
        // The next map sets its own zone; until then, zooming out stops where its map fits.
        this.waScaleManager.zoomOutPastMapFit = undefined;
        this.scene.game.events.off(WaScaleManagerEvent.RefreshFocusOnTarget);
        this.camera.off("followupdate", this.onFollowUpdate);
        this.scene.events.off(Phaser.Scenes.Events.POST_UPDATE, this.applyMapBounds);
        this.unsubscribeMapEditorModeStore();
        this.unsubscribeMapCoveredBelowStore();
        super.destroy();
    }

    public getCamera(): Phaser.Cameras.Scene2D.Camera {
        return this.camera;
    }

    /**
     * Set camera view to specific destination without changing current camera mode. Won't work if camera mode is set to Focus.
     * @param setTo Viewport on which the camera should set the position
     * @param duration Time for the transition im MS. If set to 0, transition will occur immediately
     */
    public setPosition(setTo: WaScaleManagerFocusTarget, duration = 1000): void {
        if (this.cameraMode === CameraMode.Focus) {
            return;
        }
        this.setCameraMode(CameraMode.Positioned);
        this.waScaleManager.saveZoom();
        this.camera.stopFollow();

        const currentZoomModifier = this.waScaleManager.zoomModifier;
        const zoomModifierChange = this.getZoomModifierChange(setTo.width, setTo.height);

        if (duration === 0) {
            this.waScaleManager.zoomModifier = currentZoomModifier + zoomModifierChange;
            this.camera.centerOn(setTo.x, setTo.y);
            this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
            this.playerToFollow?.once(hasMovedEventName, () => {
                if (this.playerToFollow) {
                    this.startFollowPlayer(this.playerToFollow, duration);
                }
            });
            return;
        }
        this.stopPan();
        this.camera.pan(setTo.x, setTo.y, duration, Easing.SineEaseOut, true, (camera, progress, x, y) => {
            if (this.cameraMode === CameraMode.Positioned) {
                if (zoomModifierChange !== 0) {
                    this.waScaleManager.zoomModifier = currentZoomModifier + progress * zoomModifierChange;
                }
                this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
            }
            if (progress === 1) {
                this.playerToFollow?.once(hasMovedEventName, () => {
                    if (this.playerToFollow) {
                        this.startFollowPlayer(this.playerToFollow, duration);
                    }
                });
            }
        });
    }

    /**
     * Set camera to focus mode. As long as the camera is in the Focus mode, its view cannot be changed.
     * @param setTo Viewport on which the camera should focus on
     * @param duration Time for the transition im MS. If set to 0, transition will occur immediately
     */
    public enterFocusMode(
        focusOn: WaScaleManagerFocusTarget,
        margin = 0,
        duration = 1000,
        // False when going back to a focus a drag left: the zoom saved on the way in is still the one to go back to.
        saveZoom = true
    ): void {
        this.dragFocus = undefined;
        this.freedByDrag = false;
        this.clearDragListener();
        this.focusMargin = margin;
        this.setCameraMode(CameraMode.Focus);
        this.followedRemotePlayerUuid = undefined;
        if (saveZoom) {
            this.waScaleManager.saveZoom();
        }
        this.waScaleManager.setFocusTarget(focusOn);

        this.cameraLocked = false;
        this.zoomLocked = false;

        this.restoreZoomTween?.stop();
        this.startFollowTween?.stop();

        //Set the camera to focus on the given point
        const focusPoint = {
            x: focusOn.x,
            y: focusOn.y,
        };

        this.camera.startFollow(focusPoint, true);
        this.playerToFollow = undefined;

        const currentZoomModifier = this.waScaleManager.zoomModifier;
        const zoomModifierChange = this.getZoomModifierChange(focusOn.width, focusOn.height, 1 + margin);

        if (duration === 0) {
            this.waScaleManager.zoomModifier = currentZoomModifier + zoomModifierChange;
            this.camera.centerOn(focusOn.x, focusOn.y);
            this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
            return;
        }
        this.stopPan();
        this.camera.pan(focusOn.x, focusOn.y, duration, Easing.SineEaseOut, true, (camera, progress, x, y) => {
            if (zoomModifierChange) {
                this.waScaleManager.zoomModifier = currentZoomModifier + progress * zoomModifierChange;
            }
            if (progress === 1) {
                // NOTE: Making sure the last action will be centering after zoom change
                this.camera.centerOn(focusOn.x, focusOn.y);
            }
            this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
        });
    }

    public leaveFocusMode(player: Player, duration = 0): void {
        this.waScaleManager.setFocusTarget();
        this.unlockCameraWithDelay(duration);
        this.startFollowPlayer(player, duration);
        this.restoreZoom(duration);
    }

    public move(moveEvents: ActiveEventList): void {
        let sendViewportUpdate = false;
        if (moveEvents.get(UserInputEvent.MoveUp)) {
            this.explorerFocusOn.y -= this.EDITOR_MODE_SCROLL_SPEED;
            this.explorerFocusOn.y = Clamp(this.explorerFocusOn.y, 0, this.mapSize.height);
            this.scene.markDirty();
            sendViewportUpdate = true;
        } else if (moveEvents.get(UserInputEvent.MoveDown)) {
            this.explorerFocusOn.y += this.EDITOR_MODE_SCROLL_SPEED;
            this.explorerFocusOn.y = Clamp(this.explorerFocusOn.y, 0, this.mapSize.height);
            this.scene.markDirty();
            sendViewportUpdate = true;
        }

        if (moveEvents.get(UserInputEvent.MoveLeft)) {
            this.explorerFocusOn.x -= this.EDITOR_MODE_SCROLL_SPEED;
            this.explorerFocusOn.x = Clamp(this.explorerFocusOn.x, 0, this.mapSize.width);
            this.scene.markDirty();
            sendViewportUpdate = true;
        } else if (moveEvents.get(UserInputEvent.MoveRight)) {
            this.explorerFocusOn.x += this.EDITOR_MODE_SCROLL_SPEED;
            this.explorerFocusOn.x = Clamp(this.explorerFocusOn.x, 0, this.mapSize.width);
            this.scene.markDirty();
            sendViewportUpdate = true;
        }

        if (sendViewportUpdate) {
            this.scene.sendViewportToServer();
        }
    }

    public startFollowPlayer(
        player: Player | RemotePlayer,
        duration = 0,
        targetZoomLevel: number | undefined = undefined
    ): void {
        this.freedByDrag = false;
        this.dragFocus = undefined;
        this.clearDragListener();
        this.playerToFollow = player;
        this.setCameraMode(CameraMode.Follow);
        if (duration === 0) {
            this.camera.startFollow(player, true);
            this.scene.markDirty();
            this.setMapBounds();
            return;
        }
        this.setExplorationMode();
        // The glide below runs in exploration mode; it ends in follow mode unless exploring was asked for meanwhile.
        const explorationRequest = this.explorationRequests;
        if (!this.explorerFocusOn) {
            this.explorerFocusOn = { x: this.camera.centerX, y: this.camera.centerY };
            this.camera.startFollow(this.explorerFocusOn, true);
        }

        const oldPos = { ...this.explorerFocusOn };
        // Where the player will sit once followed, from the screen's middle: the space the panels and cards leave free.
        let offset: { x: number; y: number } | undefined;
        const startZoomModifier = this.waScaleManager.zoomModifier;
        this.animationInProgress = true;
        this.scene.events.off(Phaser.Scenes.Events.UPDATE, this.animateCallback);
        this.targetReachInProgress = false;
        this.explorerFocusOnTarget = undefined;
        this.stopPan();
        const glide: Phaser.Tweens.Tween = this.scene.tweens.addCounter({
            from: 0,
            to: 1,
            duration,
            ease: Easing.SineEaseOut,
            onUpdate: (tween: Phaser.Tweens.Tween) => {
                // Exploring was asked for meanwhile: the camera is no longer this glide's to move.
                if (!this.playerToFollow || this.explorationRequests !== explorationRequest) {
                    return;
                }
                const progress = tween.getValue() ?? 0;
                // The glide lands the player straight in that free space (measured each frame, while a card slides in
                // or out), instead of in the middle and then sliding them over once it ends.
                const measured = this.freeSpaceOffset();
                // Eased toward the measurement: while a card slides in, the biggest free box can switch from one side
                // of it to another between two frames, and the camera would jump with it. The easing tightens towards
                // the glide's end, so it lands on the measurement and following doesn't have to move them again.
                const easing = Math.max(CameraManager.FREE_SPACE_EASING, Math.pow(tween.progress ?? 0, 3));
                offset = offset
                    ? {
                          x: offset.x + (measured.x - offset.x) * easing,
                          y: offset.y + (measured.y - offset.y) * easing,
                      }
                    : measured;
                const shiftX = (this.playerToFollow.x - offset.x - oldPos.x) * progress;
                const shiftY = (this.playerToFollow.y - offset.y - oldPos.y) * progress;
                this.explorerFocusOn.x = oldPos.x + shiftX;
                this.explorerFocusOn.y = oldPos.y + shiftY;
                if (targetZoomLevel !== undefined) {
                    this.waScaleManager.zoomModifier =
                        (targetZoomLevel - startZoomModifier) * progress + startZoomModifier;
                }

                this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
            },
            onComplete: () => {
                // A glide that was replaced or stopped leaves the camera state to whatever replaced it.
                if (this.startFollowTween !== glide) {
                    return;
                }
                this.animationInProgress = false;
                this.startFollowTween = undefined;
                if (this.explorationRequests !== explorationRequest) {
                    return;
                }
                this.camera.startFollow(player, true);
                // startFollow resets the offset: keep the one the glide landed on, so the player stays put.
                this.camera.setFollowOffset(offset?.x ?? 0, offset?.y ?? 0);
                this.setMapBounds();
                // Back to following: the player is placed in the space the chat panel and videos leave free again.
                this.setCameraMode(CameraMode.Follow);
                this.scene.reposition();
            },
        });
        this.startFollowTween = glide;
    }

    /**
     * Follow a remote player by their UUID. Centers the camera on them and shows a popup.
     */
    public followRemotePlayer(userUuid: string, userId?: number): void {
        // That exact avatar when its id is known (one person can have several, one per tab or device), else the
        // first avatar of that account.
        let remotePlayer = userId !== undefined ? this.scene.MapPlayersByKey.get(userId) ?? null : null;
        if (remotePlayer?.userUuid !== userUuid) remotePlayer = null;
        if (!remotePlayer) {
            for (const [, player] of this.scene.MapPlayersByKey) {
                if (player.userUuid === userUuid) {
                    remotePlayer = player;
                    break;
                }
            }
        }

        if (!remotePlayer) {
            console.warn(`Remote player with UUID ${userUuid} not found`);
            return;
        }

        // Restore camera mode
        this.followedRemotePlayerUuid = userUuid;
        this.startFollowPlayer(remotePlayer, 1000);
    }

    /**
     * Stop following a remote player. Does nothing when no one else is followed: the camera may be locked on an area,
     * and moving it back to the player there would leave the area's zoom stuck.
     */
    public stopFollowRemotePlayer(): void {
        if (this.followedRemotePlayerUuid === undefined) {
            return;
        }
        this.followedRemotePlayerUuid = undefined;
        // Start following the current player
        this.startFollowPlayer(this.scene.CurrentPlayer, 1000);
    }

    /**
     * Brings the camera back to the player (tapping your own row in the People tab), from wherever it was looking.
     * An area lock stays as it is: the player is inside that area, on screen.
     */
    public returnToPlayer(): void {
        this.followedRemotePlayerUuid = undefined;
        if (this.cameraMode === CameraMode.Focus) {
            return;
        }
        if (this.cameraMode === CameraMode.Follow && this.playerToFollow === this.scene.CurrentPlayer) {
            return;
        }
        this.startFollowPlayer(this.scene.CurrentPlayer, 1000);
    }

    /**
     * Updates the offset of the character compared to the center of the screen according to the layout manager
     * (tries to put the character in the center of the remaining space if there is a discussion going on.
     */
    public updateCameraOffset(box: Box, instant = false): void {
        if (this.cameraMode !== CameraMode.Follow) {
            return;
        }
        const followOffset = this.followOffsetFor(box);
        if (!followOffset) {
            return;
        }
        const followOffsetX = followOffset.x;
        const followOffsetY = followOffset.y;

        if (instant) {
            this.camera.setFollowOffset(followOffsetX, followOffsetY);
            this.scene.markDirty();
            return;
        }

        const oldFollowOffsetX = this.camera.followOffset.x;
        const oldFollowOffsetY = this.camera.followOffset.y;

        this.animationInProgress = true;
        if (this.cameraOffsetCurrentTween) {
            this.cameraOffsetCurrentTween.stop();
            this.cameraOffsetCurrentTween.destroy();
            this.cameraOffsetCurrentTween = undefined;
        }
        this.cameraOffsetCurrentTween = this.scene.tweens.addCounter({
            from: 0,
            to: 1,
            duration: 500,
            ease: Easing.QuadEaseOut,
            onStart: () => {
                this.animationInProgress = true;
            },
            onUpdate: (tween) => {
                const progress = tween.getValue() ?? 0;
                const newOffsetX = oldFollowOffsetX + (followOffsetX - oldFollowOffsetX) * progress;
                const newOffsetY = oldFollowOffsetY + (followOffsetY - oldFollowOffsetY) * progress;
                this.camera.setFollowOffset(newOffsetX, newOffsetY);
                this.scene.markDirty();
            },
            onComplete: () => {
                this.animationInProgress = false;
            },
        });
    }

    /** The follow offset that puts the followed player in the middle of this box of the screen. */
    private followOffsetFor(box: Box): { x: number; y: number } | undefined {
        if (box.xEnd === undefined || box.yEnd === undefined) {
            return undefined;
        }
        const xCenter = (box.xEnd - box.xStart) / 2 + box.xStart;
        const yCenter = (box.yEnd - box.yStart) / 2 + box.yStart;

        const game = HtmlUtils.querySelectorOrFail<HTMLCanvasElement>("#game canvas");

        // Let's put this in Game coordinates by applying the zoom level:
        return {
            x: (xCenter - game.offsetWidth / 2) / this.scene.scale.zoom,
            y: (yCenter - game.offsetHeight / 2) / this.scene.scale.zoom,
        };
    }

    /** The follow offset for the space the panels and cards leave free right now. */
    private freeSpaceOffset(): { x: number; y: number } {
        return this.followOffsetFor(measureBiggestAvailableArea()) ?? { x: 0, y: 0 };
    }

    public isCameraLocked(): boolean {
        return this.cameraLocked;
    }

    public isZoomLocked(): boolean {
        return this.isCameraLocked() || this.zoomLocked;
    }

    private getZoomModifierChange(width?: number, height?: number, multiplier = 1): number {
        if (!width || !height) {
            return 0;
        }
        const targetZoomModifier = this.waScaleManager.getTargetZoomModifierFor(
            width * multiplier,
            height * multiplier
        );
        const currentZoomModifier = this.waScaleManager.zoomModifier;
        return targetZoomModifier - currentZoomModifier;
    }

    public unlockCameraWithDelay(delay: number): void {
        this.scene.time.delayedCall(delay, () => {
            this.cameraLocked = false;
        });
    }

    public lockZoom(): void {
        this.zoomLocked = true;
    }

    public unlockZoom(): void {
        this.zoomLocked = false;
    }

    private setCameraMode(mode: CameraMode): void {
        if (this.cameraMode === mode) {
            return;
        }
        this.cameraMode = mode;
    }

    private restoreZoom(duration = 0): void {
        if (duration === 0) {
            this.waScaleManager.zoomModifier = this.waScaleManager.getSaveZoom();
            return;
        }
        this.animationInProgress = true;
        this.restoreZoomTween?.stop();
        this.restoreZoomTween = this.scene.tweens.addCounter({
            from: this.waScaleManager.zoomModifier,
            to: this.waScaleManager.getSaveZoom(),
            duration,
            ease: Easing.SineEaseOut,
            onUpdate: (tween: Phaser.Tweens.Tween) => {
                this.waScaleManager.zoomModifier = tween.getValue() ?? 0;
                this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
            },
            onComplete: () => {
                this.animationInProgress = false;
            },
        });
    }

    private initCamera() {
        this.camera = this.scene.cameras.main;
        this.setMapBounds();
        this.scene.events.on(Phaser.Scenes.Events.POST_UPDATE, this.applyMapBounds);
    }

    // While following the player, the camera stays on the map. Zoomed out further than the map, the map sits in the
    // middle of the screen instead of in its top left corner.
    private mapBoundsActive = false;
    // In the editor the camera may also scroll a map's width past the map's right edge, as it always could.
    private editorBounds = false;
    /** How much of the canvas's lower part a sheet covers, in CSS pixels. */
    private coveredBelow = 0;
    private readonly edgeFade: MapEdgeFade;
    private coveredBelowTween: Phaser.Tweens.Tween | undefined;
    private setCoveredBelow(covered: number): void {
        this.coveredBelowTween?.stop();
        this.coveredBelowTween = undefined;
        const from = this.coveredBelow;
        if (covered === from) return;
        // As long as the camera takes to make room for the sheet (updateCameraOffset).
        this.coveredBelowTween = this.scene.tweens.addCounter({
            from: 0,
            to: 1,
            duration: 500,
            ease: Easing.QuadEaseOut,
            onUpdate: (tween) => {
                // The bounds follow on the scene's next update (applyMapBounds).
                this.coveredBelow = from + (covered - from) * (tween.getValue() ?? 1);
            },
        });
    }
    private mapBounds: { x: number; y: number; width: number; height: number } | undefined;
    private setMapBounds(): void {
        this.mapBoundsActive = true;
        this.mapBounds = undefined;
        this.applyMapBounds();
    }
    /** Where the view may go without leaving the map, at the zoom it has now. */
    private viewOnMap() {
        const zoom = this.camera.zoom || 1;
        const viewWidth = Number.isFinite(this.camera.width / zoom) ? this.camera.width / zoom : 0;
        const viewHeight = Number.isFinite(this.camera.height / zoom) ? this.camera.height / zoom : 0;
        const fitsWidth = viewWidth >= this.mapSize.width;
        const width =
            fitsWidth || !this.editorBounds ? Math.max(this.mapSize.width, viewWidth) : this.mapSize.width * 2;
        // What a sheet or the phone's buttons cover is not part of the view: the avatar stays above it on the map's last
        // rows, and a map smaller than what is left sits in the middle of that.
        const covered = Math.min(this.coveredBelow / (this.scene.scale.zoom * zoom), viewHeight) || 0;
        const freeHeight = viewHeight - covered;
        const height =
            Math.max(this.mapSize.height, freeHeight) +
            roomBelowMap({
                mapHeight: this.mapSize.height,
                viewHeight,
                covered,
                avatarY: this.scene.CurrentPlayer?.y,
            });
        const x = fitsWidth ? (this.mapSize.width - width) / 2 : 0;
        const y = Math.min((this.mapSize.height - freeHeight) / 2, 0);
        return { x, y, width, height, viewWidth, viewHeight };
    }

    private readonly applyMapBounds = (): void => {
        if (!this.mapBoundsActive || !this.camera) return;
        const { x, y, width, height } = this.viewOnMap();
        const last = this.mapBounds;
        if (
            last &&
            Math.abs(last.x - x) < 0.5 &&
            Math.abs(last.y - y) < 0.5 &&
            Math.abs(last.width - width) < 0.5 &&
            Math.abs(last.height - height) < 0.5
        ) {
            return;
        }
        this.mapBounds = { x, y, width, height };
        this.camera.setBounds(x, y, width, height);
        if (this.coveredBelow > 0 && !this.editorBounds && y + height > this.mapSize.height + 1) {
            this.edgeFade.show(this.mapSize);
        } else {
            this.edgeFade.hide();
        }
        this.scene.markDirty?.();
    };

    private onFollowUpdate = () => {
        this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
    };

    private bindEventHandlers(): void {
        this.scene.game.events.on(
            WaScaleManagerEvent.RefreshFocusOnTarget,
            (focusOn: { x: number; y: number; width: number; height: number }) => {
                if (!focusOn) {
                    return;
                }

                this.camera.centerOn(focusOn.x, focusOn.y);

                this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
            }
        );

        this.camera.on("followupdate", this.onFollowUpdate);
    }

    private getCameraUpdateEventData(): CameraManagerEventCameraUpdateData {
        return {
            x: this.camera.worldView.x,
            y: this.camera.worldView.y,
            width: this.camera.worldView.width,
            height: this.camera.worldView.height,
            zoom: this.camera.scaleManager.zoom,
        };
    }

    // Create function to define the camera on exploration mode. The camera can be moved anywhere on the map. The camera is not locked on the player. The camera can be zoomed in and out. The camera can be moved with the mouse. The camera can be moved with the keyboard. The camera can be moved with the touchpad.
    public setExplorationMode(): void {
        this.cameraLocked = false;
        //this.stopFollow();
        this.explorationRequests++;
        // A glide back to a player is over as soon as exploring is asked for, so the next camera move can animate.
        if (this.startFollowTween) {
            this.startFollowTween.stop();
            this.startFollowTween = undefined;
            this.animationInProgress = false;
        }
        this.setCameraMode(CameraMode.Exploration);

        this.camera.setFollowOffset(0, 0);

        this.mapBoundsActive = false;
        this.edgeFade.hide();
        this.camera.setBounds(
            -this.mapSize.width,
            -this.mapSize.height,
            this.mapSize.width * 3,
            this.mapSize.height * 3,
            false
        );

        this.explorerFocusOn = {
            x: this.camera.scrollX + this.camera.width / 2,
            y: this.camera.scrollY + this.camera.height / 2,
        };
        this.camera.startFollow(this.explorerFocusOn, true);

        // Center the camera on the player
        //this.scene.cameras.main.centerOn(this.scene.CurrentPlayer.x, this.scene.CurrentPlayer.y);

        //const targetZoomModifier = this.waScaleManager.getTargetZoomModifierFor(mapWidth, mapHeight);
        //this.waScaleManager.maxZoomOut = targetZoomModifier;
    }

    public triggerMaxZoomOutAnimation(): void {
        const targetZoomModifier = this.waScaleManager.getTargetZoomModifierFor(
            this.mapSize.width,
            this.mapSize.height
        );

        this.startFollowTween?.stop();
        this.startFollowTween = undefined;
        this.animationInProgress = false;

        this.centerCameraOn({ x: this.mapSize.width / 2, y: this.mapSize.height / 2 }, targetZoomModifier);
    }

    private stopPan(): void {
        this.camera.panEffect.reset();
    }

    public centerCameraOn(position: { x: number; y: number }, zoom?: number, inFreeSpace = false): void {
        this.explorerFocusOnTarget = {
            ...position,
            zoom: zoom ?? this.waScaleManager.zoomModifier,
            inFreeSpace,
        };

        if (zoom === undefined && this.waScaleManager.zoomModifier < this._resistanceEndZoomLevel) {
            this.explorerFocusOnTarget.zoom = this._resistanceEndZoomLevel;
        }

        this.startAnimation();
    }

    /** Moves the view to a spot, no further than the map goes, and leaves it there: the player can move it on. */
    public showSpot(position: { x: number; y: number }): void {
        this.setExplorationMode();
        this.centerCameraOn(position, undefined, true);
        if (this.explorerFocusOnTarget) this.explorerFocusOnTarget.onMap = true;
    }

    /**
     * Zooms the camera by a factor passed in parameter.
     * Is the final zoom level is greater than the max zoom level, an animation will slowly bring back the camera to the max zoom level
     * (if no animation is currently running)
     *
     * Also, this supports the notion of "WALL".
     * The wall can be "in-place" or "broken". When the wall is in place, it is NOT possible to pass the resistance zone.
     * We do this by altering the zoom factor to make it slower as we are getting closer to the resistance zone end.
     *
     * When we get out of the resistance zone OR if we are in the resistance zone but zoom towards the start of the zone,
     * we break the wall for 10 seconds.
     */
    public zoomByFactor(zoomFactor: number, smooth: boolean): void {
        const wallBroken = Date.now() - this.wallDownDate < 10000 || this.enableResistanceWall === false;
        if (
            this.isBetween(
                this.waScaleManager.zoomModifier,
                this._resistanceStartZoomLevel,
                this._resistanceEndZoomLevel
            )
        ) {
            if (
                !wallBroken &&
                ((this._resistanceEndZoomLevel < this._resistanceStartZoomLevel && zoomFactor < 1) ||
                    (this.resistanceEndZoomLevel > this.resistanceStartZoomLevel && zoomFactor > 1))
            ) {
                // Let's alter the zoom factor to make it slower if we are in the resistance zone.
                //const maxZoomFactor = this._resistanceEndZoomLevel / this.waScaleManager.zoomModifier;
                const lambda =
                    5 / ((this.resistanceEndZoomLevel - this.resistanceStartZoomLevel) * this._resistanceEndZoomLevel);

                const resultZoom =
                    this.resistanceEndZoomLevel - 1 / (lambda * this.waScaleManager.zoomModifier * zoomFactor);
                zoomFactor = resultZoom / this.waScaleManager.zoomModifier;
            } else {
                // We zoom in the opposite direction, let's break the wall for 10 seconds.
                this.wallDownDate = Date.now();
                debugZoom("Resistance wall is broken because we scrolled towards the start of the resistance zone");
            }
        }

        if (!smooth) {
            waScaleManager.setZoomModifier(this.waScaleManager.zoomModifier * zoomFactor, this.camera);
        } else {
            this.animateToZoomLevel(this.waScaleManager.zoomModifier * zoomFactor);
        }

        if (this.animationInProgress) {
            // Let's not trigger the resistance if the zoom in or out originates from an animation.
            return;
        }

        if (!this.resistanceCallback) {
            // If there is no resistance configured, let's return.
            return;
        }

        if (
            this.isBetween(
                this.waScaleManager.zoomModifier,
                this._resistanceStartZoomLevel,
                this._resistanceEndZoomLevel
            ) &&
            this.isCameraWithinWokaRadius()
        ) {
            if (!this.resistZoomCallback) {
                this.resistZoomCallback = this.resistZoom.bind(this);
                this.scene.events.on(Phaser.Scenes.Events.UPDATE, this.resistZoomCallback);
                this.resistanceZoneEnterDate = Date.now();
            }
        }
    }

    private isCameraWithinWokaRadius(): boolean {
        if (this.resistanceRadiusAroundWoka === undefined || !this.player) {
            return true;
        }
        const cameraCenter = {
            x: this.camera.worldView.x + this.camera.worldView.width / 2,
            y: this.camera.worldView.y + this.camera.worldView.height / 2,
        };
        const distance = Math.sqrt(
            Math.pow(cameraCenter.x - this.player.x, 2) + Math.pow(cameraCenter.y - this.player.y, 2)
        );
        return distance < this.resistanceRadiusAroundWoka;
    }

    /**
     * Returns true if the value is between the two bounds (strictly).
     * The 2 bounds can be in any order.
     */
    private isBetween(value: number, bound1: number, bound2: number): boolean {
        return (value > bound1 && value < bound2) || (value > bound2 && value < bound1);
    }

    private animateToZoomLevel(targetZoomModifier: number): void {
        this.targetZoomModifier = targetZoomModifier;
        this.targetDirection = this.targetZoomModifier > this.waScaleManager.zoomModifier ? "zoom_in" : "zoom_out";
        this.startAnimation();
    }

    private startAnimation() {
        if (!this.targetReachInProgress) {
            this.targetReachInProgress = true;
            this.scene.events.on(Phaser.Scenes.Events.UPDATE, this.animateCallback);
        }
    }

    private animate(time: number, delta: number): void {
        if (this.animationInProgress) {
            return;
        }
        if (this.targetZoomModifier !== undefined) {
            let targetZoomModifier;
            if (this.targetDirection === "zoom_in") {
                targetZoomModifier = this.targetZoomModifier * 1.01;
            } else {
                targetZoomModifier = this.targetZoomModifier / 1.01;
            }

            let newZoom =
                this.waScaleManager.zoomModifier +
                (((targetZoomModifier - this.waScaleManager.zoomModifier) * delta) / 100) * this.cameraZoomSpeed;

            if (this.targetDirection === "zoom_in" && newZoom > this.targetZoomModifier) {
                newZoom = this.targetZoomModifier;
                this.targetZoomModifier = undefined;
            } else if (this.targetDirection === "zoom_out" && newZoom <= this.targetZoomModifier) {
                newZoom = this.targetZoomModifier;
                this.targetZoomModifier = undefined;
            }

            waScaleManager.setZoomModifier(newZoom, this.camera);
            if (this.waScaleManager.isMaximumZoomInReached) {
                this.targetZoomModifier = undefined;
            }
            if (this.waScaleManager.isMaximumZoomOutReached) {
                this.targetZoomModifier = undefined;
            }
        }

        // Let's move the camera according to the speed
        if (this.cameraSpeed) {
            this.explorerFocusOn.x += (this.cameraSpeed.x * delta) / 400;
            this.explorerFocusOn.y += (this.cameraSpeed.y * delta) / 400;

            this.explorerFocusOn.x = Clamp(this.explorerFocusOn.x, 0, this.mapSize.width);
            this.explorerFocusOn.y = Clamp(this.explorerFocusOn.y, 0, this.mapSize.height);

            // Now, let's slow down the camera a bit
            this.cameraSpeed.x *= 1 - delta / 500;
            this.cameraSpeed.y *= 1 - delta / 500;
            if (Math.pow(this.cameraSpeed.x, 2) + Math.pow(this.cameraSpeed.y, 2) < 20) {
                this.cameraSpeed = undefined;
            }
        }

        if (this.explorerFocusOnTarget) {
            let newZoom =
                this.waScaleManager.zoomModifier +
                (((this.explorerFocusOnTarget.zoom - this.waScaleManager.zoomModifier) * delta) / 100) *
                    this.focusTargetSpeed;

            // Measured each frame: a card opening meanwhile is taken into account as it slides in.
            const offset = this.explorerFocusOnTarget.inFreeSpace ? this.freeSpaceOffset() : { x: 0, y: 0 };
            let targetX = this.explorerFocusOnTarget.x - offset.x;
            let targetY = this.explorerFocusOnTarget.y - offset.y;
            if (this.explorerFocusOnTarget.onMap) {
                const { x, y, width, height, viewWidth, viewHeight } = this.viewOnMap();
                targetX = Phaser.Math.Clamp(targetX, x + viewWidth / 2, x + width - viewWidth / 2);
                targetY = Phaser.Math.Clamp(targetY, y + viewHeight / 2, y + height - viewHeight / 2);
            }

            let x =
                this.explorerFocusOn.x + (((targetX - this.explorerFocusOn.x) * delta) / 100) * this.focusTargetSpeed;
            let y =
                this.explorerFocusOn.y + (((targetY - this.explorerFocusOn.y) * delta) / 100) * this.focusTargetSpeed;

            if (Math.abs(targetX - x) < 1 && Math.abs(targetY - y) < 1) {
                x = targetX;
                y = targetY;
                newZoom = this.explorerFocusOnTarget.zoom;
                this.explorerFocusOnTarget = undefined;
            }

            waScaleManager.zoomModifier = newZoom;
            this.explorerFocusOn.x = x;
            this.explorerFocusOn.y = y;
        }

        if (
            this.cameraSpeed === undefined &&
            this.targetZoomModifier === undefined &&
            this.explorerFocusOnTarget === undefined
        ) {
            this.scene.events.off(Phaser.Scenes.Events.UPDATE, this.animateCallback);
            this.targetReachInProgress = false;
        }

        this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
    }

    private resistZoomCallback: ((time: number, delta: number) => void) | undefined;
    private resistZoom(time: number, delta: number): void {
        if (this.animationInProgress) {
            return;
        }
        // If we are out of resistance zone, let's stop the resistance.
        if (
            !this.isBetween(
                this.waScaleManager.zoomModifier,
                this._resistanceStartZoomLevel,
                this._resistanceEndZoomLevel
            )
        ) {
            this.scene.events.off(Phaser.Scenes.Events.UPDATE, this.resistZoomCallback);
            this.resistZoomCallback = undefined;
            this.scene.removeWhiteMask();
            if (
                this.resistanceCallback &&
                ((this._resistanceStartZoomLevel < this._resistanceEndZoomLevel &&
                    this.waScaleManager.zoomModifier > this._resistanceEndZoomLevel) ||
                    (this._resistanceEndZoomLevel < this._resistanceStartZoomLevel &&
                        this.waScaleManager.zoomModifier < this._resistanceEndZoomLevel))
            ) {
                this.resistanceCallback();
                this.wallDownDate = 0;
                this.resistanceZoneEnterDate = 0;
                debugZoom("We passed through resistance zone. Resistance wall is back up");
                debugZoom("this._resistanceStartZoomLevel", this._resistanceStartZoomLevel);
                debugZoom("this._resistanceEndZoomLevel", this._resistanceEndZoomLevel);
                debugZoom("this.waScaleManager.zoomModifier", this.waScaleManager.zoomModifier);
            } else {
                this.wallDownDate = Date.now();
                this.resistanceZoneEnterDate = 0;
                debugZoom("Resistance wall is broken because we left the resistance zone");
                debugZoom("this._resistanceStartZoomLevel", this._resistanceStartZoomLevel);
                debugZoom("this._resistanceEndZoomLevel", this._resistanceEndZoomLevel);
                debugZoom("this.waScaleManager.zoomModifier", this.waScaleManager.zoomModifier);
            }

            return;
        }

        // Let's calculate the new zoom level
        // Our target point is 10% before the resistance zone
        const targetZoom =
            this._resistanceStartZoomLevel - (this._resistanceEndZoomLevel - this._resistanceStartZoomLevel) * 0.1;

        const newZoom =
            (this.targetZoomModifier ?? this.waScaleManager.zoomModifier) +
            (((targetZoom - (this.targetZoomModifier ?? this.waScaleManager.zoomModifier)) * delta) / 250) *
                this._resistanceStrength;
        //this.targetZoomModifier = newZoom;

        // While pinching, the fingers move the zoom in small steps that the pull back would undo every frame, so a
        // pinch could never get through the zone: the pull back waits until the fingers lift.
        if (!this.pinchInProgress) this.animateToZoomLevel(newZoom);

        // If the wall is not broken and we spent more than 2 seconds in the resistance zone, let's break the wall.
        if (this.wallDownDate === 0 && Date.now() - this.resistanceZoneEnterDate > 2000) {
            this.wallDownDate = Date.now();
            debugZoom("Resistance wall is broken because we spent 2 seconds in the resistance zone");
        }

        // The alpha is calculated based on the distance between the current zoom level and the resistance zone
        // The closer we are to the resistance zone, the more the alpha is important.
        // We apply a "sqrt" function to make the white layer appear gently if we are close to the start of the resistance
        // zone and faster as we are closer to the end of the resistance zone.
        const alpha = Clamp(
            1 -
                Math.sqrt(
                    (this.waScaleManager.zoomModifier - this._resistanceEndZoomLevel) /
                        (this._resistanceStartZoomLevel - this._resistanceEndZoomLevel)
                ),
            0,
            1
        );

        this.scene.applyWhiteMask(alpha);
    }

    /**
     * Set the resistance zone for the zoom level. The resistance zone is a zone where the camera will resist to zoom in or out.
     * If the resistance zone is overcome, the callback will be called.
     *
     * There can be only one resistance zone at a time.
     *
     * @param startZoomLevel
     * @param endZoomLevel
     * @param strength
     * @param callback
     * @param enableResistanceWall
     * @param resistanceRadiusAroundWoka If set, the resistance is enabled ONLY if the camera is within this radius around the woka
     * @param player
     */
    public setResistanceZone(
        startZoomLevel: number,
        endZoomLevel: number,
        strength: number,
        callback: () => void,
        enableResistanceWall: boolean,
        resistanceRadiusAroundWoka: number | undefined,
        player: Player
    ): void {
        // A resistance in progress belongs to the previous zone: stop it before swapping zones.
        this.stopResistZoom();
        this._resistanceStartZoomLevel = startZoomLevel;
        this._resistanceEndZoomLevel = endZoomLevel;
        this._resistanceStrength = strength;
        this.enableResistanceWall = enableResistanceWall;
        this.resistanceRadiusAroundWoka = resistanceRadiusAroundWoka;
        this.player = player;

        this.resistanceCallback = callback;
        // Zooming out into "Look around" must be able to pass the end of the zone, also on a map small enough to fit
        // the screen before it (zooming out would otherwise stop there, and the zone would only ever pull back).
        this.waScaleManager.zoomOutPastMapFit = endZoomLevel < startZoomLevel ? endZoomLevel * 0.9 : undefined;
    }

    public setPinchInProgress(pinchInProgress: boolean): void {
        this.pinchInProgress = pinchInProgress;
        // A pull back already on its way would fight the fingers.
        if (pinchInProgress) this.targetZoomModifier = undefined;
    }

    public disableResistanceZone(): void {
        this.waScaleManager.zoomOutPastMapFit = undefined;
        this.resistanceCallback = undefined;
        this.stopResistZoom();
    }

    private stopResistZoom(): void {
        this.scene.removeWhiteMask();
        if (this.resistZoomCallback) {
            this.scene.events.off(Phaser.Scenes.Events.UPDATE, this.resistZoomCallback);
            this.resistZoomCallback = undefined;
        }
        this.resistanceZoneEnterDate = 0;
        // A wall broken in the previous zone must not let the user skip the next one.
        this.wallDownDate = 0;
    }

    get resistanceStartZoomLevel(): number {
        return this._resistanceStartZoomLevel;
    }

    get resistanceEndZoomLevel(): number {
        return this._resistanceEndZoomLevel;
    }

    emit(event: string | symbol, ...args: unknown[]): boolean {
        // If the camera is defined on Exploration mode, the camera manager events will be not emitted
        if (event === CameraManagerEvent.CameraUpdate && CameraMode.Exploration === this.cameraMode) return false;
        return super.emit(event, ...args);
    }

    setSpeed(speed: { x: number; y: number }) {
        this.cameraSpeed = speed;
        this.explorerFocusOnTarget = undefined;
        this.startAnimation();
    }

    stopSpeed() {
        this.cameraSpeed = undefined;
    }

    /**
     * A drag on the map while editing. The camera lets go of the player for it, from where it is now, and takes the
     * player up again as soon as they move or the editor closes. A drag during the glide back to the player takes
     * the camera over from the glide.
     */
    dragCamera(x: number, y: number): void {
        const focusTarget = this.cameraMode === CameraMode.Focus ? this.waScaleManager.getFocusTarget() : undefined;
        if (focusTarget) {
            // Standing in a focusable area: the camera lets go of the area the same way, and goes back to it after.
            const offset = { x: this.camera.followOffset.x, y: this.camera.followOffset.y };
            this.dragFocus = { target: focusTarget, margin: this.focusMargin, offset };
            this.setExplorationMode();
            this.freedByDrag = true;
            this.clearDragListener();
            const player = this.scene.CurrentPlayer;
            const handler = () => {
                this.dragListener = undefined;
                this.endDragFreedom();
            };
            this.dragListener = { player, handler };
            player.once(hasMovedEventName, handler);
        } else if (this.playerToFollow && (this.cameraMode === CameraMode.Follow || this.startFollowTween)) {
            const player = this.playerToFollow;
            this.setExplorationMode();
            this.freedByDrag = true;
            // One listener at a time: a drag in a later editing session must not inherit an earlier session's.
            this.clearDragListener();
            const handler = () => {
                this.dragListener = undefined;
                this.startFollowPlayer(player, 1000);
            };
            this.dragListener = { player, handler };
            player.once(hasMovedEventName, handler);
        }
        this.scrollCamera(x, y);
    }

    /** The editor closed: a camera that a drag took off the player glides back to them. */
    endDragFreedom(): void {
        if (this.freedByDrag && this.dragFocus) {
            const { target, margin, offset } = this.dragFocus;
            this.enterFocusMode(target, margin, 1000, false);
            // The area sits where it sat before the drag: in the space the open panels leave free.
            this.camera.setFollowOffset(offset.x, offset.y);
            return;
        }
        if (!this.freedByDrag || !this.playerToFollow) {
            return;
        }
        this.startFollowPlayer(this.playerToFollow, 1000);
    }

    private clearDragListener(): void {
        if (!this.dragListener) {
            return;
        }
        this.dragListener.player.off(hasMovedEventName, this.dragListener.handler);
        this.dragListener = undefined;
    }

    scrollCamera(x: number, y: number): void {
        this.explorerFocusOn.x += x;
        this.explorerFocusOn.y += y;

        this.explorerFocusOn.x = Clamp(this.explorerFocusOn.x, 0, this.mapSize.width);
        this.explorerFocusOn.y = Clamp(this.explorerFocusOn.y, 0, this.mapSize.height);

        this.explorerFocusOnTarget = undefined;

        this.emit(CameraManagerEvent.CameraUpdate, this.getCameraUpdateEventData());
        this.scene.markDirty();
    }
}
