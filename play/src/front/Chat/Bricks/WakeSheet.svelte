<script lang="ts">
    import { onMount } from "svelte";
    import { fly } from "svelte/transition";
    import { closeModal } from "svelte-modals";
    import LL from "../../../i18n/i18n-svelte";
    import type { TranslationFunctions } from "../../../i18n/i18n-types";
    import PageButton from "../../external-modules/bots/components/page/PageButton.svelte";
    import { warningMessageStore } from "../../Stores/ErrorStore";
    import { keepFocusInside } from "./keepFocusInside";
    import {
        emptyWakeForm,
        keepWatch,
        readWakeChoices,
        wakeKey,
        wakeRequest,
        type WakeApp,
        type WakeChoices,
        type WakeForm,
        type WakeHeading,
        type WakeSetting,
    } from "./BrickWake";
    import { IconChevronLeft, IconShieldLock, IconX } from "@wa-icons";
    import "./BrickGroups.css";

    /**
     * "Wake <Brick> when something arrives" (approved item 44, mock app-wakes-brick): pick what wakes it (each App says
     * honestly what it can do), say the job, see what the Brick may do in that App while nobody is there, and keep watch.
     * Nothing here changes what the Brick may do.
     */
    export let isOpen: boolean;
    export let botId: string;
    export let name: string;
    /** Called once it is kept, so the list behind shows it. */
    export let onKept: () => void = () => {};

    let choices: WakeChoices | undefined;
    let failed = false;
    let picked = "";
    let chosen: WakeApp | undefined;
    let form: WakeForm = emptyWakeForm();
    let keeping = false;

    $: selected = choices?.apps.find((app) => wakeKey(app) === picked && app.delivery !== "unavailable");
    $: request = chosen ? wakeRequest(chosen, form) : null;

    function load() {
        failed = false;
        readWakeChoices(botId)
            .then((read) => (choices = read))
            .catch((error) => {
                console.warn("Could not read what can wake a Brick", error);
                failed = true;
            });
    }
    onMount(load);

    function keep() {
        if (!request || keeping) return;
        keeping = true;
        keepWatch(botId, request)
            .then((result) => {
                if (result === "kept") {
                    onKept();
                    closeModal();
                    return;
                }
                const problems = $LL.chat.brick.wake.problems;
                warningMessageStore.addWarningMessage(
                    result === "off"
                        ? problems.off({ name })
                        : result === "too_many"
                        ? problems.tooMany()
                        : result === "too_often"
                        ? problems.tooOften({ count: choices?.shortestRepeat ?? 1 })
                        : result === "unavailable"
                        ? problems.unavailable()
                        : result === "no_room"
                        ? problems.noRoom()
                        : problems.failed()
                );
            })
            .catch((error) => console.error(error))
            .finally(() => (keeping = false));
    }

    // $LL is passed in from the markup, so a change of language redraws these lines
    const headingWords = (heading: WakeHeading, ll: TranslationFunctions) => ll.chat.brick.wake.may[heading]();
    const settingWords = (setting: WakeSetting, ll: TranslationFunctions) => ll.chat.brick.wake.setting[setting]();
</script>

