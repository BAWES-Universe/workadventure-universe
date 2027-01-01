<script lang="ts">
    import { parseWakePick, type WakePace, type WakePick } from "@workadventure/shared-utils/src/WakeOffer";
    import LL from "../../../i18n/i18n-svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { botApiService } from "../../external-modules/bots/services/BotApiService";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import type { GoalItem } from "./BrickGoals";
    import { takeWakeMaxRequest, wakeMaxRequest } from "./WakeMaxRequest";
    import { paceWords, useShort } from "./WakePace";

    /** Both old and new watches change pace in place. */
    export let item: GoalItem;
    export let busy = false;
    export let onDisconnect: () => void;
    /** Called once a new pace is kept, so the list reads again. */
    export let onChanged: () => void;

    let saving = false;
    /** Opened by a link in the chat: bring the pace choices into view. */
    let linked = false;

    /** The paces to pick from, while they are open. */
    let paces: WakePick["paces"] | undefined;
    let loading = false;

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

    $: if ($wakeMaxRequest === item.id && item.wake) {
        linked = true;
        takeWakeMaxRequest();
        choose();
    }

    function reveal(node: HTMLFieldSetElement) {
        if (!linked) return;
        linked = false;
        // After the page has laid itself out
        requestAnimationFrame(() => {
            node.scrollIntoView?.({ block: "center" });
            node.querySelector<HTMLInputElement>("input:checked, input")?.focus();
        });
    }
</script>

{#if paces}
    <fieldset use:reveal class="wc-paces" data-testid="wakePaces" disabled={saving}>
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
{:else}
    <PageButton testId="wakeChangePace" disabled={loading} on:click={choose}
        >{$LL.chat.brick.wake.howOftenChange()}</PageButton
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
</style>
