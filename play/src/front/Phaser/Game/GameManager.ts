import type { Readable, Unsubscriber } from "svelte/store";
import { get, writable } from "svelte/store";
import * as Sentry from "@sentry/svelte";
import { connectionManager } from "../../Connection/ConnectionManager";
import { localUserStore } from "../../Connection/LocalUserStore";
import { Room } from "../../Connection/Room";
import { MEMBERS_ONLY_CODE, forgetDeniedRoom, membersOnlyExit } from "../../Connection/MembersOnlyExit";
import { showHelpCameraSettings } from "../../Stores/HelpSettingsStore";
import {
    availabilityStatusStore,
    requestedCameraDeviceIdStore,
    requestedCameraState,
    requestedMicrophoneDeviceIdStore,
    requestedMicrophoneState,
} from "../../Stores/MediaStore";
import { menuIconVisiblilityStore, userIsConnected } from "../../Stores/MenuStore";
import { EnableCameraSceneName } from "../Login/EnableCameraScene";
import { LoginSceneName } from "../Login/LoginScene";
import { SelectCharacterSceneName } from "../Login/SelectCharacterScene";
import { EmptySceneName } from "../Login/EmptyScene";
import { gameSceneIsLoadedStore, waitForGameSceneStore } from "../../Stores/GameSceneStore";
import { myCameraStore } from "../../Stores/MyMediaStore";
import { SelectCompanionSceneName } from "../Login/SelectCompanionScene";
import { errorScreenStore } from "../../Stores/ErrorScreenStore";
import { ApiError } from "../../Stores/Errors/ApiError";
import { hasCapability } from "../../Connection/Capabilities";
import type { StepAfterName } from "../../Connection/LocalUserUtils";
import { stepAfterName } from "../../Connection/LocalUserUtils";
import type { ChatConnectionInterface } from "../../Chat/Connection/ChatConnection";
import { ADMIN_URL, MATRIX_PUBLIC_URI } from "../../Enum/EnvironmentVariable";
import { InvalidLoginTokenError, MatrixClientWrapper } from "../../Chat/Connection/Matrix/MatrixClientWrapper";
import { MatrixChatConnection } from "../../Chat/Connection/Matrix/MatrixChatConnection";
import { VoidChatConnection } from "../../Chat/Connection/VoidChatConnection";
import { loginTokenErrorStore, isMatrixChatEnabledStore } from "../../Stores/ChatStore";
import { initializeChatVisibilitySubscription } from "../../Chat/Stores/ChatStore";
import { keepOnlyProximityHistory } from "../../Chat/Stores/ProximitySessionStore";
import { softReconnect } from "../../Connection/SoftReconnect";
import { openChat } from "../../Chat/openChat";
import { chatBeforeRoomStore, comingRoomStore, roomFailureOf } from "../../Home/ChatBeforeRoom";
import { homeSheetStore } from "../../Home/HomeSheets";
import { botApiService } from "../../external-modules/bots/services/BotApiService";
import { getBotServerUrl } from "../../external-modules/bots/services/BotServerUrl";
import { roomHasChatStore } from "../../Home/HomePanelStore";
import { opensOnHome } from "../../Home/HomeStart";
import { lookingInStore, startLookingIn, walkedIntoRoom } from "../../Home/LookIn";
import { forgetRoomPictures, roomIsClosed } from "../../Home/Pictures/RoomPictures";
import { GameScene } from "./GameScene";
/**
 * This class should be responsible for any scene starting/stopping
 */
