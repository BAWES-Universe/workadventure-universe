import type { Unsubscriber, Readable, Writable } from "svelte/store";
import { derived, get, writable } from "svelte/store";
import type CancelablePromise from "cancelable-promise";
import { Deferred } from "ts-deferred";
import type { AvailabilityStatus as AvailabilityStatusType } from "@workadventure/messages";
import { SayMessageType, AvailabilityStatus, PositionMessage_Direction } from "@workadventure/messages";
import { defaultWoka } from "@workadventure/shared-utils";
import { currentPlayerWokaLayersStore, currentPlayerWokaStore } from "../../Stores/CurrentPlayerWokaStore";
import { UsernameDisplay } from "../Components/UsernameDisplay";
import { PLAYER_NAME_HEIGHT, PLAYER_NAME_OFFSET_Y } from "../Components/UsernameDisplaySizes";
import type { OutlineableInterface } from "../Game/OutlineableInterface";
import { createColorStore } from "../../Stores/OutlineColorStore";
import type { PictureStore } from "../../Stores/PictureStore";
import { TexturesHelper } from "../Helpers/TexturesHelper";
import type { GameScene } from "../Game/GameScene";
import { Companion } from "../Companion/Companion";
import { CharacterTextureError } from "../../Exception/CharacterTextureError";
import { DEPTH_EMOTE_INDEX } from "../Game/DepthIndexes";
import { getPlayerAnimations, PlayerAnimationTypes } from "../Player/Animation";
import { ProtobufClientUtils } from "../../Network/ProtobufClientUtils";
import { SpeakerIcon } from "../Components/SpeakerIcon";
import { RAISED_HAND_BADGE_HEIGHT, RaisedHandBadge } from "../Components/RaisedHandBadge";

import { lazyLoadPlayerCharacterTextures } from "./PlayerTexturesLoadingManager";
import { reportWokaLoadFailure } from "./WokaLoadReporter";
import { SpeechDomElement } from "./SpeechDomElement";
import { SayStack } from "./SayStack";
import { SayStackDomView } from "./SayStackView";
import Container = Phaser.GameObjects.Container;
import Sprite = Phaser.GameObjects.Sprite;
import DOMElement = Phaser.GameObjects.DOMElement;

const playerNameY = PLAYER_NAME_OFFSET_Y;
/** Space between the name pill (or the talk bubble) and the badge above it, in game pixels. */
const ABOVE_NAME_GAP = 2;
const interactiveRadius = 25;

export const CHARACTER_BODY_WIDTH = 16;
export const CHARACTER_BODY_HEIGHT = 16;
export const CHARACTER_BODY_OFFSET_X = 0;
export const CHARACTER_BODY_OFFSET_Y = 8;

/** Bottom of the say stack, relative to the avatar's center: where the single say bubble used to end. */
const SAY_STACK_BOTTOM_Y = -CHARACTER_BODY_HEIGHT / 2 - 38;
/** Resting height of an emote when nothing is said. */
const EMOTE_Y = -45;
/** Gap between the top of the say stack and the emote's center. */
const EMOTE_ABOVE_STACK_GAP = 14;

export abstract class Character extends Container implements OutlineableInterface {
    private sayStack: SayStack | undefined;
    private sayStackView: SayStackDomView | undefined;
    private sayStackElement: DOMElement | undefined;
    private usernameDisplay: UsernameDisplay | undefined;
    /** The pointer is over this player. */
    private pointedByPointer = false;
    /** The current player walked up to this one. */
    private pointedByCharacter = false;
    private availabilityStatus: AvailabilityStatusType = AvailabilityStatus.ONLINE;
    private talking = false;
    private readonly syncUsernameDisplay = (): void => {
        // The physics moves the player without telling the container: the name follows it every frame.
        this.usernameDisplay?.setPlayerDepth(this.depth);
        this.usernameDisplay?.setPosition(this.x, this.y + playerNameY);
        this.raisedHandBadge?.setPlayerDepth(this.depth);
        this.raisedHandBadge?.setPosition(this.x, this.y + this.raisedHandBadgeY);
    };
    protected readonly speakerIcon: SpeakerIcon;
    /** Made the first time this player raises a hand. */
    private raisedHandBadge: RaisedHandBadge | undefined;
    /** Centre of the raised hand badge, relative to the player, in game pixels. */
    private raisedHandBadgeY = playerNameY;
    public playerName: string;
    /** The small line under the name, when there is one (a Brick that walks beside someone: "Visiting with Khalid"). */
    private caption: string | undefined;
    public sprites: Map<string, Sprite>;
    protected _lastDirection: PositionMessage_Direction = PositionMessage_Direction.DOWN;
    //private teleportation: Sprite;
    private invisible: boolean;
    private clickable: boolean;
    public companion?: Companion;
    private emote: Phaser.GameObjects.DOMElement | null = null;
    private emoteTween: Phaser.Tweens.Tween | null = null;
    private texts: Map<string, Phaser.GameObjects.DOMElement> = new Map();
    private textsToBuild = new Map();
    scene: GameScene;
    private lastRenderedSprite: string | undefined;
    private readonly _pictureStore: Readable<string | undefined>;
    /** Goes up each time the avatar is changed, so that the picture is taken again. */
    private readonly pictureVersion: Writable<number> = writable(0);
    private readonly isCurrentPlayer: boolean;
    /** The change of avatar under way: only the last one asked for is put on. */
    private lookChange = 0;
    protected readonly outlineColorStore = createColorStore();
    private outlineColorStoreUnsubscribe: Unsubscriber | undefined;
    private texturePromise: CancelablePromise<string[] | void> | undefined;
    private destroyed = false;

