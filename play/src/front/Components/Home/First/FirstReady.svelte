<script lang="ts">
    import { onMount } from "svelte";
    import { startDevicesOn } from "../../../Home/DevicePreview";
    import type { Game } from "../../../Phaser/Game/Game";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import type { EnableCameraScene } from "../../../Phaser/Login/EnableCameraScene";
    import { EnableCameraSceneName } from "../../../Phaser/Login/EnableCameraScene";
    import { LoginScene, LoginSceneName } from "../../../Phaser/Login/LoginScene";
    import FirstFrame from "./FirstFrame.svelte";
    import ReadyPage from "./ReadyPage.svelte";

    /** The step before the first room of a visit: how you look and sound there. */
    export let game: Game;

    const scene = game.scene.getScene(EnableCameraSceneName) as EnableCameraScene;

    onMount(startDevicesOn);

    function back() {
        scene.leave();
        gameManager.goToFirstPage(LoginSceneName, new LoginScene());
    }
</script>

<FirstFrame>
    <ReadyPage room={gameManager.currentStartedRoom.roomName?.trim()} onReady={() => scene.login()} onBack={back} />
</FirstFrame>
