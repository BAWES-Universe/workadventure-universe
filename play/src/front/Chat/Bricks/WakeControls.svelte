<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import type { GoalItem } from "./BrickGoals";
    import { takeWakeMaxRequest, wakeMaxRequest } from "./WakeMaxRequest";
    import { wholeNumber } from "./BrickWake";

    /**
     * A watch on an App, in its row (approved item 44): Disconnect in one tap, and the most times a day, changed in place.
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

    $: if ($wakeMaxRequest === item.id && item.wake?.atOnce) {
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
            .catch((error) => {
                console.warn("Could not change the most a day", error);
                warningMessageStore.addWarningMessage($LL.chat.brick.wake.problems.failed());
            })
            .finally(() => (saving = false));
    }
</script>

{#if editing}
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
