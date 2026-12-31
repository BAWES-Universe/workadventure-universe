<script lang="ts">
    // The Drive's first screen (approved items 28 and 36): the storage bar, a folder for each Brick, what is newest, and
    // a search over all of it
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { previewLink } from "../BrickFiles";
    import { fileSize } from "../fileSize";
    import { myBricksStore } from "../MyBricksStore";
    import {
        clearableBytes,
        driveView,
        loadDrive,
        parseDriveClearable,
        searchDrive,
        type DriveItem,
        type DriveOverview,
    } from "./Drive";
    import "./Drive.css";
    import DriveFolder from "./DriveFolder.svelte";
    import { openDriveItem } from "./driveOpen";
    import DriveStorage from "./DriveStorage.svelte";
    import DriveTile from "./DriveTile.svelte";
    import { dayWord } from "./driveWords";
    import { IconSearch } from "@wa-icons";

    let drive: DriveOverview | undefined;
    let failed = false;
    let clearable: number | undefined;
    let asking = false;
    let typed = "";
    let found: DriveItem[] | undefined;
    let searchFailed = false;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    // Counts searches, so a slow answer never replaces a newer one
    let turn = 0;
    let alive = true;

    function load() {
        failed = false;
        loadDrive()
            .then((read) => {
                if (alive) drive = read;
            })
            .catch((error) => {
                console.warn("Could not read the Drive", error);
                if (alive) failed = true;
            });
        // Apart, as looking at the computers' copies can take longer than the rest
        botApiService
            .getDriveClearable()
            .then((answer) => {
                if (alive) clearable = clearableBytes(parseDriveClearable(answer));
            })
            .catch((error) => console.warn("Could not read what can be cleared", error));
    }

    onMount(load);
    onDestroy(() => {
        alive = false;
        clearTimeout(waiting);
    });

    function typing() {
        clearTimeout(waiting);
        const words = typed.trim();
        const mine = ++turn;
        searchFailed = false;
        if (words === "") {
            found = undefined;
            return;
        }
        waiting = setTimeout(() => {
            searchDrive(words)
                .then((items) => {
                    if (mine === turn) found = items;
                })
                .catch((error) => {
                    console.warn("Could not search the Drive", error);
                    if (mine === turn) searchFailed = true;
                });
        }, 300);
    }

    function getMore() {
        if (asking || !drive) return;
        asking = true;
        botApiService
            .askMoreDriveSpace()
            .then(() => {
                if (drive) drive = { ...drive, asked: true };
            })
            .catch((error) => {
                console.warn("Could not ask for more space", error);
                warningMessageStore.addWarningMessage($LL.chat.drive.askFailed());
            })
            .finally(() => {
                asking = false;
            });
    }

    $: names = new Map((drive?.bricks ?? []).map((brick) => [brick.id, brick.name]));
    $: looks = new Map(($myBricksStore ?? []).map((brick) => [brick.id, brick.characterTextureId]));

    // Words and language come in as arguments, so a line is drawn again when the language changes
    function lineOf(item: DriveItem, words: typeof $LL, language: string, who: string): string {
        const t = words.chat.drive;
        const from = item.type === "file" && item.from === "you" ? t.youSent() : who;
        const day = dayWord(item.at, words, language);
        if (item.type === "page") return t.line({ who: from, day, what: t.page() });
        if (item.type === "folder") return t.line({ who: from, day, what: t.filesCount({ count: item.files }) });
        return item.sizeBytes === null
            ? t.lineShort({ who: from, day })
            : t.line({ who: from, day, what: fileSize(item.sizeBytes, language) });
    }

    function open(item: DriveItem) {
        if (!openDriveItem(item, names.get(item.botId) ?? "Brick"))
            warningMessageStore.addWarningMessage($LL.chat.brick.files.downloadFailed());
    }

    const keyOf = (item: DriveItem) => `${item.type}:${item.botId}:${item.type === "folder" ? item.name : item.id}`;
