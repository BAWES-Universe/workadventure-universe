<script lang="ts">
    // Free up space (approved item 28): what looks safe to clear, ticked, and one tap to clear it
    import { onDestroy, onMount } from "svelte";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import { botApiService } from "../../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { fileSize } from "../fileSize";
    import ChatLoader from "../../Components/ChatLoader.svelte";
    import { driveView, parseDriveClearable, type DriveClearable } from "./Drive";
    import { IconCheck, IconCopy, IconPackage, IconTrash } from "@wa-icons";
    import "./Drive.css";

    let found: DriveClearable | undefined;
    let failed = false;
    let ticked = { trash: true, leftovers: true, copies: true };
    let clearing = false;
    let done = false;
    // Clearing the deleted files cannot be undone: that takes a second tap, not the second half of a double tap
    const SECOND_TAP_AFTER_MS = 500;
    let sure = false;
    let sureAt = 0;
    // What the last tap only moved to Deleted files, where it still takes space
    let movedOnly = false;
    let waiting: string[] = [];
    // A computer's saved copy was still not read after the last ask: said, with a way to ask again
    let gaveUp = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    let alive = true;

    function load(times = 1) {
        clearTimeout(again);
        failed = false;
        gaveUp = false;
        botApiService
            .getDriveClearable()
            .then((answer) => {
                if (!alive) return;
                found = parseDriveClearable(answer);
                // A computer's saved copy is still being read
                if (!found.leftovers.looking) return;
                if (times < 20) again = setTimeout(() => load(times + 1), 3000);
                else gaveUp = true;
            })
            .catch((error) => {
                console.warn("Could not read what can be cleared", error);
                if (alive) failed = true;
            });
    }

    onMount(() => load());
    onDestroy(() => {
        alive = false;
        clearTimeout(again);
    });

    $: rows = found
        ? [
              {
                  id: "trash" as const,
                  icon: IconTrash,
                  color: "#ff8a75",
                  title: $LL.chat.drive.deletedFiles(),
                  line: $LL.chat.drive.last30(),
                  bytes: found.trash.bytes,
                  count: found.trash.count,
              },
              {
                  id: "leftovers" as const,
                  icon: IconPackage,
                  color: "#fcd34d",
                  title: $LL.chat.drive.leftovers(),
                  line:
                      found.leftovers.bricks.length === 1
                          ? $LL.chat.drive.leftoversOne({ name: found.leftovers.bricks[0].name })
                          : $LL.chat.drive.leftoversMany(),
                  bytes: found.leftovers.bytes,
                  count: found.leftovers.bricks.length,
              },
              {
                  id: "copies" as const,
                  icon: IconCopy,
                  color: "#7dd3fc",
                  title: $LL.chat.drive.copies(),
                  line: $LL.chat.drive.copiesLine({ count: found.copies.count }),
                  bytes: found.copies.bytes,
                  count: found.copies.count,
              },
          ].filter((row) => row.count > 0)
        : [];
    $: chosen = rows.filter((row) => ticked[row.id]);
    // Extra copies move to Deleted files: they free space only when that is cleared in the same tap
    $: emptying = chosen.some((row) => row.id === "trash");
    $: total = chosen.reduce((sum, row) => sum + (row.id === "copies" && !emptying ? 0 : row.bytes), 0);
    $: onlyMoves = chosen.length === 1 && chosen[0].id === "copies";
    // Copies alone free nothing by themselves, so there is no total to show
    $: nothingToTotal = onlyMoves || rows.every((row) => row.id === "copies");

    function clear() {
        if (clearing || chosen.length === 0) return;
        if (!sure && chosen.some((row) => row.id === "trash")) {
            sure = true;
            sureAt = Date.now();
            return;
        }
        if (sure && Date.now() - sureAt < SECOND_TAP_AFTER_MS) return;
        sure = false;
        const moving = onlyMoves;
        clearing = true;
        const has = (id: "trash" | "leftovers" | "copies") => chosen.some((row) => row.id === id);
        botApiService
            .clearDrive({ trash: has("trash"), leftovers: has("leftovers"), copies: has("copies") })
            .then((answer) => {
                const names = (answer as { waiting?: unknown } | null)?.waiting;
                waiting = Array.isArray(names) ? names.filter((one): one is string => typeof one === "string") : [];
                done = true;
                movedOnly = moving;
                load();
            })
            .catch((error) => {
                console.warn("Could not clear the space", error);
                warningMessageStore.addWarningMessage($LL.chat.drive.clearFailed());
            })
            .finally(() => {
                clearing = false;
            });
    }