    /** True once destroy() has run: Phaser has then detached this character from its scene. */
    protected isDestroyed(): boolean {
        return this.destroyed;
    }

    /**
     * A deferred promise that resolves when the texture of the character is actually displayed.
     */
    private textureLoadedDeferred = new Deferred<void>();

    constructor(
        scene: GameScene,
        x: number,
        y: number,
        texturesPromise: CancelablePromise<string[]>,
        name: string,
        direction: PositionMessage_Direction,
        moving: boolean,
        frame: string | number,
        isClickable: boolean,
        companionTexturePromise: CancelablePromise<string>,
        userId?: string | null
    ) {
        super(scene, x, y /*, texture, frame*/);
        this.scene = scene;
        this.playerName = name;
        this.invisible = true;
        this.clickable = false;

        this.sprites = new Map<string, Sprite>();

        // Note: the picture store is rarely used because most of the time, we display the character sent in the space
        // by the remote player.
        // The sole place where we need the picture store is when you click on a Woka on the map and want to display
        // the Woka sprite in the popup that opens.
        this._pictureStore = derived<Writable<number>, string | undefined>(
            this.pictureVersion,
            (_version, set) => {
                let current = true;
                this.waitAndGetSnapshot()
                    .then((htmlImageElementSrc) => {
                        if (current) set(htmlImageElementSrc);
                    })
                    .catch((e) => {
                        console.warn(e);
                        if (current) set(defaultWoka);
                    });
                return () => {
                    current = false;
                };
            },
            undefined
        );

        this.isCurrentPlayer = userId != undefined;
        this.publishCurrentPlayerPicture();

        //textures are inside a Promise in case they need to be lazyloaded before use.
        this.texturePromise = texturesPromise
            .then((textures) => {
                this.addTextures(textures, frame);
                this.invisible = false;
                this.playAnimation(direction, moving);
                this.textureLoadedDeferred.resolve();
            })
            .catch((error) => {
                return lazyLoadPlayerCharacterTextures(scene.superLoad, [
                    {
                        id: "color_22",
                        url: "resources/customisation/character_color/character_color21.png",
                    },
                    {
                        id: "eyes_23",
                        url: "resources/customisation/character_eyes/character_eyes23.png",
                    },
                ])
                    .then((textures) => {
                        this.addTextures(textures, frame);
                        this.invisible = false;
                        this.playAnimation(direction, moving);
                        this.textureLoadedDeferred.resolve();
                        reportWokaLoadFailure("character", error, { userId });
                    })
                    .catch((e) => {
                        this.textureLoadedDeferred.reject(e);
                        reportWokaLoadFailure("character", error, { userId, standInError: e });
                        throw e;
                    });
            })
            .finally(() => {
                this.texturePromise = undefined;
            });

        if (typeof companionTexturePromise !== "undefined") {
            this.addCompanion(companionTexturePromise);
        }

        // We delay the creation of the name because it can take up to 16ms.
        // If we enter a zone with 100 people, that is a 1.6s freeze.
        // requestAnimationFrame has the priority over setTimeout so the game will keep running smoothly.
        setTimeout(() => {
            if (this.destroyed) {
                // The character has been destroyed before the timeout
                return;
            }

            this.usernameDisplay = new UsernameDisplay(
                scene.usernameDomLayer,
                this.x,
                this.y + playerNameY,
                this.playerName,
                () => this.placeAboveName()
            );
            this.usernameDisplay.setAvailabilityStatus(this.availabilityStatus, true);
            this.usernameDisplay.setMegaphone(this.availabilityStatus === AvailabilityStatus.SPEAKER, true);
            this.usernameDisplay.setPlayerDepth(this.depth);
            this.usernameDisplay.setHighlighted(this.pointedByPointer || this.pointedByCharacter);
            this.usernameDisplay.setCustomColor(get(this.outlineColorStore));
            this.usernameDisplay.setCaption(this.caption);
            this.usernameDisplay.setTalking(this.talking, true);
            this.placeAboveName();

            this.outlineColorStoreUnsubscribe = this.outlineColorStore.subscribe((color) => {
                this.usernameDisplay?.setCustomColor(color);
                this.scene.markDirty();
            });
            this.scene.markDirty();
        }, 0);

        scene.events.on(Phaser.Scenes.Events.POST_UPDATE, this.syncUsernameDisplay);
        this.speakerIcon = new SpeakerIcon(scene, 0, -45);
        this.add(this.speakerIcon);
        this.placeAboveName();

        if (isClickable) {
            this.setInteractive({
                hitArea: new Phaser.Geom.Circle(8, 8, interactiveRadius),
                hitAreaCallback: Phaser.Geom.Circle.Contains, //eslint-disable-line @typescript-eslint/unbound-method
                useHandCursor: true,
            });
        }

        this.setClickable(isClickable);

        scene.add.existing(this);

        this.scene.physics.world.enableBody(this);
        this.getBody().setImmovable(true);
        this.getBody().setCollideWorldBounds(true);
        this.setSize(CHARACTER_BODY_WIDTH, CHARACTER_BODY_HEIGHT);
        this.getBody().setSize(CHARACTER_BODY_WIDTH, CHARACTER_BODY_HEIGHT); //edit the hitbox to better match the character model
        this.getBody().setOffset(CHARACTER_BODY_OFFSET_X, CHARACTER_BODY_OFFSET_Y);
        this.setDepth(this.y + 16);
    }