export class GameManager {
    private playerName: string | null = null;
    private readonly _playerNameStore = writable("");
    private characterTextureIds: string[] | null;
    private companionTextureId: string | null;
    private startRoom!: Room;
    /** What the page load decided the player still has to pick, so the step after the name page can follow it. */
    private loadNextScene: "selectCharacterScene" | "selectCompanionScene" | "gameScene" = "gameScene";
    private currentGameSceneName: string | null = null;
    /**
     * The scene that lost its connection, while the room is kept on screen (#958): the chat stays open over it, and
     * whenever no scene is there (until the next one is created, again if it drops too) it is the one the chat reaches,
     * as the components it already shows do.
     */
    private replacedGameScene: GameScene | undefined;
    // Note: this scenePlugin is the scenePlugin of the EntryScene. We should always provide a key in methods called on this scenePlugin.
    private scenePlugin!: Phaser.Scenes.ScenePlugin;
    private visitCardUrl: string | null = null;
    private matrixServerUrl: string | undefined = undefined;
    private chatConnectionPromise: Promise<ChatConnectionInterface> | undefined;
    private matrixClientWrapper: MatrixClientWrapper | undefined;
    private _chatConnection: ChatConnectionInterface | undefined;
    /** The scene of the room that is on its way while the chats are up (comingRoomStore). */
    private comingSceneKey: string | undefined;
    private roomTries = 0;
    private chatVisibilitySubscription: Unsubscriber | undefined;

    constructor() {
        this.setPlayerName(localUserStore.getName());
        this.characterTextureIds = localUserStore.getCharacterTextures();
        this.companionTextureId = localUserStore.getCompanionTextureId();
        this.chatVisibilitySubscription = initializeChatVisibilitySubscription();
        // Back in, or a screen took over: nothing on screen holds the scene that lost its connection any more.
        // For the page's whole life, as this one is.
        // eslint-disable-next-line svelte/no-ignored-unsubscribe
        softReconnect.subscribe((state) => {
            if (!state?.picture) this.replacedGameScene = undefined;
        });
    }

    public async init(scenePlugin: Phaser.Scenes.ScenePlugin): Promise<string> {
        this.scenePlugin = scenePlugin;
        const result = await connectionManager.initGameConnexion();
        if (result instanceof URL) {
            // replace, not assign: this page (/login, or a room that needs sign-in) only forwards to the sign-in page,
            // so it must not stay in the history. Back from the sign-in page then returns to the room, not here. #986
            window.location.replace(result.toString());
            // window.location.replace is not immediate and Javascript keeps running after.
            // so we need to redirect to an empty Phaser scene, waiting for the redirection to take place
            return EmptySceneName;
        }
        if (result.nextScene === "errorScene") {
            if (result.error instanceof Error) {
                errorScreenStore.setException(result.error);
            } else {
                errorScreenStore.setErrorFromApi(result.error);
            }
            return EmptySceneName;
        }
        this.startRoom = result.room;
        this.loadNextScene = result.nextScene;
        this.loadMap(this.startRoom);
        roomHasChatStore.set(this.startRoom.isChatEnabled);

        const preferredAudioInputDeviceId = localUserStore.getPreferredAudioInputDevice();
        const preferredVideoInputDeviceId = localUserStore.getPreferredVideoInputDevice();

        console.info("Preferred audio input device: " + preferredAudioInputDeviceId);
        console.info("Preferred video input device: " + preferredVideoInputDeviceId);

        if (preferredVideoInputDeviceId) requestedCameraDeviceIdStore.set(preferredVideoInputDeviceId);
        if (preferredAudioInputDeviceId) requestedMicrophoneDeviceIdStore.set(preferredAudioInputDeviceId);

        //If player name was not set show login scene with player name
        //If Room si not public and Auth was not set, show login scene to authenticate user (OpenID - SSO - Anonymous)
        if (
            !this.playerName ||
            (this.startRoom.authenticationMandatory && !localUserStore.getAuthToken()) ||
            // Without an avatar yet: the first page has the name filled in, and the avatars.
            result.nextScene === "selectCharacterScene"
        ) {
            return LoginSceneName;
        } else if (result.nextScene === "selectCompanionScene") {
            return SelectCompanionSceneName;
        }
        if (result.refused) {
            // No room is shown: the one they asked for is closed to them, and they did not ask for the start room.
            startLookingIn();
            if (this.roomDidNotOpen(result.refused.room, result.refused.code)) return EmptySceneName;
        }
        if (this.opensOnChats) {
            // Which camera and microphone is asked when they first walk in (HomeRooms.ts).
            this.showChatsBeforeRoom(true);
        } else if (preferredVideoInputDeviceId === undefined || preferredAudioInputDeviceId === undefined) {
            return EnableCameraSceneName;
        }
        this.activeMenuSceneAndHelpCameraSettings();
        //TODO fix to return href with # saved in localstorage
        return this.startRoom.key;
    }

