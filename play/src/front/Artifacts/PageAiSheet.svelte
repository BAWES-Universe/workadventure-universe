<script lang="ts">
    import { createEventDispatcher, onDestroy, onMount } from "svelte";
    import LL from "../../i18n/i18n-svelte";
    import type { ArtifactAiApproval, ArtifactAiOwner } from "./ArtifactApi";
    import { IconCheck, IconChevronLeft, IconLoader } from "@wa-icons";

    /**
     * "AI in this page" (item 45): the owner reads the one job, picks what it runs on, types how many uses a day, and says yes.
     * No number is filled in for them: they are theirs to choose. The answer length follows the reply limit until they set one.
     */
    export let owner: ArtifactAiOwner;
    /** Opened by Publish: a second button publishes the page and leaves the AI waiting. */
    export let fromPublish = false;
    export let saving = false;
    export let failure: "changed" | "failed" | undefined = undefined;

    const UNIVERSE = "universe-ai";
    const dispatch = createEventDispatcher<{
        allow: ArtifactAiApproval;
        without: undefined;
        close: undefined;
    }>();

    const editing = owner.state === "on";
    const chosen = editing ? owner.runsOn : null;
    let runsOn = chosen && (chosen === UNIVERSE || owner.keys.some((key) => key.id === chosen)) ? chosen : "";
    let perDay = !editing || owner.usesPerDay === null ? "" : String(owner.usesPerDay);
    let perVisitor = !editing || owner.usesPerVisitor === null ? "" : String(owner.usesPerVisitor);
    let tries = !editing || owner.triesPerVisitor === null ? "" : String(owner.triesPerVisitor);
    let length = !editing || owner.answerTokens === null ? "" : String(owner.answerTokens);

    const countOf = (text: string): number | undefined => {
        const number = /^[1-9][0-9]{0,8}$/.test(text.trim()) ? Number(text.trim()) : undefined;
        return number;
    };
    $: usesPerDay = countOf(perDay);
    $: usesPerVisitor = countOf(perVisitor);
    $: triesPerVisitor = countOf(tries);
    /** Null: empty, so it follows the reply limit of what it runs on. Undefined: not a length it takes. */
    const lengthOf = (text: string): number | null | undefined => {
        if (text.trim() === "") return null;
        const number = countOf(text);
        return number !== undefined && number >= 256 && number <= 1_000_000 ? number : undefined;
    };
    $: answerTokens = lengthOf(length);
    $: answerMax = owner.keys.find((key) => key.id === runsOn)?.answerMax ?? owner.answerMax;
    $: ready =
        runsOn !== "" &&
        usesPerDay !== undefined &&
        usesPerVisitor !== undefined &&
        triesPerVisitor !== undefined &&
        answerTokens !== undefined &&
        !saving;

    function allow() {
        if (usesPerDay === undefined || usesPerVisitor === undefined || triesPerVisitor === undefined) return;
        if (!runsOn || answerTokens === undefined || saving) return;
        dispatch("allow", {
            hash: owner.job.hash,
            runsOn,
            usesPerDay,
            usesPerVisitor,
            triesPerVisitor,
            answerTokens,
        });
    }

    let screen: HTMLElement;
    let back: HTMLButtonElement;
    let returnTo: HTMLElement | null = null;
    onMount(() => {
        returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        back?.focus();
    });
    onDestroy(() => {
        if (returnTo?.isConnected) returnTo.focus();
    });

    /** Escape leaves the screen, and Tab stays inside it. */
    function onKeydown(event: KeyboardEvent) {
        if (event.key === "Escape") {
            event.stopPropagation();
            dispatch("close");
            return;
        }
        if (event.key !== "Tab") return;
        const stops = [...screen.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])")];
        if (stops.length === 0) return;
        if (event.shiftKey && document.activeElement === stops[0]) {
            event.preventDefault();
            stops[stops.length - 1].focus();
        } else if (!event.shiftKey && document.activeElement === stops[stops.length - 1]) {
            event.preventDefault();
            stops[0].focus();
        }
    }
</script>

<!-- svelte-ignore a11y-no-noninteractive-element-interactions -->
<div
    class="ai-screen"
    role="dialog"
    aria-modal="true"
    aria-label={$LL.chat.artifacts.aiTitle()}
    bind:this={screen}
    on:keydown={onKeydown}
    data-testid="artifactAiSheet"