    private publishCurrentPlayerPicture(): void {
        if (!this.isCurrentPlayer) {
            return;
        }
        this.waitAndGetSnapshot()
            .then((htmlImageElementSrc) => {
                // The layers in the snapshot: the chosen woka's, or the fallback's when those failed to load.
                currentPlayerWokaLayersStore.set(Array.from(this.sprites.keys()));
                currentPlayerWokaStore.set(htmlImageElementSrc);
            })
            .catch((e) => {
                console.warn(e);
                currentPlayerWokaStore.set(defaultWoka);
            });
    }

    private waitAndGetSnapshot(): Promise<string> {
        if (this.lastRenderedSprite) {
            return Promise.resolve(this.lastRenderedSprite);
        }
        return new Promise((resolve) => {
            // getSnapshot can be quite long (~16ms) so we delay it to avoid freezing the game.
            // Since requestAnimationFrame has the priority over setTimeout, the game will keep running smoothly.
            this.textureLoadedDeferred.promise
                .then(() => {
                    setTimeout(() => {
                        const version = get(this.pictureVersion);
                        this.getSnapshot()
                            .then((htmlImageElementSrc) => {
                                // A picture taken before the avatar was changed is not kept.
                                if (version === get(this.pictureVersion)) {
                                    this.lastRenderedSprite = htmlImageElementSrc;
                                }
                                resolve(htmlImageElementSrc);
                            })
                            .catch((e) => {
                                console.warn(e);
                                this.lastRenderedSprite = defaultWoka;
                                resolve(defaultWoka);
                            });
                    }, 0);
                })
                .catch((e) => {
                    console.warn(e);
                    this.lastRenderedSprite = defaultWoka;
                    resolve(defaultWoka);
                });
        });
    }

    public setClickable(clickable = true): void {
        if (this.clickable === clickable) {
            return;
        }
        this.clickable = clickable;
        if (clickable) {
            this.setInteractive({
                hitArea: new Phaser.Geom.Circle(8, 8, interactiveRadius),
                hitAreaCallback: Phaser.Geom.Circle.Contains, //eslint-disable-line @typescript-eslint/unbound-method
                useHandCursor: true,
            });
            return;
        }
        this.disableInteractive();
    }