</script>

<div class="drv-scroll" data-testid="driveHome">
    <label class="drv-search">
        <IconSearch font-size="18" />
        <input
            type="search"
            bind:value={typed}
            on:input={typing}
            placeholder={$LL.chat.drive.search()}
            aria-label={$LL.chat.drive.search()}
            data-testid="driveSearch"
        />
    </label>

    {#if typed.trim() !== ""}
        {#if searchFailed}
            <p class="drv-note drv-bad">{$LL.chat.brick.files.searchFailed()}</p>
        {:else if found === undefined}
            <p class="drv-note">{$LL.chat.brick.files.searching({ words: typed.trim() })}</p>
        {:else if found.length === 0}
            <p class="drv-note" data-testid="driveNothingFound">
                {$LL.chat.brick.files.nothingFound({ words: typed.trim() })}
            </p>
        {:else}
            <div class="drv-grid">
                {#each found as item (keyOf(item))}
                    <DriveTile
                        name={item.name}
                        type={item.type}
                        href={item.type === "file" ? previewLink(item.store) : undefined}
                        sizeBytes={item.type === "file" ? item.sizeBytes : null}
                        driveId={item.type === "file" && item.fromEncryptedChat === false ? item.id : undefined}
                        line={lineOf(item, $LL, $locale, names.get(item.botId) ?? "Brick")}
                        testId="driveFound"
                        on:open={() => open(item)}
                    />
                {/each}
            </div>
        {/if}
    {:else if failed}
        <p class="drv-note drv-bad" data-testid="driveFailed">{$LL.chat.drive.loadFailed()}</p>
        <button type="button" class="drv-btn" data-testid="driveTryAgain" on:click={load}
            >{$LL.chat.brick.memory.retry()}</button
        >
    {:else if drive}
        <DriveStorage
            {drive}
            {clearable}
            {asking}
            on:more={getMore}
            on:free={() => driveView.set({ screen: "free" })}
        />
        {#if drive.bricks.length > 0}
            <h3 class="drv-cap">{$LL.chat.drive.yourBricks()}</h3>
            <div class="drv-folders">
                {#each drive.bricks as brick (brick.id)}
                    <DriveFolder
                        name={brick.name}
                        look={looks.get(brick.id)}
                        bytes={brick.bytes}
                        on:open={() => driveView.set({ screen: "brick", botId: brick.id })}
                    />
                {/each}
            </div>
        {/if}
        {#if drive.recent.length > 0}
            <h3 class="drv-cap">{$LL.chat.drive.recent()}</h3>
            <div class="drv-grid">
                {#each drive.recent as item (keyOf(item))}
                    <DriveTile
                        name={item.name}
                        type={item.type}
                        href={item.type === "file" ? previewLink(item.store) : undefined}
                        sizeBytes={item.type === "file" ? item.sizeBytes : null}
                        driveId={item.type === "file" && item.fromEncryptedChat === false ? item.id : undefined}
                        line={lineOf(item, $LL, $locale, names.get(item.botId) ?? "Brick")}
                        testId="driveRecent"
                        on:open={() => open(item)}
                    />
                {/each}
            </div>
        {:else}
            <p class="drv-note" data-testid="driveEmpty">{$LL.chat.drive.empty()}</p>
        {/if}
    {:else}
        <p class="drv-note" data-testid="driveLoading">{$LL.chat.brick.loading()}</p>
    {/if}
</div>

<style>
    .drv-search {
        display: flex;
        align-items: center;
        flex: none;
        gap: 10px;
        height: 46px;
        margin: 0;
        padding: 0 16px;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 23px;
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
    /* The search is the phone's (the picture of the computer's Drive has none) */
    @media (min-width: 768px) {
        .drv-search {
            display: none;
        }
    }
    .drv-search:focus-within {
        border-color: #a78bfa;
    }
    .drv-folders {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
        gap: 10px;
    }
</style>