</script>

<div class="drv-scroll" data-testid="driveFree">
    {#if failed}
        <p class="drv-note drv-bad">{$LL.chat.drive.loadFailed()}</p>
        <button type="button" class="drv-btn" on:click={() => load()}>{$LL.chat.brick.memory.retry()}</button>
    {:else if found}
        {#if done}
            <p class="drv-note" data-testid="driveCleared">
                {movedOnly ? $LL.chat.drive.moved() : $LL.chat.drive.cleared()}
            </p>
        {/if}
        {#if waiting.length > 0}
            <p class="drv-note" data-testid="driveWaiting">{$LL.chat.drive.waiting({ names: waiting.join(", ") })}</p>
        {/if}
        {#if rows.length > 0}
            {#if !nothingToTotal}
                <p class="drv-big">
                    <b>{fileSize(total, $locale)}</b>
                    <span>{$LL.chat.drive.looksSafe()}</span>
                </p>
            {/if}
            <div>
                {#each rows as row (row.id)}
                    <label class="drv-row" data-testid="driveFreeRow-{row.id}">
                        <span class="drv-disc" style="color:{row.color};background:{row.color}22">
                            <svelte:component this={row.icon} font-size="21" />
                        </span>
                        <span class="drv-row-text">
                            <span class="drv-t">{row.title}</span>
                            <span class="drv-u">{row.line}</span>
                        </span>
                        <b class="drv-size">{fileSize(row.bytes, $locale)}</b>
                        <input
                            type="checkbox"
                            class="drv-check"
                            bind:checked={ticked[row.id]}
                            on:change={() => (sure = false)}
                        />
                        <span class="drv-box" class:on={ticked[row.id]} aria-hidden="true">
                            {#if ticked[row.id]}<IconCheck font-size="15" />{/if}
                        </span>
                    </label>
                {/each}
            </div>
        {:else if !found.leftovers.looking}
            <p class="drv-note" data-testid="driveNothing">{$LL.chat.drive.nothing()}</p>
        {/if}
        {#if gaveUp}
            <p class="drv-note" data-testid="driveGaveUp">{$LL.chat.drive.lookingGaveUp()}</p>
            <button type="button" class="drv-btn" data-testid="driveLookAgain" on:click={() => load()}
                >{$LL.chat.brick.memory.retry()}</button
            >
        {:else if found.leftovers.looking}
            <div data-testid="driveLooking" role="status">
                <ChatLoader label={$LL.chat.drive.looking()} />
            </div>
        {/if}
        <button type="button" class="drv-link drv-see" on:click={() => driveView.set({ screen: "deleted" })}
            >{$LL.chat.drive.seeDeleted()}</button
        >
        <p class="drv-u">{$LL.chat.drive.keepNote()}</p>
        {#if rows.length > 0}
            <button
                type="button"
                class="drv-btn go drv-clear"
                disabled={clearing || chosen.length === 0}
                data-testid="driveClear"
                on:click={clear}
                >{sure
                    ? $LL.chat.drive.clearSure({ size: fileSize(total, $locale) })
                    : onlyMoves
                    ? $LL.chat.drive.moveCopies()
                    : $LL.chat.drive.clear({ size: fileSize(total, $locale) })}</button
            >
        {/if}
    {:else}
        <div role="status"><ChatLoader label={$LL.chat.drive.looking()} /></div>
    {/if}
</div>

<style>
    .drv-big {
        margin: 0;
        color: rgba(244, 242, 250, 0.64);
    }
    .drv-big b {
        font-size: 34px;
        color: #fff;
    }
    .drv-disc {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 40px;
        height: 40px;
        border-radius: 12px;
    }
    .drv-size {
        font-size: 14.5px;
    }
    .drv-check {
        position: absolute;
        opacity: 0;
        width: 1px;
        height: 1px;
    }
    .drv-box {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: none;
        width: 24px;
        height: 24px;
        border: 1px solid rgba(255, 255, 255, 0.3);
        border-radius: 8px;
    }
    .drv-box.on {
        border-color: transparent;
        background: linear-gradient(135deg, #8629fc, #4156f6);
        color: #fff;
    }
    .drv-check:focus-visible + .drv-box {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .drv-see {
        align-self: flex-start;
    }
    .drv-clear {
        min-height: 50px;
        margin-top: auto;
    }
</style>