    public isClickable() {
        return this.clickable;
    }

    public getPosition(): { x: number; y: number } {
        return { x: this.x, y: this.y };
    }

    /**
     * Returns position based on where player is currently facing
     * @param shift How far from player should the point of interest be.
     */
    public getDirectionalActivationPosition(shift: number): { x: number; y: number } {
        switch (this._lastDirection) {
            case PositionMessage_Direction.DOWN: {
                return { x: this.x, y: this.y + shift };
            }
            case PositionMessage_Direction.LEFT: {
                return { x: this.x - shift, y: this.y };
            }
            case PositionMessage_Direction.RIGHT: {
                return { x: this.x + shift, y: this.y };
            }
            case PositionMessage_Direction.UP: {
                return { x: this.x, y: this.y - shift };
            }
            case PositionMessage_Direction.UNRECOGNIZED: {
                return { x: this.x, y: this.y };
            }
        }
    }

    private async getSnapshot(): Promise<string> {
        const sprites = Array.from(this.sprites.values()).map((sprite) => {
            return { sprite, frame: 1 };
        });
        return TexturesHelper.getSnapshot(this.scene, ...sprites).catch((reason) => {
            console.warn(reason);
            for (const sprite of this.sprites.values()) {
                // we can be sure that either predefined woka or body texture is at this point loaded
                if (sprite.texture.key.includes("color") || sprite.texture.key.includes("male")) {
                    return this.scene.textures.getBase64(sprite.texture.key);
                }
            }
            return "male1";
        });
    }

    public toggleTalk(show = true, forceClose = false): void {
        if (this.getAvailabilityStatus() === AvailabilityStatus.SPEAKER) {
            this.talking = false;
            this.usernameDisplay?.setTalking(false, forceClose);
            this.speakerIcon.show(show, forceClose);
        } else {
            this.talking = show;
            this.usernameDisplay?.setTalking(show, forceClose);
            this.speakerIcon.show(false, forceClose);
        }
        this.placeAboveName();
        this.scene?.markDirty();
    }

    public setAvailabilityStatus(availabilityStatus: AvailabilityStatusType, instant = false): void {
        if (availabilityStatus !== AvailabilityStatus.UNCHANGED) {
            this.availabilityStatus = availabilityStatus;
        }
        this.usernameDisplay?.setAvailabilityStatus(availabilityStatus, instant);
        if (availabilityStatus !== AvailabilityStatus.UNCHANGED) {
            this.usernameDisplay?.setMegaphone(availabilityStatus === AvailabilityStatus.SPEAKER);
        }
        this.placeAboveName();
        this.scene?.markDirty();
    }

    /** A gold hand with the number in line above the name, or none (undefined) when the hand is down. */
    public setRaisedHand(position: number | undefined): void {
        if (position !== undefined) {
            this.raisedHandBadge ??= new RaisedHandBadge(this.scene.usernameDomLayer);
        }
        this.raisedHandBadge?.showPlace(position);
        this.placeAboveName();
        this.syncUsernameDisplay();
        this.scene.markDirty();
    }

    /**
     * The speaker icon and the raised hand badge stand above the name pill, and above the talk bubble while it shows.
     * The pill changes size with the zoom, so this runs again whenever it does.
     */
    private placeAboveName(): void {
        const pillTop = playerNameY - (this.usernameDisplay?.getPillHeight() ?? PLAYER_NAME_HEIGHT);
        let top = pillTop;
        if (this.usernameDisplay?.isTalking()) {
            top = pillTop - this.usernameDisplay.getBubbleExtent();
        }
        this.speakerIcon.setBaseY(pillTop - ABOVE_NAME_GAP - this.speakerIcon.restingHeight / 2);
        if (this.speakerIcon.isShown()) {
            top = pillTop - ABOVE_NAME_GAP * 2 - this.speakerIcon.restingHeight;
        }
        // Centred above the name, so a woka standing close by never covers it.
        this.raisedHandBadgeY = top - ABOVE_NAME_GAP - RAISED_HAND_BADGE_HEIGHT / 2;
    }

