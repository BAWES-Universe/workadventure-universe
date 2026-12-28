<script lang="ts">
    import { parseWakePick, type WakePace, type WakePick } from "@workadventure/shared-utils/src/WakeOffer";
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import type { GoalItem } from "./BrickGoals";
    import { takeWakeMaxRequest, wakeMaxRequest } from "./WakeMaxRequest";
    import { wholeNumber } from "./BrickWake";
    import { paceWords, useShort } from "./WakePace";

    /**
     * A watch on an App, in its row (approved item 44): Disconnect in one tap, and the most times a day, changed in place.
     * A watch with a pace (approved 26 Dec 2026) changes how often it looks in place of that.
     */
    export let item: GoalItem;
    export let busy = false;
    export let onDisconnect: () => void;
    /** Called once a new most a day is kept, so the list reads again. */
    export let onChanged: () => void;

    let editing = false;
    let typed = "";
    let saving = false;
    /** Opened by a link in the chat: the number is brought into view, ready to type. */
    let linked = false;

    /** The paces to pick from, while they are open. */
    let paces: WakePick["paces"] | undefined;
    let loading = false;
    $: paced = item.wake?.pace !== undefined;

    function problem(what: string, error: unknown) {
        console.warn(what, error);
        warningMessageStore.addWarningMessage($LL.chat.brick.wake.problems.failed());
    }

    function choose() {
        if (loading) return;
        loading = true;
        botApiService
            .getBrickWakePaces(item.brickId, item.id)
            .then((answer) => {
                const read = parseWakePick(answer);
                if (!read) throw new Error("Unexpected answer");
                paces = read.paces;
            })
            .catch((error) => problem("Could not read how often it can look", error))
            .finally(() => (loading = false));
    }

    function keep(pace: WakePace) {
        if (saving) return;
        saving = true;
        botApiService
            .setBrickWakePace(item.brickId, item.id, pace)
            .then(() => {
                paces = undefined;
                onChanged();
            })
            .catch((error) => problem("Could not change how often it looks", error))
            .finally(() => (saving = false));
    }

    $: if ($wakeMaxRequest === item.id && item.wake?.atOnce && !paced) {
        typed = String(item.wake.maxPerDay ?? "");
        linked = true;
        editing = true;
        takeWakeMaxRequest();
    }

    function reveal(node: HTMLInputElement) {
        if (!linked) return;
        linked = false;
        // After the page has laid itself out
        requestAnimationFrame(() => {
            node.scrollIntoView?.({ block: "center" });
            node.focus();
        });
    }

    function save() {
        const max = wholeNumber(typed);
        if (max === null || saving) return;
        saving = true;
        botApiService
            .setBrickWakeMax(item.brickId, item.id, max)
            .then(() => {
                editing = false;
                onChanged();
            })
            .catch((error) => problem("Could not change the most a day", error))
            .finally(() => (saving = false));
    }
</script>

{#if paces}
    <fieldset class="wc-paces" data-testid="wakePaces" disabled={saving}>
        <legend>{$LL.chat.brick.wake.howOften()}</legend>
        {#each paces as one (one.pace)}
            <label class:on={one.pace === item.wake?.pace}>
                <input
                    type="radio"
                    name={`pace-${item.id}`}
                    checked={one.pace === item.wake?.pace}
                    on:click={() => keep(one.pace)}
                />
                <span>
                    <b>{paceWords(one.pace, $LL)}</b>
                    {#if useShort(one.use, $LL)}<em>{useShort(one.use, $LL)}</em>{/if}
                </span>
            </label>
        {/each}
        <p>{$LL.chat.brick.wake.orTell()}</p>
    </fieldset>
{:else if paced}
    <PageButton testId="wakeChangePace" disabled={loading} on:click={choose}
        >{$LL.chat.brick.wake.howOftenChange()}</PageButton
    >
{:else if editing}
    <form class="wc" on:submit|preventDefault={save}>
        <input
            use:reveal
            class="wc-num"
            type="number"
            min="1"
            step="1"
            inputmode="numeric"
            aria-label={$LL.chat.brick.wake.maxLabel()}
            data-testid="wakeNewMax"
            value={typed}
            on:input={(event) => (typed = event.currentTarget.value)}
        />
        <PageButton testId="wakeSaveMax" disabled={saving || wholeNumber(typed) === null} on:click={save}
            >{$LL.chat.brick.wake.save()}</PageButton
        >
    </form>
{:else if item.wake?.atOnce}
    <PageButton
        testId="wakeChangeMax"
        on:click={() => {
            typed = String(item.wake?.maxPerDay ?? "");
            editing = true;
        }}>{$LL.chat.brick.wake.changeMax()}</PageButton
    >
{/if}
<PageButton disabled={busy} testId="wakeDisconnect" on:click={onDisconnect}
    >{$LL.chat.brick.wake.disconnect()}</PageButton
>

<style>
    .wc-paces {
        display: flex;
        flex-direction: column;
        flex-basis: 100%;
        gap: 6px;
        min-width: 0;
        margin: 0;
        padding: 0;
        border: 0;
    }
    .wc-paces legend {
        margin-bottom: 6px;
        padding: 0;
        font-size: 14px;
        font-weight: 700;
    }
    .wc-paces label {
        display: flex;
        align-items: center;
        gap: 10px;
        min-height: 44px;
        box-sizing: border-box;
        margin: 0;
        padding: 6px 12px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 12px;
        cursor: pointer;
    }
    .wc-paces label.on {
        border-color: rgba(167, 139, 250, 0.9);
        background: rgba(134, 41, 252, 0.18);
    }
    .wc-paces input {
        flex: none;
        margin: 0;
    }
    .wc-paces span {
        display: flex;
        flex-direction: column;
    }
    .wc-paces b {
        font-size: 14px;
        font-weight: 600;
    }
    .wc-paces em,
    .wc-paces p {
        margin: 0;
        font-size: 12px;
        font-style: normal;
        color: rgba(255, 255, 255, 0.6);
    }
    .wc {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        margin: 0;
    }
    .wc-num {
        box-sizing: border-box;
        width: 72px;
        height: 32px;
        margin: 0;
        padding: 0 8px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        color: #fff;
        font: inherit;
        font-size: 16px;
    }
</style>
