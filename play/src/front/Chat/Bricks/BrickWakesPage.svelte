<script lang="ts">
    import { onMount } from "svelte";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import type { TranslationFunctions } from "../../../i18n/i18n-types";
    import PanelHeader from "../../Components/MapEditor/EditMode/PanelHeader.svelte";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import PageSwitch from "../../external-modules/bots/components/page/PageSwitch.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import AppLogo from "./Apps/AppLogo.svelte";
    import BrickDidPage from "./BrickDidPage.svelte";
    import { openBrickChat } from "./BrickChat";
    import { brickGoalsList, sayNext, sayTapProblem, type GoalItem } from "./BrickGoals";
    import {
        readWakeChoices,
        wakeKey,
        wakeSuggestions,
        wakesChanged,
        wakeWhat,
        type WakeApp,
        type WakeChoices,
    } from "./BrickWake";
    import { paceWords } from "./WakePace";
    import { IconMessage } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "What wakes <Brick>" (approved item 44, picture k-list): everything an App wakes this Brick for, each with its own
     * switch, what else could be asked for, and the way into the chat, where watching is asked for and agreed to. A
     * watch's row opens its history.
     */
    export let botId: string;
    export let name: string;
    export let onBack: () => void;

    const list = brickGoalsList(botId);
    const { items, state } = list;
    let choices: WakeChoices | undefined;
    let busy = new Set<string>();
    // A switch Orbit refused is drawn again, so it shows what is really so
    let drawn = 0;
    let opened: GoalItem | undefined;

    $: watches = $items.filter((item) => item.wake !== undefined && item.state !== "done");
    $: suggestions = wakeSuggestions(
        choices?.apps ?? [],
        watches.map((item) => item.wake?.serverId)
    );

    function load() {
        list.load().catch((error) => console.error(error));
        // Only the suggestions come from this: without them the page still lists and switches what is watched
        readWakeChoices(botId)
            .then((read) => (choices = read))
            .catch((error) => console.warn("Could not read what can wake a Brick", error));
    }
    onMount(load);

    function switchTo(item: GoalItem, on: boolean) {
        if (busy.has(item.id)) return;
        busy = new Set([...busy, item.id]);
        list.tap(item.id, on ? "resume" : "pause")
            .then((result) => {
                const problem = sayTapProblem(result, $LL);
                if (problem !== null) warningMessageStore.addWarningMessage(problem);
                // The goals on the Brick's page under this one show the same watch
                wakesChanged.update((count) => count + 1);
            })
            .catch((error) => console.error(error))
            .finally(() => {
                busy = new Set([...busy].filter((id) => id !== item.id));
                drawn++;
            });
    }

    function tell(words?: string) {
        openBrickChat(botId)
            .then((room) => (words ? room?.sendMessage(words) : undefined))
            .catch((error) => console.error(error));
    }

    const titleOf = (item: GoalItem) => item.wake?.title ?? item.words;
    const suggestionOf = (app: WakeApp, ll: TranslationFunctions) =>
        wakeWhat(app) ?? ll.chat.brick.wake.newIn({ app: app.name });

    // $LL and $locale are passed in from the markup, so a change of language redraws these lines
    function line(item: GoalItem, ll: TranslationFunctions, lang: string): string {
        const wake = item.wake;
        if (!wake) return "";
        const t = ll.chat.brick.wake;
        const now = Date.now();
        const how =
            item.state === "paused"
                ? t.turnedOff()
                : item.heldSince !== null
                ? ll.chat.brick.goals.statusHeld()
                : wake.cantHear
                ? t.rowCantHear()
                : wake.restingUntil !== null
                ? t.rowResting({ when: sayNext(wake.restingUntil, now, ll, lang) })
                : item.lastRunAt
                ? t.lastWoke({ when: sayNext(item.lastRunAt, now, ll, lang) })
                : "";
        return [wake.does?.replace(/[.。]+$/, "") ?? "", wake.pace ? paceWords(wake.pace, ll) : "", how]
            .filter((bit) => bit !== "")
            .map((bit) => bit[0].toLocaleUpperCase(lang) + bit.slice(1))
            .join(". ");
    }
</script>

