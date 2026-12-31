<script lang="ts">
    /**
     * The Drive in the window (approved items 28 and 36): its start, one Brick's folder, a folder of its computer, Free
     * up space and Deleted files, with Upload at the top.
     */
    import LL from "../../../i18n/i18n-svelte";
    import ComputerFilesScreen from "../../Chat/Bricks/Computer/ComputerFilesScreen.svelte";
    import { driveView } from "../../Chat/Bricks/Drive/Drive";
    import DriveBrick from "../../Chat/Bricks/Drive/DriveBrick.svelte";
    import DriveDeleted from "../../Chat/Bricks/Drive/DriveDeleted.svelte";
    import DriveFree from "../../Chat/Bricks/Drive/DriveFree.svelte";
    import DriveHome from "../../Chat/Bricks/Drive/DriveHome.svelte";
    import { createDriveUploader } from "../../Chat/Bricks/Drive/driveUpload";
    import BrickPicture from "../../Chat/Bricks/BrickPicture.svelte";
    import { loadMyBricks, myBricksStore } from "../../Chat/Bricks/MyBricksStore";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import OpenHereRow from "../EmbedScreens/OpenHereRow.svelte";
    import { IconArrowLeft, IconCloud, IconUpload } from "@wa-icons";
    import "../../Chat/Bricks/Drive/Drive.css";

    export let visible: boolean;

    // The Bricks' names and looks, when the chat has not read them yet
    if ($myBricksStore === undefined) loadMyBricks().catch((error) => console.error(error));

    $: view = $driveView;
    const nameIn = (bricks: typeof $myBricksStore, id: string) =>
        (bricks ?? []).find((brick) => brick.id === id)?.name ?? "Brick";
    $: title =
        view.screen === "brick"
            ? $LL.chat.drive.brickFiles({ name: nameIn($myBricksStore, view.botId) })
            : view.screen === "computer"
            ? view.path.split("/").pop() || $LL.chat.brick.files.onItsComputer()
            : view.screen === "free"
            ? $LL.chat.drive.freeUp()
            : view.screen === "deleted"
            ? $LL.chat.drive.deletedFiles()
            : $LL.chat.drive.title();
    // A screen left and come back to reads again, and so does this window when it comes back to the front
    let shown = 0;
    let wasVisible = visible;
    $: if (visible !== wasVisible) {
        wasVisible = visible;
        if (visible) shown++;
    }

    function back() {
        if (view.screen === "computer") {
            const cut = view.path.lastIndexOf("/");
            driveView.set(
                view.path === ""
                    ? { screen: "brick", botId: view.botId }
                    : cut < 0
                    ? { screen: "brick", botId: view.botId }
                    : { screen: "computer", botId: view.botId, path: view.path.slice(0, cut) }
            );
            return;
        }
        driveView.set(view.screen === "deleted" ? { screen: "free" } : { screen: "home" });
    }

    function refresh() {
        if (visible && !document.hidden && !choosing && !uploading) shown++;
    }

    const uploadToBrick = createDriveUploader();
    let input: HTMLInputElement;
    let chosen: File[] = [];
    let choosing = false;
    let uploading = false;

    // A different Brick can be opened from chat while this window is choosing a destination.
    $: if (choosing && view.screen !== "home") {
        choosing = false;
        chosen = [];
    }

    function picked() {
        chosen = Array.from(input.files ?? []);
        input.value = "";
        if (chosen.length === 0) return;
        const mine = $myBricksStore ?? [];
        if (view.screen === "brick") upload(view.botId);
        else if (mine.length === 1) upload(mine[0].id);
        else if (mine.length > 1) choosing = true;
        else warningMessageStore.addWarningMessage($LL.chat.drive.uploadFailed());
    }

    function upload(botId: string) {
        choosing = false;
        if (uploading) return;
        uploading = true;
        uploadToBrick(botId, chosen)
            .then((outcome) => {
                if (outcome === "full") warningMessageStore.addWarningMessage($LL.chat.drive.full());
                else if (outcome === "failed") warningMessageStore.addWarningMessage($LL.chat.drive.uploadFailed());
                else shown++;
            })
            .catch((error) => console.error(error))
            .finally(() => {
                uploading = false;
                chosen = [];
            });
    }
</script>

<svelte:window on:focus={refresh} />
<svelte:document on:visibilitychange={refresh} />

<div class="drive" class:hidden={!visible} data-testid="drive">
    <OpenHereRow name={title}>
        <span slot="icon">
            {#if view.screen === "home"}
                <span class="drive-mark"><IconCloud font-size="26" /></span>
            {:else}
                <button
                    type="button"
                    class="open-here-action drive-back"
                    aria-label={$LL.chat.drive.back()}
                    data-testid="driveBack"
                    on:click={back}
                >
                    <IconArrowLeft font-size="20" />
                </button>
            {/if}
        </span>
        {#if view.screen === "home" || view.screen === "brick"}
            <button
                type="button"
                class="drv-btn"
                disabled={uploading}
                data-testid="driveUpload"
                on:click={() => input.click()}
            >
                <IconUpload font-size="17" />
                {uploading ? $LL.chat.drive.uploading() : $LL.chat.drive.upload()}
            </button>
        {/if}
    </OpenHereRow>
    {#key view.screen === "brick" ? view.botId : view.screen}
        <input bind:this={input} type="file" multiple hidden data-testid="driveUploadInput" on:change={picked} />
    {/key}

    {#if choosing}
        <div class="drv-scroll" data-testid="driveWhich">
            <p class="drv-note">{$LL.chat.drive.uploadWhich()}</p>
            <div>
                {#each $myBricksStore ?? [] as brick (brick.id)}
                    <button type="button" class="drv-tap drv-row" on:click={() => upload(brick.id)}>
                        <BrickPicture look={brick.characterTextureId} />
                        <span class="drv-row-text"><span class="drv-t" dir="auto">{brick.name}</span></span>
                    </button>
                {/each}
            </div>
            <button
                type="button"
                class="drv-link drive-cancel"
                on:click={() => {
                    choosing = false;
                    chosen = [];
                }}>{$LL.chat.drive.cancel()}</button
            >
        </div>
    {:else}
        {#key `${shown}:${view.screen}:${"botId" in view ? view.botId : ""}:${"path" in view ? view.path : ""}`}
            {#if view.screen === "brick"}
                <DriveBrick botId={view.botId} name={nameIn($myBricksStore, view.botId)} />
            {:else if view.screen === "computer"}
                <div class="drv-scroll">
                    <ComputerFilesScreen
                        brickId={view.botId}
                        name={nameIn($myBricksStore, view.botId)}
                        folder={view.path}
                        onOpen={(path) => driveView.set({ screen: "computer", botId: view.botId, path })}
                    />
                </div>
            {:else if view.screen === "free"}
                <DriveFree />
            {:else if view.screen === "deleted"}
                <DriveDeleted />
            {:else}
                <DriveHome />
            {/if}
        {/key}
    {/if}
</div>

<style>
    .drive {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        color: #fff;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .hidden {
        display: none;
    }
    .drive-mark {
        display: inline-flex;
        color: #b9a6ff;
    }
    .drive-back {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 36px;
        height: 36px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        cursor: pointer;
    }
    .drive-cancel {
        align-self: flex-start;
    }
</style>
