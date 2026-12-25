import { gameManager } from "../Game/GameManager";
import { enableCameraSceneVisibilityStore } from "../../Stores/MediaStore";
import { analyticsClient } from "../../Administration/AnalyticsClient";
import { ResizableScene } from "./ResizableScene";

export const EnableCameraSceneName = "EnableCameraScene";

export class EnableCameraScene extends ResizableScene {
    constructor() {
        super({
            key: EnableCameraSceneName,
        });
    }

    preload() {}

    create() {
        // Event listeners are valid for the lifetime of the Phaser scene and will be garbage collected when the object is destroyed
        /* eslint-disable listeners/no-missing-remove-event-listener, listeners/no-inline-function-event-listener */
        this.input.keyboard?.on("keyup-ENTER", () => {
            // Before the first room the page has keys of its own (ReadyPage.svelte).
            if (gameManager.canResumeGame) this.login();
        });

        enableCameraSceneVisibilityStore.showEnableCameraScene();

        if (gameManager.currentStartedRoom.backgroundColor != undefined) {
            this.cameras.main.setBackgroundColor(gameManager.currentStartedRoom.backgroundColor);
        }
    }

    public onResize(): void {}

    update(time: number, delta: number): void {}

    public login(): void {
        analyticsClient.validationVideo();

        this.leave();
        gameManager.goToStartingMap();
    }

    /** Back into the room with the devices as they are now: for this screen opened from the game. */
    public back(): void {
        this.leave();
        gameManager.goToStartingMap();
    }

    /** Closes this screen, for whatever comes in its place. */
    public leave(): void {
        enableCameraSceneVisibilityStore.hideEnableCameraScene();
        this.scene.sleep(EnableCameraSceneName);
    }
}