    /**
     * Faded: the game is getting back in after the connection dropped, and this player may have moved meanwhile.
     * The picture of the room shown until then is taken with it (#958).
     */
    public setFaded(faded: boolean): void {
        const alpha = faded ? 0.45 : 1;
        this.setAlpha(alpha);
        this.companion?.setAlpha(alpha);
        this.usernameDisplay?.setFaded(faded);
        this.raisedHandBadge?.setFaded(faded);
    }

    public getAvailabilityStatus() {
        return this.usernameDisplay?.getAvailabilityStatus() ?? this.availabilityStatus;
    }

    public addCompanion(texturePromise: CancelablePromise<string>): void {
        this.companion = new Companion(this.scene, this.x, this.y, texturePromise);
        this.companion.setAlpha(this.alpha);
    }

    /** Puts another companion beside the character, or none. */
    public changeCompanion(texturePromise: CancelablePromise<string> | undefined): void {
        this.companion?.destroy();
        this.companion = undefined;
        if (texturePromise) {
            this.addCompanion(texturePromise);
        }
        this.scene.markDirty();
    }

    /** The name above the character. */
    public changeName(name: string): void {
        this.playerName = name;
        this.usernameDisplay?.setName(name);
        this.placeAboveName();
        this.scene.markDirty();
    }

    /**
     * Puts on another avatar. The one worn stays until the new pictures are there, and stays for good when they cannot
     * be loaded.
     */
    public async changeTextures(texturesPromise: PromiseLike<string[]>): Promise<void> {
        const change = ++this.lookChange;
        const textures = await texturesPromise;
        if (this.destroyed || change !== this.lookChange) {
            return;
        }
        if (textures.length < 1 || textures.some((texture) => !this.scene.textures.exists(texture))) {
            throw new CharacterTextureError("The new avatar could not be loaded");
        }
        // The avatar the character came in with may still be loading: it must not be put on over the new one.
        this.texturePromise?.cancel();
        this.texturePromise = undefined;
        for (const sprite of this.sprites.values()) {
            this.scene.sys.updateList.remove(sprite);
            this.remove(sprite, true);
        }
        this.sprites.clear();
        this.addTextures(textures, 1);
        // Below what is already shown around the character (a say line, an emote).
        for (const sprite of Array.from(this.sprites.values()).reverse()) {
            this.sendToBack(sprite);
        }
        this.invisible = false;
        const velocity = this.getBody().velocity;
        this.playAnimation(this._lastDirection, velocity.x !== 0 || velocity.y !== 0);
        this.textureLoadedDeferred.resolve();

        this.lastRenderedSprite = undefined;
        this.pictureVersion.update((version) => version + 1);
        this.publishCurrentPlayerPicture();
        this.scene.markDirty();
    }

    private addTextures(textures: string[], frame?: string | number): void {
        if (textures.length < 1) {
            throw new CharacterTextureError("No texture given");
        }

        for (const texture of textures) {
            // The sprites are kept by texture: a second one of the same would be drawn but never removed.
            if (this.sprites.has(texture)) continue;
            if (this.scene && !this.scene.textures.exists(texture)) {
                throw new CharacterTextureError(`Texture "${texture}" not found`);
            }
            const sprite = new Sprite(this.scene, 0, 0, texture, frame);
            this.add(sprite);
            getPlayerAnimations(texture).forEach((d) => {
                if (!this.scene.anims.exists(d.key)) {
                    this.scene.anims.create({
                        key: d.key,
                        frames: this.scene.anims.generateFrameNumbers(d.frameModel, { frames: d.frames }),
                        frameRate: d.frameRate,
                        repeat: d.repeat,
                    });
                }
            });
            // Needed, otherwise, animations are not handled correctly.
            if (this.scene) {
                this.scene.sys.updateList.add(sprite);
            }
            this.sprites.set(texture, sprite);
        }
    }

    protected playAnimation(direction: PositionMessage_Direction, moving: boolean): void {
        if (this.invisible) return;
        for (const [texture, sprite] of this.sprites.entries()) {
            if (!sprite.anims) {
                console.error("ANIMS IS NOT DEFINED!!!");
                return;
            }
            const directionStr = ProtobufClientUtils.toDirectionString(direction);
            if (moving && (!sprite.anims.currentAnim || sprite.anims.currentAnim.key !== directionStr)) {
                sprite.play(texture + "-" + directionStr + "-" + PlayerAnimationTypes.Walk, true);
            } else if (!moving) {
                sprite.anims.play(texture + "-" + directionStr + "-" + PlayerAnimationTypes.Idle, true);
            }
        }
    }

