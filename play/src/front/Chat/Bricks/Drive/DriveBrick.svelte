<script lang="ts">
    /**
     * One Brick's folder in the Drive (approved items 28 and 36, and the files of game #2003): what is on its computer,
     * with its folders, then its files as tiles: what it made and what the person sent it. Looking never starts a
     * computer: what is on one comes from Orbit's last saved copy of it, with its date.
     *
     * The tiles show the newest files and go on, page by page, to the oldest. Search looks at the name of every file, and
     * "Download all files from chats" reads every page, so the zip is the whole of what its button says.
     */
    import { onDestroy, onMount } from "svelte";
    import { get } from "svelte/store";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import type { TranslationFunctions } from "../../../../i18n/i18n-types";
    import { openYourArtifacts } from "../../../Artifacts/openYourArtifacts";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { shortDay } from "../Brick";
    import {
        brickFilesList,
        downloadEverything,
        downloadFile,
        fileLink,
        previewLink,
        type BrickFile,
        type BrickResult,
    } from "../BrickFiles";
    import { ASK_AGAIN_MS, loadComputerFolder, type ComputerFolder } from "../Computer/BrickComputerFiles";
    import ComputerDownloadButton from "../Computer/ComputerDownloadButton.svelte";
    import { fileSize } from "../fileSize";
    import { driveView } from "./Drive";
    import "./Drive.css";
    import { openFile } from "./driveOpen";
    import DriveTile from "./DriveTile.svelte";
    import { dayWord } from "./driveWords";
    import { IconChevronRight, IconDownload, IconFolderFilled, IconSearch } from "@wa-icons";

    export let botId: string;
    export let name: string;

    const list = brickFilesList(botId);
    const { files, state, query, search, loadingMore } = list;
    let zipping = false;
    let typed = "";
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let asking: ReturnType<typeof setTimeout> | undefined;
    // Set once a list has been longer than what it showed, and kept: the search must not vanish while it is being used
    let long = false;
    let computerHome: ComputerFolder | undefined;
    let reading = false;
    let readFailed = false;
    let deleted = false;
    let alive = true;

    $: computer = $files.computer;
    $: searching = $query !== "" || $search !== "idle";
    $: foundCount = $files.made.fileTotal + $files.sent.total;
    $: exportCount = searching ? foundCount : $files.count;
    // Include the pause before the search starts. The previous list still has a count during that pause.
    $: canDownload = $search === "idle" && typed.trim() === $query && exportCount > 0;
    $: if ($files.made.nextCursor !== null || $files.sent.nextCursor !== null) long = true;
    // What is left is whatever Orbit has a next page for
    $: madeLeft = $files.made.nextCursor === null ? 0 : Math.max(1, $files.made.fileTotal - $files.made.files.length);
    $: sentLeft = $files.sent.nextCursor === null ? 0 : Math.max(1, $files.sent.total - $files.sent.files.length);

    type Tile =
        | { kind: "made" | "sent"; id: string; at: number; file: BrickFile }
        | { kind: "result"; id: string; at: number; result: BrickResult };
    $: tiles = [
        ...$files.made.files.map((file): Tile => ({ kind: "made", id: `made:${file.id}`, at: file.at, file })),
        ...(searching
            ? []
            : $files.results.map(
                  (result): Tile => ({ kind: "result", id: `result:${result.id}`, at: result.at, result })
              )),
        ...$files.sent.files.map((file): Tile => ({ kind: "sent", id: `sent:${file.id}`, at: file.at, file })),
    ].sort((a, b) => b.at - a.at);

    // Its computer's folders, once it is known to have one that is not off
    let looked = false;
    $: if (!looked && computer && computer.state !== "off") {
        looked = true;
        look(1);
    }

    function look(times: number) {
        reading = true;
        readFailed = false;
        loadComputerFolder(botId, "")
            .then((answer) => {
                if (!alive) return;
                if (answer.state === "preparing" && times < 100) {
                    asking = setTimeout(() => look(times + 1), ASK_AGAIN_MS);
                    return;
                }
                reading = false;
                if (answer.state === "ready") computerHome = answer.folder;
                else if (answer.state === "preparing") readFailed = true;
            })
            .catch((error) => {
                if (!alive) return;
                console.warn("Could not read the computer's folders", error);
                readFailed = true;
                reading = false;
            });
    }

    onMount(() => {
        list.load().catch((error) => console.error(error));
    });
    onDestroy(() => {
        alive = false;
        clearTimeout(waiting);
        clearTimeout(asking);
    });

    function typing() {
        clearTimeout(waiting);
        waiting = setTimeout(() => {
            list.find(typed).catch((error) => console.error(error));
        }, 300);
    }

    function older() {
        const sections = [...(madeLeft > 0 ? ["made" as const] : []), ...(sentLeft > 0 ? ["sent" as const] : [])];
        for (const section of sections) {
            list.more(section)
                .then((done) => {
                    if (!done) warningMessageStore.addWarningMessage($LL.chat.brick.files.moreFailed());
                })
                .catch((error) => console.error(error));
        }
    }

    const day = (at: number, words: TranslationFunctions, language: string) => dayWord(at, words, language);

    // Words, language and name come in as arguments, so a line is drawn again when they change
    function lineOf(tile: Tile, words: TranslationFunctions, language: string, brickName: string): string {
        const t = words.chat.drive;
        const item = tile.kind === "result" ? tile.result : tile.file;
        const who = tile.kind === "sent" ? t.youSent() : brickName;
        const line =
            item.sizeBytes === null
                ? t.lineShort({ who, day: day(item.at, words, language) })
                : t.line({ who, day: day(item.at, words, language), what: fileSize(item.sizeBytes, language) });
        if (tile.kind === "sent" && tile.file.audience === "chat")
            return `${line} · ${words.chat.brick.files.inNearbyChat()}`;
        if (tile.kind === "result" && tile.result.delivery !== "delivered")
            return `${line} · ${
                tile.result.delivery === "waiting"
                    ? words.chat.brick.files.resultWaiting()
                    : words.chat.brick.files.resultNotDelivered()
            }`;
        return line;
    }

    function open(tile: Tile) {
        if (tile.kind === "result") {
            downloadResult(tile.result);
            return;
        }
        const href = fileLink(tile.file.store);
        if (!href) warningMessageStore.addWarningMessage($LL.chat.brick.files.downloadFailed());
        else openFile(tile.file.name, href, tile.kind === "sent", name);
    }

    function downloadResult(result: BrickResult) {
        list.downloadResult(result)
            .then((done) => {
                if (!done) warningMessageStore.addWarningMessage($LL.chat.brick.files.resultFailed());
            })
            .catch((error) => console.error(error));
    }

    function remove(tile: Tile) {
        const gone =
            tile.kind === "result"
                ? list.deleteResult(tile.result.id)
                : list.deleteSent(tile.file.id, () => (deleted = true));
        gone.then((done) => {
            if (!done) warningMessageStore.addWarningMessage($LL.chat.brick.files.deleteFailed());
        }).catch((error) => console.error(error));
    }

    function actionsOf(tile: Tile, words: TranslationFunctions) {
        const download = {
            id: "download",
            label: words.chat.brick.files.download(),
            testId: tile.kind === "result" ? "filesResultDownload" : "filesDownload",
            run: () => {
                if (tile.kind === "result") downloadResult(tile.result);
                else if (!downloadFile(tile.file))
                    warningMessageStore.addWarningMessage(words.chat.brick.files.downloadFailed());
            },
        };
        if (tile.kind === "made") return [download];
        return [
            download,
            {
                id: "delete",
                label: words.chat.brick.files.delete(),
                testId: tile.kind === "result" ? "filesResultDelete" : "filesDelete",
                run: () => remove(tile),
                danger: true,
            },
        ];
    }

    const testIdOf = { made: "filesMadeRow", sent: "filesSentRow", result: "filesResultRow" };

    // What goes in the zip: what its computer made first, then every page of both lists
    async function* everything() {
        const results = searching ? [] : get(files).results;
        if (results.length > 0)
            yield results.map((result) => ({ name: result.name, load: () => list.openResult(result.id) }));
        yield* list.everyFile();
    }

    function downloadAll() {
        if (zipping || !canDownload) return;
        zipping = true;
        downloadEverything(everything(), `${name}-files.zip`)
            .then((done) => {
                if (!done) warningMessageStore.addWarningMessage($LL.chat.brick.files.everythingFailed());
                // The person must not take a zip with files missing for all of it
                else if (!done.complete)
                    warningMessageStore.addWarningMessage($LL.chat.brick.files.everythingListCut(), {
                        title: $LL.warning.card.filesMissing(),
                        icon: "files",
                        stays: true,
                    });
                else if (done.missed > 0)
                    warningMessageStore.addWarningMessage($LL.chat.brick.files.everythingPartial(), {
                        title: $LL.warning.card.filesMissing(),
                        icon: "files",
                        stays: true,
                    });
            })
            .catch((error) => {
                console.error(error);
                warningMessageStore.addWarningMessage($LL.chat.brick.files.everythingFailed());
            })
            .finally(() => {
                zipping = false;
            });
    }
