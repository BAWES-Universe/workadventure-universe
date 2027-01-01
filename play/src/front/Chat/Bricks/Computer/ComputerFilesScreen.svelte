<script lang="ts">
    // The files on a Brick's computer, one folder at a time (item 55, the mock of 11 Nov): folders with how much is in them, files with Download, and
    // Download this folder. To look and download, nothing else: changing is asked of the Brick in its chat. It reads the computer's last saved copy,
    // so opening it never turns the computer on. The panel's own header carries "{name}'s computer", the folder and the back circle.
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import type { TranslationFunctions } from "../../../../i18n/i18n-types";
    import PageButton from "../../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { shortDay } from "../Brick";
    import { fileSize } from "../fileSize";
    import ComputerDownloadButton from "./ComputerDownloadButton.svelte";
    import {
        ASK_AGAIN_MS,
        loadComputerFolder,
        type ComputerFileRow,
        type ComputerFolder,
        type ComputerFolderRow,
    } from "./BrickComputerFiles";
    import {
        IconChevronRight,
        IconCode,
        IconFile,
        IconFileSpreadsheet,
        IconFileText,
        IconFolder,
        IconPhoto,
        IconSparkles,
    } from "@wa-icons";
    import "../BrickGroups.css";

    export let brickId: string;
    export let name: string;
    /** The folder shown, from the computer's home folder ("" is home). The page is keyed by it: another folder starts over. */
    export let folder = "";
    export let onOpen: (path: string) => void;

    let state: "loading" | "preparing" | "none" | "gone" | "failed" | "ready" = "loading";
    let shown: ComputerFolder | undefined;
    let loadingMore = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let left = false;

    function load() {
        clearTimeout(timer);
        loadComputerFolder(brickId, folder)
            .then((answer) => {
                if (left) return;
                if (answer.state === "ready") shown = answer.folder;
                state = answer.state;
                if (answer.state === "preparing") timer = setTimeout(load, ASK_AGAIN_MS);
            })
            .catch((error) => {
                console.error(error);
                if (!left) state = "failed";
            });
    }
    function again() {
        state = "loading";
        load();
    }

    function more() {
        const held = shown;
        if (!held?.nextCursor || loadingMore) return;
        loadingMore = true;
        loadComputerFolder(brickId, folder, held.nextCursor)
            .then((answer) => {
                if (left) return;
                // A newer copy was saved between the pages: the folder is read from its top again, not stitched from two
                if (answer.state !== "ready" || answer.folder.savedAt !== held.savedAt) return again();
                shown = {
                    ...held,
                    folders: [...held.folders, ...answer.folder.folders],
                    files: [...held.files, ...answer.folder.files],
                    nextCursor: answer.folder.nextCursor,
                };
            })
            .catch((error) => {
                console.error(error);
                warningMessageStore.addWarningMessage($LL.chat.brick.computerFiles.failed());
            })
            .finally(() => {
                loadingMore = false;
            });
    }

    onMount(load);
    onDestroy(() => {
        left = true;
        clearTimeout(timer);
    });

    const isToday = (at: number) => new Date(at).toDateString() === new Date().toDateString();

    // The words and the language come in as arguments, so the rows are drawn again when the language changes
    function folderLine(row: ComputerFolderRow, words: TranslationFunctions): string {
        const t = words.chat.brick.computerFiles;
        if (isToday(row.changedAt)) return t.folderToday({ count: row.files });
        // A few files are named by the newest of them
        if (row.files === 1) return t.folderSingle({ newest: row.newest });
        if (row.files <= 3) return t.folderNamed({ count: row.files, newest: row.newest, more: row.files - 1 });
        return t.folderCount({ count: row.files });
    }
    function fileLine(row: ComputerFileRow, words: TranslationFunctions, language: string): string {
        const when = isToday(row.modifiedAt)
            ? words.chat.brick.computerFiles.todayAt({
                  time: new Date(row.modifiedAt).toLocaleTimeString(language, { hour: "numeric", minute: "2-digit" }),
              })
            : shortDay(row.modifiedAt, language);
        return `${when} · ${fileSize(row.bytes, language)}`;
    }
    function icon(file: string) {
        const end = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
        if (["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "bmp"].includes(end)) return IconPhoto;
        if (["xlsx", "xls", "csv", "tsv", "ods"].includes(end)) return IconFileSpreadsheet;
        if (["md", "html", "css", "js", "ts", "tsx", "jsx", "py", "json", "sh", "yml", "yaml", "xml"].includes(end))
            return IconCode;
        if (["txt", "doc", "docx", "odt", "rtf"].includes(end)) return IconFileText;
        return IconFile;
    }
</script>

<div class="bkg cf" data-testid="computerFiles">
    {#if state === "loading" || state === "preparing"}
        <p class="bkg-lead" role="status" data-testid="computerFilesWait">
            {state === "preparing" ? $LL.chat.brick.computerFiles.preparing() : $LL.chat.brick.computerFiles.loading()}
        </p>
    {:else if state === "none"}
        <p class="bkg-lead" data-testid="computerFilesNone">{$LL.chat.brick.computerFiles.none()}</p>
    {:else if state === "failed"}
        <div class="bkg-retry">
            <p class="bkg-lead">{$LL.chat.brick.computerFiles.failed()}</p>
            <PageButton tall testId="computerFilesRetry" on:click={again}
                >{$LL.chat.brick.computerFiles.retry()}</PageButton
            >
        </div>
    {:else if state === "gone"}
        <div class="bkg-retry">
            <p class="bkg-lead">{$LL.chat.brick.computerFiles.gone()}</p>
            <PageButton tall testId="computerFilesHome" on:click={() => onOpen("")}
                >{$LL.chat.brick.computerFiles.goHome()}</PageButton
            >
        </div>
    {:else if shown}
        {#if shown.working}
            <p class="bkg-note" data-testid="computerFilesWorking">
                <span
                    >{$LL.chat.brick.computerFiles.working({
                        name,
                        date: `${shortDay(shown.savedAt, $locale)}, ${new Date(shown.savedAt).toLocaleTimeString(
                            $locale,
                            { hour: "numeric", minute: "2-digit" }
                        )}`,
                    })}</span
                >
            </p>
        {/if}
        {#each shown.folders as row (row.path)}
            <button type="button" class="bkg-tap" data-testid="computerFolderRow" on:click={() => onOpen(row.path)}>
                <span class="bkg-ico"><IconFolder font-size="20" /></span>
                <span class="bkg-mtx">
                    <span class="bkg-t"><bdi>{row.name}</bdi></span>
                    <span class="bkg-cn">{folderLine(row, $LL)}</span>
                </span>
                <IconChevronRight class="bkg-go" font-size="18" />
            </button>
        {/each}
        {#each shown.files as row (row.path)}
            <div class="bkg-tap" data-testid="computerFileRow">
                <span class="bkg-ico"><svelte:component this={icon(row.name)} font-size="20" /></span>
                <span class="bkg-mtx">
                    <span class="bkg-t"><bdi>{row.name}</bdi></span>
                    <span class="bkg-cn">{fileLine(row, $LL, $locale)}</span>
                </span>
                <ComputerDownloadButton
                    {brickId}
                    kind="file"
                    path={row.path}
                    label={$LL.chat.brick.computerFiles.download()}
                    ariaLabel={$LL.chat.brick.computerFiles.downloadName({ name: row.name })}
                    testId="computerFileDownload"
                />
            </div>
        {/each}
        {#if shown.folders.length === 0 && shown.files.length === 0}
            <p class="bkg-lead" data-testid="computerFilesEmpty">{$LL.chat.brick.computerFiles.empty()}</p>
        {/if}
        {#if shown.nextCursor}
            <div class="bkg-more">
                <PageButton tall testId="computerFilesMore" disabled={loadingMore} on:click={more}
                    >{$LL.chat.brick.computerFiles.showMore()}</PageButton
                >
            </div>
        {/if}
        {#if shown.cut}
            <p class="bkg-note" data-testid="computerFilesCut">
                <span>{$LL.chat.brick.computerFiles.cut()}</span>
            </p>
        {/if}
        <p class="bkg-note">
            <IconSparkles font-size="14" /><span>{$LL.chat.brick.computerFiles.note({ name })}</span>
        </p>
        <div class="bkg-off">
            {#if shown.folders.length > 0 || shown.files.length > 0}
                <ComputerDownloadButton
                    {brickId}
                    kind="folder"
                    path={folder}
                    tall
                    label={$LL.chat.brick.computerFiles.downloadFolder()}
                    testId="computerFolderDownload"
                />
            {/if}
            <span class="bkg-cn">{$LL.chat.brick.computerFiles.kept()}</span>
            <span class="bkg-cn">{$LL.chat.brick.computerFiles.leftOut()}</span>
        </div>
    {/if}
</div>

<style>
    .cf {
        padding-block-start: 8px;
    }
</style>