    protected getBody(): Phaser.Physics.Arcade.Body {
        const body = this.body;
        if (!(body instanceof Phaser.Physics.Arcade.Body)) {
            throw new Error("Container does not have arcade body");
        }
        return body;
    }

    stop() {
        this.getBody().setVelocity(0, 0);
        this.playAnimation(this._lastDirection, false);
    }

    /**
     * Shows a Say line (stacked, each on its own 5s timer) or a Think cloud above the character.
     * An empty Say only removes lines past their lifetime; an empty Think removes the cloud.
     * Local and remote players both go through here, so they behave the same.
     */
    say(text: string, type: SayMessageType) {
        this.scene.markDirty();
        if (!text && !this.sayStack) {
            return;
        }
        const stack = this.getSayStack();

        switch (type) {
            case SayMessageType.SpeechBubble:
            case SayMessageType.UNRECOGNIZED: {
                stack.say(text);
                break;
            }
            case SayMessageType.ThinkingCloud: {
                stack.think(text);
                break;
            }
            default: {
                const _exhaustiveCheck: never = type;
            }
        }
    }

    private getSayStack(): SayStack {
        if (!this.sayStack) {
            const view = new SayStackDomView(() => this.scene?.markDirty());
            this.sayStackView = view;
            this.sayStackElement = new DOMElement(this.scene, 0, SAY_STACK_BOTTOM_Y, view.getElement());
            this.add(this.sayStackElement);
            this.sayStack = new SayStack(view);
        }
        return this.sayStack;
    }

    private destroySayStack(): void {
        this.sayStack?.destroy();
        this.sayStack = undefined;
        this.sayStackView?.destroy();
        this.sayStackView = undefined;
        if (this.sayStackElement) {
            this.remove(this.sayStackElement);
            this.sayStackElement.destroy();
            this.sayStackElement = undefined;
        }
    }

    /** Says a little more under the name, or nothing. */
    public setCaption(caption: string | undefined): void {
        if (this.caption === caption) return;
        this.caption = caption;
        this.usernameDisplay?.setCaption(caption);
        this.scene.markDirty();
    }

    destroy(): void {
        this.usernameDisplay?.destroy();
        this.raisedHandBadge?.destroy();
        for (const sprite of this.sprites.values()) {
            if (this.scene) {
                this.scene.sys.updateList.remove(sprite);
            }
        }
        this.scene?.events.off(Phaser.Scenes.Events.POST_UPDATE, this.syncUsernameDisplay);
        this.texturePromise?.cancel();
        this.destroySayStack();
        this.list.forEach((objectContaining) => objectContaining.destroy());
        this.outlineColorStoreUnsubscribe?.();
        this.destroyed = true;
        super.destroy();
    }

    playEmote(emote: string) {
        this.cancelPreviousEmote();
        // Emotes play above the say stack, whatever its height.
        const stackHeight = this.sayStackView?.getHeight() ?? 0;
        const emoteY =
            stackHeight > 0 ? Math.min(EMOTE_Y, SAY_STACK_BOTTOM_Y - stackHeight - EMOTE_ABOVE_STACK_GAP) : EMOTE_Y;
        const span = document.createElement("span");
        // Remote players control this value. Display it as text even if the server is older or compromised.
        span.textContent = emote;
        this.emote = new DOMElement(this.scene, -1, emoteY - EMOTE_Y, span, "z-index:10;");
        // Phaser writes the depth as the z-index, so this keeps the emote in front of every player name.
        this.emote.setDepth(DEPTH_EMOTE_INDEX);
        this.emote.setAlpha(0);
        this.add(this.emote);
        this.createStartTransition(emoteY);
    }

    playText(
        id: string,
        text: string,
        duration = 10000,
        callback = () => this.destroyText(id),
        createStackAnimation = true,
        type: "warning" | "message" = "message",
        icon?: "sound"
    ) {
        if (this.texts.has(id)) {
            this.destroyText(id);
        }
        this.textsToBuild.set(id, { text, duration, callback, type, icon });

        // If there is already one text created, we don't need to create a stack animation
        if (this.texts.size == 1 && createStackAnimation) {
            this.createStackAnimationForMultiText();
            return;
        }

        const speechDomElement = new SpeechDomElement(
            id,
            text,
            this.scene,
            -1,
            -30 + this.texts.size * 2,
            callback,
            type,
            icon
        );
        this.add(speechDomElement);
        this.texts.set(id, speechDomElement);
        speechDomElement.play(-1, -50 + this.texts.size * 2, duration, (id) => {
            this.destroyText(id);
        });
    }