    /** Whether this visit starts on the chats, looking in the room, and not in the room itself (see HomeStart.ts). */
    public get opensOnChats(): boolean {
        return opensOnHome({
            signedIn: localUserStore.isLogged(),
            chatEnabled: this.startRoom.isChatEnabled,
            embedded: window.self !== window.top,
            returning: connectionManager.returningToRoom,
            hash: window.location.hash,
            roomId: this.startRoom.id,
            openedNow: connectionManager.openedUniverseNow,
            walkedInto: walkedIntoRoom(),
        });
    }

    /** The chats come first, with the room beside them, or above them on a phone: neither waits for the other. */
    private showChatsBeforeRoom(beenThere: boolean): void {
        startLookingIn();
        this.bringUpChats(this.startRoom);
        this.roomIsComing(this.startRoom, undefined, beenThere);
        openChat("home");
    }

    private bringUpChats(room: Room): void {
        // Who is where, your places and the requests come from Orbit, and don't wait for the room either.
        botApiService.initialize(localUserStore.getAuthToken(), ADMIN_URL, room.key, getBotServerUrl());
        chatBeforeRoomStore.set(true);
        // Has the connection made at once (chatConnection), which the chat's components read as they come up.
        this.getChatConnection().catch((error: unknown) => {
            console.error("Could not connect the chats", error);
            Sentry.captureException(error);
        });
    }

    /** The home (the tabs and the chats) is there for this person here, so it can stay up whatever the room does. */
    public get homeStaysUp(): boolean {
        return get(userIsConnected) && get(roomHasChatStore) && window.self === window.top;
    }

    /** Another room loads in the place of the one on screen: the chats, the tabs and what they opened stay up. */
    public roomIsComing(room: Room, sceneKey = room.key, lastPlace = false): void {
        this.comingSceneKey = sceneKey;
        comingRoomStore.set({ room, lastPlace });
        if (this.homeStaysUp) chatBeforeRoomStore.set(true);
    }

    /**
     * A room did not open, or closed on this person. With the home up it says so in the room's place, and everything else
     * goes on. Returns false where there is no home, or when the error is not about the room: its own screen then shows.
     * The scene is the caller's to close (GameScene.closeUnopened).
     */
    public roomDidNotOpen(room: Room, code: string | undefined): boolean {
        const failure = roomFailureOf(code);
        if (!failure || !this.homeStaysUp) return false;
        softReconnect.cancel();
        errorScreenStore.delete();
        if (code === MEMBERS_ONLY_CODE) {
            roomIsClosed(room.href);
            // It is not their last room: opening Universe again goes to the one they came from, or to the start room.
            forgetDeniedRoom(membersOnlyExit(room.key, window.location.href)).catch((error: unknown) =>
                console.error(error)
            );
        }
        this.setUpRoom(room);
        comingRoomStore.set({ room, failure });
        this.bringUpChats(room);
        if (failure === "old") homeSheetStore.set({ kind: "newVersion", wasInRoom: !get(lookingInStore) });
        return true;
    }

    /** Opens a room while there is none on screen: the last one did not open. That one again too, as it may have changed. */
    public async openRoomInstead(url: string, name?: string): Promise<void> {
        const room = { href: url, key: url, roomName: name };
        comingRoomStore.set({ room });
        try {
            const found = await Room.createRoom(new URL(url));
            this.scenePlugin.run(this.setUpRoom(found));
            comingRoomStore.set({ room: found });
        } catch (error) {
            console.warn("The room did not open", error);
            const code =
                error instanceof ApiError && "code" in error.errorApiData ? error.errorApiData.code : undefined;
            comingRoomStore.set({ room, failure: roomFailureOf(code) ?? "failed" });
        }
    }

    /** A scene for the room, not started: what the chats read until it is. Returns its key. */
    private setUpRoom(room: Room): string {
        const last = this.comingSceneKey;
        this.roomTries++;
        const sceneKey = `${room.key}#${this.roomTries}`;
        this.scenePlugin.add(sceneKey, new GameScene(room, sceneKey), false);
        this.comingSceneKey = sceneKey;
        // The one before it was only there for the chats, and never started.
        if (last?.includes("#")) this.scenePlugin.remove(last);
        return sceneKey;
    }