{#if isOpen}
    <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
    <div class="ws-scrim" on:click|self={closeModal}>
        <div
            class="ws u-surface"
            role="dialog"
            aria-modal="true"
            aria-labelledby="wake-sheet-title"
            data-testid="wakeSheet"
            use:keepFocusInside={closeModal}
            transition:fly={{ y: 16, duration: 200 }}
        >
            <div class="ws-head">
                {#if chosen}
                    <button
                        type="button"
                        class="ws-back"
                        aria-label={$LL.chat.brick.wake.back()}
                        data-testid="wakeBack"
                        on:click={() => (chosen = undefined)}
                    >
                        <IconChevronLeft font-size="22" />
                    </button>
                {/if}
                <h2 id="wake-sheet-title" class="u-display ws-title">
                    {#if !chosen}
                        {$LL.chat.brick.wake.pickTitle({ name })}
                    {:else if chosen.delivery === "direct"}
                        {$LL.chat.brick.wake.directTitle({ app: chosen.name })}
                    {:else}
                        {$LL.chat.brick.wake.scheduledTitle({ app: chosen.name })}
                    {/if}
                </h2>
                <button
                    type="button"
                    class="u-close ws-close"
                    aria-label={$LL.chat.brick.wake.close()}
                    data-testid="wakeClose"
                    on:click={closeModal}
                >
                    <IconX font-size="20" />
                </button>
            </div>

            {#if failed}
                <div class="bkg-retry">
                    <p class="bkg-lead">{$LL.chat.brick.wake.loadFailed({ name })}</p>
                    <PageButton testId="wakeRetry" on:click={load}>{$LL.chat.brick.wake.retry()}</PageButton>
                </div>
            {:else if !choices}
                <p class="bkg-lead" role="status">{$LL.chat.brick.wake.loading()}</p>
            {:else if choices.apps.length === 0}
                <p class="bkg-lead" data-testid="wakeNoApps">{$LL.chat.brick.wake.noApps({ name })}</p>
            {:else if !chosen}
                <div class="ws-list" role="radiogroup" aria-labelledby="wake-sheet-title">
                    {#each choices.apps as app (wakeKey(app))}
                        <button
                            type="button"
                            class="ws-app"
                            class:on={picked === wakeKey(app)}
                            role="radio"
                            aria-checked={picked === wakeKey(app)}
                            disabled={app.delivery === "unavailable"}
                            data-testid="wakeApp"
                            data-delivery={app.delivery}
                            on:click={() => (picked = wakeKey(app))}
                        >
                            <span class="ws-letter" aria-hidden="true">{app.name.slice(0, 1).toUpperCase()}</span>
                            <span class="bkg-mtx">
                                <span class="bkg-t">{app.name}</span>
                                {#if app.delivery === "direct" && app.eventName}
                                    <span class="bkg-cn" dir="auto">{app.eventName}</span>
                                {:else if app.delivery === "scheduled"}
                                    <span class="bkg-cn">{$LL.chat.brick.wake.scheduledSub()}</span>
                                {/if}
                                <span class="ws-badge {app.delivery}"
                                    >{$LL.chat.brick.wake.delivery[app.delivery]()}</span
                                >
                                {#if app.delivery === "scheduled"}
                                    <span class="bkg-cn">{$LL.chat.brick.wake.scheduledNote()}</span>
                                {:else if app.delivery === "unavailable"}
                                    <span class="bkg-cn">{$LL.chat.brick.wake.unavailableNote()}</span>
                                {/if}
                            </span>
                            <span class="ws-radio" aria-hidden="true" />
                        </button>
                    {/each}
                </div>
                <button
                    type="button"
                    class="bkg-go-btn"
                    data-testid="wakeNext"
                    disabled={!selected}
                    on:click={() => (chosen = selected)}>{$LL.chat.brick.wake.next()}</button
                >
            {:else}
                <label class="ws-card">
                    <span class="bkg-cap">{$LL.chat.brick.wake.job()}</span>
                    <textarea
                        class="ws-words"
                        rows="3"
                        maxlength="2000"
                        dir="auto"
                        placeholder={$LL.chat.brick.wake.jobPlaceholder()}
                        data-testid="wakeWords"
                        bind:value={form.words}
                    />
                </label>
                <div class="ws-card" data-testid="wakeMay">
                    <span class="bkg-cap">{$LL.chat.brick.wake.mayTitle({ app: chosen.name, name })}</span>
                    {#each chosen.may as row (row.heading)}
                        <div class="ws-may" data-heading={row.heading}>
                            <span>{headingWords(row.heading, $LL)}</span>
                            <span class="ws-set {row.setting}">{settingWords(row.setting, $LL)}</span>
                        </div>
                    {/each}
                </div>
                <p class="bkg-cn ws-said">
                    {$LL.chat.brick.wake.sameChoices({ name })}
                    {#if chosen.may.some((row) => row.stricter)}{$LL.chat.brick.wake.stricter()}{/if}
                </p>
                <p class="bkg-note">
                    <IconShieldLock font-size="16" /><span>{$LL.chat.brick.wake.onlyToRead({ name })}</span>
                </p>
                {#if chosen.delivery === "direct"}
                    <div class="ws-card">
                        <label class="ws-line">
                            <span>{$LL.chat.brick.wake.atMost()}</span>
                            <input
                                class="ws-num"
                                type="number"
                                min="1"
                                step="1"
                                inputmode="numeric"
                                data-testid="wakeMax"
                                value={form.maxPerDay}
                                on:input={(event) => (form.maxPerDay = event.currentTarget.value)}
                            />
                            <span>{$LL.chat.brick.wake.timesADay()}</span>
                        </label>
                        <span class="bkg-cn">{$LL.chat.brick.wake.usage()}</span>
                        <span class="bkg-cn" data-testid="wakeArrivalUse">{$LL.chat.brick.wake.arrivalUse()}</span>
                    </div>
                {:else}
                    <fieldset class="ws-card">
                        <legend class="bkg-cap">{$LL.chat.brick.wake.howOften()}</legend>
                        <label class="ws-line">
                            <input type="radio" value="daily" bind:group={form.often} />
                            <span>{$LL.chat.brick.wake.everyDayAt()}</span>
                            <input
                                class="ws-num wide"
                                type="time"
                                data-testid="wakeTime"
                                bind:value={form.time}
                                on:focus={() => (form.often = "daily")}
                            />
                        </label>
                        <label class="ws-line">
                            <input type="radio" value="every" bind:group={form.often} />
                            <span>{$LL.chat.brick.wake.everyWord()}</span>
                            <input
                                class="ws-num"
                                type="number"
                                min="1"
                                step="1"
                                inputmode="numeric"
                                data-testid="wakeHours"
                                value={form.hours}
                                on:input={(event) => (form.hours = event.currentTarget.value)}
                                on:focus={() => (form.often = "every")}
                            />
                            <span>{$LL.chat.brick.wake.hoursWord()}</span>
                        </label>
                        <span class="bkg-cn">{$LL.chat.brick.wake.usage()}</span>
                    </fieldset>
                {/if}
                <button
                    type="button"
                    class="bkg-go-btn"
                    data-testid="wakeKeep"
                    disabled={!request || keeping}
                    on:click={keep}>{$LL.chat.brick.wake.keepWatch()}</button
                >
            {/if}
        </div>
    </div>
{/if}

<style>
    .ws-scrim {
        position: fixed;
        inset: 0;
        z-index: 2001;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: rgba(0, 0, 0, 0.5);
        pointer-events: auto;
    }
    .ws {
        display: flex;
        flex-direction: column;
        gap: 10px;
        box-sizing: border-box;
        width: 100%;
        max-width: 428px;
        max-height: 100%;
        margin: 0;
        padding: 16px 20px 20px;
        overflow-y: auto;
        border-radius: 20px;
        color: #fff;
        text-align: start;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    @media (max-width: 640px) {
        .ws-scrim {
            align-items: flex-end;
            padding: 0;
        }
        .ws {
            max-width: none;
            padding-bottom: calc(20px + env(safe-area-inset-bottom));
            border-radius: 20px 20px 0 0;
        }
    }
    .ws-head {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .ws-back {
        display: grid;
        place-items: center;
        flex: none;
        width: 44px;
        height: 44px;
        margin: 0;
        margin-inline-start: -10px;
        padding: 0;
        border: 0;
        border-radius: 999px;
        background: transparent;
        color: #fff;
        cursor: pointer;
    }
    :global([dir="rtl"]) .ws-back :global(svg) {
        transform: scaleX(-1);
    }
    .ws-title {
        flex: 1;
        min-width: 0;
        margin: 0;
        font-size: 1.2rem;
        line-height: 1.2;
        font-weight: 800;
        text-transform: none;
        letter-spacing: normal;
        font-family: inherit;
        overflow-wrap: anywhere;
    }
    .ws-close {
        flex: none;
    }
    .ws-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .ws-app,
    .ws-card {
        box-sizing: border-box;
        width: 100%;
        margin: 0;
        padding: 12px;
        border: 0;
        border-radius: 14px;
        background: #0a0814;
        box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.1);
        color: #fff;
        font: inherit;
        text-align: start;
    }
    .ws-app {
        display: flex;
        align-items: center;
        gap: 12px;
        cursor: pointer;
    }
    .ws-app.on {
        box-shadow: inset 0 0 0 2px #8629fc;
    }
    .ws-app:disabled {
        cursor: default;
        opacity: 0.7;
    }
    .ws-app:focus-visible,
    .ws-back:focus-visible {
        outline: 2px solid #a78bfa;
        outline-offset: 2px;
    }
    .ws-letter {
        display: grid;
        place-items: center;
        flex: none;
        width: 36px;
        height: 36px;
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.1);
        font-weight: 800;
    }
    .ws-badge {
        align-self: flex-start;
        margin-top: 2px;
        padding: 2px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        font-weight: 700;
        background: rgba(255, 255, 255, 0.1);
        color: rgba(244, 242, 250, 0.8);
    }
    .ws-badge.direct {
        background: rgb(52 211 153 / 0.18);
        color: #6ee7a8;
    }
    .ws-badge.scheduled {
        background: rgb(251 191 36 / 0.18);
        color: #fcd34d;
    }
    .ws-radio {
        flex: none;
        width: 18px;
        height: 18px;
        border-radius: 50%;
        box-shadow: inset 0 0 0 1.5px rgba(244, 242, 250, 0.5);
    }
    .ws-app.on .ws-radio {
        box-shadow: inset 0 0 0 5px #8629fc;
    }
    .ws-app:disabled .ws-radio {
        visibility: hidden;
    }
    .ws-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .ws-card :global(.bkg-cap),
    .ws-card .bkg-cap {
        padding: 0;
    }
    .ws-words,
    .ws-num {
        box-sizing: border-box;
        margin: 0;
        border: 1px solid rgba(255, 255, 255, 0.16);
        border-radius: 10px;
        background: rgba(255, 255, 255, 0.05);
        color: #fff;
        font: inherit;
        font-size: 16px;
    }
    .ws-words {
        width: 100%;
        padding: 8px 10px;
        resize: vertical;
    }
    .ws-num {
        width: 84px;
        height: 40px;
        padding: 0 10px;
    }
    .ws-num.wide {
        width: 140px;
        color-scheme: dark;
    }
    .ws-may {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        font-size: 13.5px;
    }
    .ws-set {
        flex: none;
        font-weight: 700;
    }
    .ws-set.asksFirst {
        color: #fcd34d;
    }
    .ws-set.off {
        color: rgba(244, 242, 250, 0.5);
    }
    .ws-said {
        margin: 0;
        padding: 0 4px;
    }
    .ws-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        font-size: 14px;
    }
    .ws .bkg-go-btn:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .ws .bkg-go-btn {
        flex: none;
    }
</style>