>
    <div class="ai-head">
        <button
            type="button"
            class="ai-back"
            aria-label={$LL.chat.artifacts.cancel()}
            bind:this={back}
            on:click={() => dispatch("close")}
            data-testid="artifactAiBack"><IconChevronLeft font-size="22" /></button
        >
        <b>{$LL.chat.artifacts.aiTitle()}</b>
    </div>

    <div class="ai-card">
        <span class="ai-cap">{$LL.chat.artifacts.aiOneJob()}</span>
        <p class="ai-job" dir="auto" data-testid="artifactAiJob">{owner.job.instruction}</p>
        <div class="ai-row">
            <span>{$LL.chat.artifacts.aiPageSends()}</span>
            <b dir="auto">{owner.job.sends.map((field) => field.label).join(", ")}</b>
        </div>
        <div class="ai-row">
            <span>{$LL.chat.artifacts.aiGetsBack()}</span>
            <b dir="auto">{owner.job.returns}</b>
        </div>
    </div>

    <fieldset class="ai-card">
        <legend class="ai-cap">{$LL.chat.artifacts.aiRunsOn()}</legend>
        <label class="ai-choice">
            <input type="radio" bind:group={runsOn} value={UNIVERSE} data-testid="artifactAiUniverse" />
            <span class="ai-dot" aria-hidden="true"
                >{#if runsOn === UNIVERSE}<IconCheck font-size="14" />{/if}</span
            >
            <span class="ai-text"
                ><b>{$LL.chat.artifacts.aiUniverse()}</b><small>{$LL.chat.artifacts.aiUniverseSub()}</small></span
            >
        </label>
        {#each owner.keys as key (key.id)}
            <label class="ai-choice">
                <input type="radio" bind:group={runsOn} value={key.id} data-testid="artifactAiKey" />
                <span class="ai-dot" aria-hidden="true"
                    >{#if runsOn === key.id}<IconCheck font-size="14" />{/if}</span
                >
                <span class="ai-text"
                    ><b>{$LL.chat.artifacts.aiOwnKey()}</b><small
                        ><bdi
                            >{key.model
                                ? $LL.chat.artifacts.aiKeyNamed({ name: key.name, model: key.model })
                                : key.name}</bdi
                        ></small
                    >{#if !key.working}<small class="ai-warn">{$LL.chat.artifacts.aiKeyDown()}</small>{/if}</span
                >
            </label>
        {:else}
            <label class="ai-choice off">
                <input type="radio" disabled />
                <span class="ai-dot" aria-hidden="true" />
                <span class="ai-text"
                    ><b>{$LL.chat.artifacts.aiOwnKey()}</b><small>{$LL.chat.artifacts.aiOwnKeySub()}</small></span
                >
            </label>
        {/each}
    </fieldset>

    <fieldset class="ai-card">
        <legend class="ai-cap">{$LL.chat.artifacts.aiUsesADay()}</legend>
        <label class="ai-number">
            <span>{$LL.chat.artifacts.aiForEveryone()}</span>
            <input
                type="text"
                inputmode="numeric"
                maxlength="9"
                placeholder={$LL.chat.artifacts.aiYouChoose()}
                bind:value={perDay}
                data-testid="artifactAiPerDay"
            />
        </label>
        <label class="ai-number">
            <span>{$LL.chat.artifacts.aiForEachVisitor()}</span>
            <input
                type="text"
                inputmode="numeric"
                maxlength="9"
                placeholder={$LL.chat.artifacts.aiYouChoose()}
                bind:value={perVisitor}
                data-testid="artifactAiPerVisitor"
            />
        </label>
        <label class="ai-number">
            <span>{$LL.chat.artifacts.aiTries()}<small>{$LL.chat.artifacts.aiTriesHint()}</small></span>
            <input
                type="text"
                inputmode="numeric"
                maxlength="9"
                placeholder={$LL.chat.artifacts.aiYouChoose()}
                bind:value={tries}
                data-testid="artifactAiTries"
            />
        </label>
    </fieldset>

    <fieldset class="ai-card">
        <legend class="ai-cap">{$LL.chat.artifacts.aiAnswerLength()}</legend>
        <label class="ai-number">
            <span><small>{$LL.chat.artifacts.aiAnswerHint()}</small></span>
            <input
                type="text"
                inputmode="numeric"
                maxlength="7"
                placeholder={String(answerMax)}
                bind:value={length}
                data-testid="artifactAiLength"
            />
        </label>
    </fieldset>

    <p class="ai-note">{$LL.chat.artifacts.aiAsksAgain()}</p>
    {#if failure}
        <p class="ai-note ai-warn" role="alert" data-testid="artifactAiFailure">
            {failure === "changed" ? $LL.chat.artifacts.aiChanged() : $LL.chat.artifacts.aiSaveFailed()}
        </p>
    {/if}

    <div class="ai-acts">
        <button type="button" class="ai-allow" disabled={!ready} on:click={allow} data-testid="artifactAiAllow"
            >{#if saving}<IconLoader font-size="16" />{/if}
            {$LL.chat.artifacts.aiAllow()}</button
        >
        {#if fromPublish}
            <button
                type="button"
                class="ai-plain"
                disabled={saving}
                on:click={() => dispatch("without")}
                data-testid="artifactAiWithout">{$LL.chat.artifacts.aiPublishWithout()}</button
            >
        {/if}
    </div>
</div>

<style>
    .ai-screen {
        position: absolute;
        inset: 0;
        z-index: 7;
        display: flex;
        flex-direction: column;
        gap: 10px;
        box-sizing: border-box;
        padding: 12px;
        overflow-y: auto;
        background: #14121e;
        color: #fff;
        text-align: start;
    }
    .ai-head {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: 16px;
    }
    .ai-back {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        border: 0;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        cursor: pointer;
    }
    :global([dir="rtl"]) .ai-back :global(svg) {
        transform: scaleX(-1);
    }
    .ai-card {
        margin: 0;
        padding: 14px;
        border: 0;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.05);
        min-inline-size: 0;
    }
    .ai-cap {
        float: inline-start;
        width: 100%;
        margin: 0 0 8px;
        padding: 0;
        font-size: 12px;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: rgba(255, 255, 255, 0.6);
    }
    .ai-cap + * {
        clear: both;
    }
    .ai-job {
        margin: 0 0 10px;
        padding-bottom: 10px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        font-size: 15px;
        line-height: 1.4;
        overflow-wrap: anywhere;
    }
    .ai-row {
        display: flex;
        justify-content: space-between;
        gap: 12px;
        padding: 4px 0;
        font-size: 14px;
    }
    .ai-row span {
        color: rgba(255, 255, 255, 0.65);
    }
    .ai-row b {
        text-align: end;
        overflow-wrap: anywhere;
    }
    .ai-choice {
        position: relative;
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 44px;
        margin: 0;
        cursor: pointer;
    }
    .ai-choice.off {
        cursor: default;
    }
    .ai-choice input {
        position: absolute;
        opacity: 0;
        width: 1px;
        height: 1px;
    }
    .ai-dot {
        flex: none;
        display: grid;
        place-items: center;
        width: 20px;
        height: 20px;
        box-sizing: border-box;
        border: 2px solid rgba(255, 255, 255, 0.4);
        border-radius: 999px;
    }
    .ai-choice input:checked + .ai-dot {
        border-color: transparent;
        background: #7c5cf6;
    }
    .ai-choice input:focus-visible + .ai-dot {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    .ai-text {
        display: flex;
        flex-direction: column;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .ai-text b {
        font-size: 14px;
    }
    .ai-text small,
    .ai-note {
        font-size: 12px;
        line-height: 1.4;
        color: rgba(255, 255, 255, 0.6);
    }
    .ai-note {
        margin: 0 2px;
    }
    .ai-warn,
    .ai-text small.ai-warn {
        color: #fca5a5;
    }
    .ai-number {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin: 0;
        padding: 4px 0;
        font-size: 14px;
    }
    .ai-number span {
        display: flex;
        flex-direction: column;
        min-width: 0;
    }
    .ai-number small {
        font-size: 12px;
        line-height: 1.4;
        color: rgba(255, 255, 255, 0.6);
    }
    .ai-number input {
        flex: none;
        width: 130px;
        min-height: 40px;
        margin: 0;
        padding: 0 14px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.08);
        color: #fff;
        font: inherit;
        text-align: center;
    }
    .ai-acts {
        display: grid;
        gap: 8px;
        margin-top: auto;
        padding-top: 8px;
    }
    .ai-allow,
    .ai-plain {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        min-height: 48px;
        border: 0;
        border-radius: 999px;
        color: #fff;
        font: inherit;
        font-weight: 700;
        cursor: pointer;
    }
    .ai-allow {
        background: linear-gradient(90deg, #8629fc, #4156f6);
    }
    .ai-plain {
        background: rgba(255, 255, 255, 0.08);
    }
    .ai-allow:disabled,
    .ai-plain:disabled {
        cursor: default;
        opacity: 0.55;
    }
</style>