    /** The room's scene while the chats are up before it (see chatBeforeRoomStore): it exists, but nothing in it does yet. */
    private sceneBeingLoaded(): GameScene | undefined {
        if (!get(chatBeforeRoomStore)) return undefined;
        const scene = this.scenePlugin.get(this.comingSceneKey ?? this.startRoom.key);
        return scene instanceof GameScene ? scene : undefined;
    }

    public setPlayerName(name: string | null): void {
        this.playerName = name;
        this._playerNameStore.set(name ?? "");
    }

    /** Your name, for what shows it while it can change. */
    public get playerNameStore(): Readable<string> {
        return this._playerNameStore;
    }

    public setVisitCardUrl(visitCardUrl: string): void {
        this.visitCardUrl = visitCardUrl;
    }

    public setCharacterTextureIds(textureIds: string[]): void {
        this.characterTextureIds = textureIds;
        // Only save the textures if the user is not logged in
        // If the user is logged in, the textures will be fetched from the server. No need to save them locally.
        if (!localUserStore.isLogged() || !hasCapability("api/save-textures")) {
            localUserStore.setCharacterTextures(textureIds);
        }
    }

    getPlayerName(): string | null {
        return this.playerName;
    }

    get myVisitCardUrl(): string | null {
        return this.visitCardUrl;
    }

    getCharacterTextureIds(): string[] | null {
        return this.characterTextureIds;
    }

    setCompanionTextureId(textureId: string | null): void {
        this.companionTextureId = textureId;
    }

    getCompanionTextureId(): string | null {
        return this.companionTextureId;
    }

    public loadMap(room: Room) {
        const roomID = room.key;

        const gameIndex = this.scenePlugin.getIndex(roomID);
        if (gameIndex === -1) {
            const game: Phaser.Scene = new GameScene(room);
            this.scenePlugin.add(roomID, game, false);
        }
    }

    public goToStartingMap(): void {
        console.info("starting " + (this.currentGameSceneName || this.startRoom.key));
        this.scenePlugin.start(this.currentGameSceneName || this.startRoom.key);
        this.activeMenuSceneAndHelpCameraSettings();
    }

    /**
     * @private
     * @return void
     */
    private activeMenuSceneAndHelpCameraSettings(): void {
        if (!get(myCameraStore)) {
            return;
        }

        if (
            !localUserStore.getHelpCameraSettingsShown() &&
            (!get(requestedMicrophoneState) || !get(requestedCameraState))
        ) {
            showHelpCameraSettings(true);
            localUserStore.setHelpCameraSettingsShown();
        }
    }

    public gameSceneIsCreated(scene: GameScene) {
        this.currentGameSceneName = scene.scene.key;
        // The page does not reload between maps: what is saved from here on belongs to this map's room.
        connectionManager.setCurrentRoom(scene.room);
        menuIconVisiblilityStore.set(true);
    }

    /**
     * Temporary leave a gameScene to go back to the loginScene for example.
     * This will close the socket connections and stop the gameScene, but won't remove it.
     */
    leaveGame(targetSceneName: string, sceneClass: Phaser.Scene): void {
        this.closeGameScene();
        if (!this.scenePlugin.get(targetSceneName)) {
            this.scenePlugin.add(targetSceneName, sceneClass, false);
        }
        this.scenePlugin.run(targetSceneName);
    }

    closeGameScene(): void {
        // A screen takes the room over: the picture, the pill and the 10 s wait of a reconnect still under way end here
        // (#1047). Otherwise the "Reconnecting" screen would come up over that screen.
        softReconnect.cancel();
        gameSceneIsLoadedStore.set(false);
        const gameScene = this.scenePlugin.get(this.currentGameSceneName ?? "default");

        if (!(gameScene instanceof GameScene)) {
            throw new Error("Not the Game Scene");
        }

        gameScene.cleanupClosingScene();
        keepOnlyProximityHistory();
        gameScene.createSuccessorGameScene(false, false);
        menuIconVisiblilityStore.set(false);
    }

    /**
     * follow up to leaveGame()
     */
    /** Whether a room was left for a step like the name screen, so that step can lead back into it. */
    public get canResumeGame(): boolean {
        return this.currentGameSceneName !== null;
    }