</script>

<div class="drv-scroll" data-testid="brickFiles">
    {#if $state === "failed"}
        <p class="drv-note drv-bad">{$LL.chat.brick.files.loadFailed()}</p>
        <button type="button" class="drv-btn" data-testid="filesRetry" on:click={() => list.load()}
            >{$LL.chat.brick.memory.retry()}</button
        >
    {:else if $state === "ready"}
        {#if computer && !searching}
            <div class="drv-computer" data-testid="driveComputer">
                <div class="drv-computer-line">
                    <span class="drv-note"
                        >{computer.state === "off"
                            ? `${$LL.chat.brick.files.lastCopy()} · ${$LL.chat.brick.files.lastCopyLine({
                                  date: computer.savedAt !== null ? shortDay(computer.savedAt, $locale) : "",
                                  size: fileSize(computer.bytes, $locale),
                              })}`
                            : $LL.chat.drive.onComputer({ size: fileSize(computer.bytes, $locale) })}</span
                    >
                    <ComputerDownloadButton
                        brickId={botId}
                        kind="folder"
                        label={$LL.chat.drive.downloadAll()}
                        ariaLabel={$LL.chat.drive.downloadComputer({ name })}
                        testId="filesLastCopyDownload"
                    />
                </div>
                {#if computer.state === "off"}
                    <p class="drv-note">{$LL.chat.brick.files.looking()}</p>
                {/if}
            </div>
        {/if}
        {#if canDownload}
            <button
                type="button"
                class="drv-btn drv-chats"
                disabled={zipping}
                data-testid="filesDownloadAll"
                on:click={downloadAll}
            >
                <IconDownload font-size="17" />
                {searching
                    ? $LL.chat.brick.files.everythingFound({ count: exportCount })
                    : $LL.chat.drive.downloadChats()}
            </button>
        {/if}

        {#if computer && computer.state !== "off" && !searching}
            {#if reading}
                <p class="drv-note" data-testid="driveComputerReading">{$LL.chat.brick.computerFiles.gettingReady()}</p>
            {:else if readFailed}
                <p class="drv-note drv-bad">{$LL.chat.brick.computerFiles.failed()}</p>
                <button type="button" class="drv-btn" data-testid="driveComputerRetry" on:click={() => look(1)}
                    >{$LL.chat.brick.computerFiles.retry()}</button
                >
            {:else if computerHome && (computerHome.folders.length > 0 || computerHome.files.length > 0)}
                <div>
                    {#each computerHome.folders as folder (folder.path)}
                        <button
                            type="button"
                            class="drv-tap drv-row"
                            data-testid="driveComputerFolder"
                            on:click={() => driveView.set({ screen: "computer", botId, path: folder.path })}
                        >
                            <span class="drv-fold"><IconFolderFilled font-size="34" /></span>
                            <span class="drv-row-text">
                                <span class="drv-t" dir="auto">{folder.name}</span>
                                <span class="drv-u"
                                    >{$LL.chat.drive.folderLine({
                                        count: folder.files,
                                        day: folder.changedAt ? day(folder.changedAt, $LL, $locale) : "",
                                    })}</span
                                >
                            </span>
                            <IconChevronRight font-size="18" />
                        </button>
                    {/each}
                    <!-- Folders come first, a page at a time: with more to come, the files may all be on a later page -->
                    {#if computerHome.files.length > 0 || computerHome.nextCursor}
                        <button
                            type="button"
                            class="drv-tap drv-row"
                            data-testid="filesBrowse"
                            on:click={() => driveView.set({ screen: "computer", botId, path: "" })}
                        >
                            <span class="drv-fold"><IconFolderFilled font-size="34" /></span>
                            <span class="drv-row-text">
                                <span class="drv-t">{$LL.chat.brick.files.browse()}</span>
                            </span>
                            <IconChevronRight font-size="18" />
                        </button>
                    {/if}
                </div>
            {/if}
        {/if}

        <h3 class="drv-cap">{$LL.chat.brick.files.title()}</h3>
        {#if long || searching}
            <label class="drv-search" data-testid="filesSearch">
                <IconSearch font-size="18" />
                <input
                    type="search"
                    bind:value={typed}
                    on:input={typing}
                    placeholder={$LL.chat.brick.files.search()}
                    aria-label={$LL.chat.brick.files.search()}
                    data-testid="filesSearchInput"
                />
            </label>
        {/if}
        {#if $search === "searching"}
            <p class="drv-note" data-testid="filesSearching">
                {$LL.chat.brick.files.searching({ words: typed.trim() })}
            </p>
        {:else if $search === "failed"}
            <p class="drv-note drv-bad">{$LL.chat.brick.files.searchFailed()}</p>
            <button type="button" class="drv-btn" data-testid="filesSearchRetry" on:click={() => list.find(typed)}
                >{$LL.chat.brick.memory.retry()}</button
            >
        {:else}
            {#if $query !== ""}
                <p class="drv-note" data-testid="filesFound">
                    {foundCount === 0
                        ? $LL.chat.brick.files.nothingFound({ words: $query })
                        : $LL.chat.brick.files.found({ count: foundCount, words: $query })}
                </p>
            {/if}
            {#if deleted}
                <p class="drv-note" data-testid="driveDeletedNote">
                    {$LL.chat.drive.movedToDeleted()}
                    <button type="button" class="drv-link" on:click={() => driveView.set({ screen: "deleted" })}
                        >{$LL.chat.drive.deletedFiles()}</button
                    >
                </p>
            {/if}
            {#if tiles.length > 0}
                <div class="drv-grid">
                    {#each tiles as tile (tile.id)}
                        <DriveTile
                            name={tile.kind === "result" ? tile.result.name : tile.file.name}
                            href={tile.kind === "result" ? undefined : previewLink(tile.file.store)}
                            sizeBytes={tile.kind === "result" ? tile.result.sizeBytes : tile.file.sizeBytes}
                            result={tile.kind === "result" ? { botId, id: tile.result.id } : undefined}
                            driveId={tile.kind !== "result" && tile.file.fromEncryptedChat === false
                                ? tile.file.id
                                : undefined}
                            line={lineOf(tile, $LL, $locale, name)}
                            testId={testIdOf[tile.kind]}
                            actions={actionsOf(tile, $LL)}
                            on:open={() => open(tile)}
                        />
                    {/each}
                </div>
            {:else if !searching}
                <p class="drv-note" data-testid="filesNone">
                    {$LL.chat.brick.files.noneMade({ name })}
                </p>
            {/if}
            {#if madeLeft + sentLeft > 0}
                <div class="drv-older" data-testid="filesMoreMade">
                    <button
                        type="button"
                        class="drv-btn"
                        disabled={$loadingMore.size > 0}
                        data-testid="filesMoreMadeButton"
                        on:click={older}>{$LL.chat.brick.files.showMore()}</button
                    >
                    <span class="drv-u">{$LL.chat.brick.files.showMoreLine({ count: madeLeft + sentLeft })}</span>
                </div>
            {/if}
            {#if $files.made.artifacts > 0 && !searching}
                <button type="button" class="drv-tap drv-row" data-testid="filesAllMade" on:click={openYourArtifacts}>
                    <span class="drv-row-text">
                        <span class="drv-t">{$LL.chat.brick.files.artifactsMade({ count: $files.made.artifacts })}</span
                        >
                        <span class="drv-u">{$LL.chat.brick.files.opensArtifacts()}</span>
                    </span>
                    <IconChevronRight font-size="18" />
                </button>
            {/if}
        {/if}
    {:else}
        <p class="drv-note">{$LL.chat.brick.loading()}</p>
    {/if}
</div>

<style>
    .drv-computer {
        display: flex;
        flex-direction: column;
        gap: 4px;
    }
    .drv-computer-line {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px;
    }
    .drv-chats {
        align-self: flex-start;
    }
    .drv-fold {
        display: inline-flex;
        color: #8f73f5;
    }
    .drv-search {
        display: flex;
        align-items: center;
        flex: none;
        gap: 10px;
        height: 44px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 22px;
        background: rgba(0, 0, 0, 0.32);
        color: rgba(255, 255, 255, 0.5);
    }
    .drv-search input {
        flex: 1;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
        outline: 0;
        background: transparent;
        font: inherit;
        font-size: 15px;
        color: #fff;
        box-shadow: none;
    }
    .drv-search:focus-within {
        border-color: #a78bfa;
    }
    .drv-older {
        display: flex;
        align-items: center;
        gap: 10px;
    }
</style>
