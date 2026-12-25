<script lang="ts">
    // Deleted files: what was deleted in the last 30 days, to put back or remove for good
    import { onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { fileSize } from "../fileSize";
    import { myBricksStore } from "../MyBricksStore";
    import { parseDeletedFiles, type DeletedFile } from "./Drive";
    import "./Drive.css";
    import { dayWord } from "./driveWords";

    let files: DeletedFile[] | undefined;
    let failed = false;
    let busy: string | undefined;

    function load() {
        failed = false;
        botApiService
            .getDeletedFiles()
            .then((answer) => (files = parseDeletedFiles(answer)))
            .catch((error) => {
                console.warn("Could not read the deleted files", error);
                failed = true;
            });
    }

    onMount(load);

    $: names = new Map(($myBricksStore ?? []).map((brick) => [brick.id, brick.name]));

    function change(action: "restore" | "remove", file: DeletedFile) {
        if (busy) return;
        busy = file.id;
        botApiService
            .changeDeletedFile(action, file.id)
            .then((answer) => (files = parseDeletedFiles(answer)))
            .catch((error) => {
                console.warn("Could not change a deleted file", error);
                warningMessageStore.addWarningMessage(
                    action === "restore" ? $LL.chat.drive.restoreFailed() : $LL.chat.brick.files.deleteFailed()
                );
                load();
            })
            .finally(() => (busy = undefined));
    }
</script>

<div class="drv-scroll" data-testid="driveDeleted">
    <p class="drv-note">{$LL.chat.drive.deletedNote()}</p>
    {#if failed}
        <p class="drv-note drv-bad">{$LL.chat.drive.loadFailed()}</p>
        <button type="button" class="drv-btn" on:click={load}>{$LL.chat.brick.memory.retry()}</button>
    {:else if files === undefined}
        <p class="drv-note">{$LL.chat.brick.loading()}</p>
    {:else if files.length === 0}
        <p class="drv-note" data-testid="driveNoneDeleted">{$LL.chat.drive.noneDeleted()}</p>
    {:else}
        <div>
            {#each files as file (file.id)}
                <div class="drv-row drv-gone" data-testid="driveDeletedRow">
                    <span class="drv-row-text">
                        <span class="drv-t" dir="auto">{file.name}</span>
                        <span class="drv-u"
                            >{$LL.chat.drive.line({
                                who: names.get(file.botId) ?? "Brick",
                                day: dayWord(file.deletedAt, $LL, $locale),
                                what: fileSize(file.sizeBytes, $locale),
                            })}</span
                        >
                    </span>
                    <button
                        type="button"
                        class="drv-btn"
                        disabled={busy !== undefined}
                        data-testid="driveRestore"
                        on:click={() => change("restore", file)}>{$LL.chat.drive.restore()}</button
                    >
                    <button
                        type="button"
                        class="drv-btn drv-bad"
                        disabled={busy !== undefined}
                        data-testid="driveRemove"
                        on:click={() => change("remove", file)}>{$LL.chat.drive.removeNow()}</button
                    >
                </div>
            {/each}
        </div>
    {/if}
</div>

<style>
    .drv-gone {
        flex-wrap: wrap;
        gap: 8px;
    }
</style>