{#if opened}
    <BrickDidPage
        {botId}
        {name}
        watch={{ itemId: opened.id, title: titleOf(opened), app: opened.wake?.app ?? "" }}
        onBack={() => (opened = undefined)}
    />
{:else}
    <div class="wp flex h-full min-h-0 flex-col" data-testid="brickWakesPage">
        <PanelHeader title={$LL.chat.brick.wake.listTitle({ name })} {onBack} backLabel={name} canHide={false} />
        <div class="body bkg">
            <p class="bkg-lead">{$LL.chat.brick.wake.listSub({ name })}</p>
            {#if $state === "failed"}
                <div class="bkg-retry">
                    <p class="bkg-lead" data-testid="wakesFailed">{$LL.chat.brick.goals.loadFailed({ name })}</p>
                    <PageButton testId="wakesRetry" on:click={load}>{$LL.chat.brick.goals.retry()}</PageButton>
                </div>
            {:else if $state === "loading"}
                <p class="bkg-lead" data-testid="wakesLoading">{$LL.chat.brick.loading()}</p>
            {:else}
                {#each watches as item (item.id)}
                    <div class="wrow" data-testid="wakeRow">
                        <button type="button" class="open" data-testid="wakeOpen" on:click={() => (opened = item)}>
                            <AppLogo name={item.wake?.app ?? ""} logo={item.wake?.logo ?? null} size={42} />
                            <span class="mtx">
                                <span class="t">{titleOf(item)}</span>
                                <span class="s" data-testid="wakeRowLine">{line(item, $LL, $locale)}</span>
                            </span>
                        </button>
                        {#key drawn}
                            <PageSwitch
                                checked={item.state === "on"}
                                label={titleOf(item)}
                                disabled={busy.has(item.id)}
                                testId="wakeSwitch"
                                onChange={(on) => switchTo(item, on)}
                            />
                        {/key}
                    </div>
                {/each}
                {#if suggestions.length > 0}
                    <h3>{$LL.chat.brick.wake.also()}</h3>
                    {#each suggestions as app (wakeKey(app))}
                        <div class="wrow" data-testid="wakeSuggestion">
                            <AppLogo name={app.name} logo={app.logo} size={42} />
                            <span class="mtx"><span class="t">{suggestionOf(app, $LL)}</span></span>
                            <button
                                type="button"
                                class="add"
                                data-testid="wakeAdd"
                                aria-label={`${$LL.chat.brick.wake.add()}: ${suggestionOf(app, $LL)}`}
                                on:click={() =>
                                    tell($LL.chat.brick.wake.addWords({ app: app.name, what: suggestionOf(app, $LL) }))}
                                >{$LL.chat.brick.wake.add()}</button
                            >
                        </div>
                    {/each}
                {/if}
            {/if}
            <button type="button" class="bkg-go-btn tell" data-testid="wakesTell" on:click={() => tell()}>
                <IconMessage font-size="19" />{$LL.chat.brick.wake.tell({ name })}
            </button>
        </div>
    </div>
{/if}

<style>
    .wp {
        box-sizing: border-box;
        gap: 10px;
        padding: 12px 14px 14px;
        color: #fff;
    }
    .body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        gap: 0;
        padding-bottom: 0;
    }
    .wrow {
        display: flex;
        flex: none;
        align-items: center;
        gap: 12px;
        min-height: 62px;
        padding: 0 4px;
    }
    .wrow + .wrow {
        border-top: 1px solid rgba(255, 255, 255, 0.08);
    }
    .open {
        display: flex;
        flex: 1;
        min-width: 0;
        align-items: center;
        gap: 12px;
        margin: 0;
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        color: inherit;
        text-align: start;
        cursor: pointer;
    }
    .mtx {
        display: flex;
        flex: 1;
        min-width: 0;
        flex-direction: column;
        gap: 2px;
        overflow-wrap: anywhere;
    }
    .t {
        font-size: 15px;
        font-weight: 700;
        line-height: 1.3;
    }
    .s {
        font-size: 13px;
        line-height: 1.35;
        color: rgba(244, 242, 250, 0.64);
    }
    h3 {
        margin: 18px 4px 6px;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: normal;
        text-transform: none;
        color: #b9a4ff;
    }
    .add {
        flex: none;
        height: 36px;
        margin: 0;
        padding: 0 14px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-size: 13.5px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
    }
    .add:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .tell {
        display: flex;
        flex: none;
        align-items: center;
        justify-content: center;
        gap: 8px;
        height: 50px;
        margin-top: auto;
    }
</style>