    tryResumingGame(fallbackSceneName: string) {
        if (this.currentGameSceneName) {
            this.scenePlugin.start(this.currentGameSceneName);
            menuIconVisiblilityStore.set(true);
        } else {
            this.scenePlugin.run(fallbackSceneName);
        }
    }

    /**
     * Leaves the name page. Back in the room when one was left open for it. Otherwise (a visit that starts at the name
     * page) the Woka picker opens only if the player has no valid Woka yet, as upstream WorkAdventure does: a player
     * who already has one is not asked to pick it again.
     */
    public goToNextSceneAfterName(): void {
        if (this.currentGameSceneName) {
            this.tryResumingGame(SelectCharacterSceneName);
            return;
        }
        const step = stepAfterName({
            // The device's Woka too: a guest back from a login got theirs restored there after this was read.
            characterTextureIds: this.characterTextureIds?.length
                ? this.characterTextureIds
                : localUserStore.getCharacterTextures(),
            loadNextScene: this.loadNextScene,
        });
        if (step === "camera" && this.opensOnChats) {
            this.showChatsBeforeRoom(false);
            this.goToStartingMap();
            return;
        }
        const scenes: Record<StepAfterName, string> = {
            wokaPicker: SelectCharacterSceneName,
            companionPicker: SelectCompanionSceneName,
            camera: EnableCameraSceneName,
        };
        this.scenePlugin.run(scenes[step]);
    }

    /** Back from the camera page to the name and the avatar, before the first room. */
    public goToFirstPage(sceneName: string, scene: Phaser.Scene): void {
        if (!this.scenePlugin.get(sceneName)) this.scenePlugin.add(sceneName, scene, false);
        this.scenePlugin.run(sceneName);
    }

    /** The avatar and who comes along were picked on the first page: no picker comes after it. */
    public looksArePicked(): void {
        this.loadNextScene = "gameScene";
    }

    /**
     * Rejoins the current room, after a rename for example: the same as leaving it for a login step and coming back.
     */
    public rejoinCurrentRoom(): void {
        if (!this.currentGameSceneName) return;
        if (this.homeStaysUp) {
            this.joinAgainOnceIn(this.tryGetCurrentGameScene());
            return;
        }
        this.closeGameScene();
        this.tryResumingGame(SelectCharacterSceneName);
    }

    /** With the home up nothing goes away. A room that still loads joins with what was true when it began: it goes first. */
    private joinAgainOnceIn(scene: GameScene | undefined): void {
        if (!scene) return;
        const again = () => scene.joinAgain("changing").catch((e: unknown) => console.error("Could not join again", e));
        if (get(gameSceneIsLoadedStore)) {
            void again();
            return;
        }
        // Ends with the first room that is in, this one or another that took its place.
        let stop: (() => void) | undefined = undefined;
        stop = gameSceneIsLoadedStore.subscribe((loaded) => {
            if (!loaded) return;
            stop?.();
            if (this.tryGetCurrentGameScene() === scene) void again();
        });
    }

    /**
     * Tries to stop the current scene.
     * @param fallbackSceneName
     */
    tryToStopScene(fallbackSceneName: string) {
        this.scenePlugin.stop(fallbackSceneName);
    }

    public getCurrentGameScene(): GameScene {
        const gameScene = this.tryGetCurrentGameScene() ?? this.replacedGameScene ?? this.sceneBeingLoaded();
        if (gameScene) return gameScene;
        throw new GameSceneNotFoundError("Not the Game Scene");
    }

    /**
     * The scene the chat reads its proximity chat from. The next scene is current as soon as it is created, but has no
     * chat until the connection is back: while the room stays on screen, the chat keeps reaching the scene that lost
     * its connection until then (#1051). Everything else keeps using `getCurrentGameScene()`.
     */
    public getChatGameScene(): GameScene {
        const gameScene = this.tryGetCurrentGameScene();
        if (gameScene && (gameScene.hasProximityChatRoom || !this.replacedGameScene)) return gameScene;
        const otherScene = this.replacedGameScene ?? this.sceneBeingLoaded();
        if (otherScene) return otherScene;
        throw new GameSceneNotFoundError("Not the Game Scene");
    }