    private createStartTransition(emoteY: number) {
        this.emoteTween = this.scene?.tweens.add({
            targets: this.emote,
            props: {
                alpha: 1,
                y: emoteY,
            },
            ease: "Power2",
            duration: 500,
            onComplete: () => {
                this.startPulseTransition(emoteY);
            },
        });
    }

    private startPulseTransition(emoteY: number) {
        if (this.emote) {
            this.emoteTween = this.scene?.tweens.add({
                targets: this.emote,
                props: {
                    y: emoteY + EMOTE_Y * 0.3,
                    scale: this.emote.scale * 1.1,
                },
                duration: 250,
                yoyo: true,
                repeat: 1,
                completeDelay: 200,
                onComplete: () => {
                    this.startExitTransition(emoteY);
                },
            });
        }
    }

    private startExitTransition(emoteY: number) {
        this.emoteTween = this.scene?.tweens.add({
            targets: this.emote,
            props: {
                alpha: 0,
                y: emoteY + EMOTE_Y,
            },
            ease: "Power2",
            duration: 500,
            onComplete: () => {
                this.destroyEmote();
            },
        });
    }

    private cancelPreviousEmote() {
        if (!this.emote) return;

        this.emoteTween?.remove();
        this.destroyEmote();
    }

    private destroyEmote() {
        this.emote?.destroy();
        this.emote = null;
    }

    destroyText(id: string) {
        const text = this.texts.get(id);
        text?.destroy();
        this.texts.delete(id);
        this.textsToBuild.delete(id);
    }

    destroyAllText() {
        for (const [id] of this.texts) {
            this.destroyText(id);
        }
    }

    private createStackAnimationForMultiText() {
        // Destroy all texts and recreate them
        this.texts.forEach((text, id) => {
            // Destroy and remove the text from the map
            text.destroy();
            this.texts.delete(id);
        });

        // Recreate all texts in the correct order (from the biggest length to the smallest)
        Array.from(this.textsToBuild.entries())
            .sort((a, b) => a[1].text.length - b[1].text.length)
            .forEach(([id, { text, duration, callback, type, icon }]) => {
                this.playText(id, text, duration, callback, false, type, icon);
            });
    }

    public get pictureStore(): PictureStore {
        return this._pictureStore;
    }

    public setFollowOutlineColor(color: number): void {
        this.outlineColorStore.setFollowColor(color);
    }

    public removeFollowOutlineColor(): void {
        this.outlineColorStore.removeFollowColor();
    }

    public setApiOutlineColor(color: number): void {
        this.outlineColorStore.setApiColor(color);
    }

    public removeApiOutlineColor(): void {
        this.outlineColorStore.removeApiColor();
    }

    public pointerOverOutline(color: number): void {
        this.pointedByPointer = true;
        this.outlineColorStore.pointerOver(color);
        this.refreshNameHighlight();
    }

    public pointerOutOutline(): void {
        this.pointedByPointer = false;
        this.outlineColorStore.pointerOut();
        this.refreshNameHighlight();
    }

    public characterCloseByOutline(color: number): void {
        this.pointedByCharacter = true;
        this.outlineColorStore.characterCloseBy(color);
        this.refreshNameHighlight();
    }

    public characterFarAwayOutline(): void {
        this.pointedByCharacter = false;
        this.outlineColorStore.characterFarAway();
        this.refreshNameHighlight();
    }

    /** The lighter name pill, with the full name, while the pointer is over the player or the current player is next to them. */
    private refreshNameHighlight(): void {
        this.usernameDisplay?.setHighlighted(this.pointedByPointer || this.pointedByCharacter);
        this.scene?.markDirty();
    }

    /**
     * Returns a promise that resolves as soon as a texture is displayed for the user.
     * The promise will return when the required texture is loaded OR when the fallback texture is loaded (in case
     * the required texture could not be loaded).
     */
    public getTextureLoadedPromise(): PromiseLike<void> {
        return this.textureLoadedDeferred.promise;
    }

    public get lastDirection(): PositionMessage_Direction {
        return this._lastDirection;
    }

    public handlePressSpacePlayerTextCallback() {
        for (const [, text] of this.texts) {
            (text as SpeechDomElement).callback();
        }
    }
}