    /** The current scene is going away while the room stays on screen (see replacedGameScene). */
    public keepReplacedGameScene(scene: GameScene): void {
        this.replacedGameScene = scene;
    }

    /**
     * The current game scene, or undefined while there is none (a reconnect or a map change is swapping it).
     * For UI that can mount or react during that swap and must not throw.
     */
    public tryGetCurrentGameScene(): GameScene | undefined {
        const gameScene = this.scenePlugin.get(
            this.currentGameSceneName == undefined ? "default" : this.currentGameSceneName
        );
        return gameScene instanceof GameScene ? gameScene : undefined;
    }

    public get currentStartedRoom() {
        return this.startRoom;
    }

    /**
     * The room of the map the player is on now. `currentStartedRoom` is the page's first room: walking through an exit
     * starts another map without reloading the page, so it does not follow the player.
     */
    public get currentMapRoom(): Room {
        return this.tryGetCurrentGameScene()?.room ?? this.startRoom;
    }

    public setMatrixServerUrl(matrixServerUrl: string | undefined) {
        this.matrixServerUrl = matrixServerUrl;
    }

    public getMatrixServerUrl(): string | undefined {
        return this.matrixServerUrl;
    }

    public async getChatConnection(): Promise<ChatConnectionInterface> {
        if (this.chatConnectionPromise) {
            return this.chatConnectionPromise;
        }

        const matrixServerUrl = this.getMatrixServerUrl() ?? MATRIX_PUBLIC_URI;

        if (matrixServerUrl && get(userIsConnected)) {
            this.matrixClientWrapper = new MatrixClientWrapper(matrixServerUrl, localUserStore);

            const matrixClientPromise = this.matrixClientWrapper.initMatrixClient();

            matrixClientPromise.catch((e) => {
                if (e instanceof InvalidLoginTokenError) {
                    loginTokenErrorStore.set(true);
                }
            });

            const matrixChatConnection = new MatrixChatConnection(matrixClientPromise, availabilityStatusStore);
            this._chatConnection = matrixChatConnection;

            this.chatConnectionPromise = matrixChatConnection.init().then(() => matrixChatConnection);
            isMatrixChatEnabledStore.set(true);

            try {
                // Up before the room, the chats are there only because the room has them (opensOnHome).
                const room = get(chatBeforeRoomStore) ? this.startRoom : (await waitForGameSceneStore()).room;

                if (room.isChatEnabled) {
                    return this.chatConnectionPromise;
                }
            } catch (e) {
                console.error(e);
                Sentry.captureException(e);
            }

            matrixChatConnection.destroy().catch((e) => {
                console.error(e);
                Sentry.captureException(e);
            });
            return new VoidChatConnection();
        } else {
            // No matrix connection? Let's fill the gap with a "void" object
            this._chatConnection = new VoidChatConnection();
            isMatrixChatEnabledStore.set(false);
            return this._chatConnection;
        }
    }
    get chatConnection(): ChatConnectionInterface {
        if (!this._chatConnection) {
            throw new Error("_chatConnection not yet initialized");
        }
        return this._chatConnection;
    }

    /**
     * Performs all cleanup actions specific to someone logging out.
     * Currently, this logs out from the Matrix client.
     */
    public async logout(): Promise<void> {
        await forgetRoomPictures();
        if (this._chatConnection) {
            try {
                this._chatConnection.clearListener();
                await this._chatConnection.destroy();
                if (this.chatVisibilitySubscription) {
                    this.chatVisibilitySubscription();
                }
                this.clearChatDataFromLocalStorage();
                this._chatConnection = undefined;
                this.chatConnectionPromise = undefined;
            } catch (e) {
                console.error("Chat connection not closed properly : ", e);
                Sentry.captureException(e);
            }
        }
    }

    private clearChatDataFromLocalStorage(): void {
        localUserStore.setMatrixLoginToken(null);
        localUserStore.setMatrixUserId(null);
        localUserStore.setMatrixAccessToken(null);
        localUserStore.setMatrixRefreshToken(null);
    }
}

export const gameManager = new GameManager();

export class GameSceneNotFoundError extends Error {
    constructor(message: string) {
        super(message);
    }
}
