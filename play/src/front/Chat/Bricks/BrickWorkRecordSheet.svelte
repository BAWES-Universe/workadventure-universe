<script lang="ts">
    import { onDestroy } from "svelte";
    import { fly } from "svelte/transition";
    import { closeModal } from "svelte-modals";
    import LL, { locale } from "../../../i18n/i18n-svelte";
    import { shortDay } from "./Brick";
    import BrickPicture from "./BrickPicture.svelte";
    import { brickWorkState, brickWorkTitle } from "./BrickWork";
    import { followBrickJob } from "./BrickWorkStore";
    import { brickWorkLine } from "./BrickWorkWords";
    import { keepFocusInside } from "./keepFocusInside";
    import { myBricksStore } from "./MyBricksStore";
    import { IconX } from "@wa-icons";

    /**
     * What was said between two of the person's Bricks for one job (game #2277): the exact words asked, and the answer.
     * Only they see it.
     */
    export let isOpen: boolean;
    export let workId: string;
    /** Closes the sheet; svelte-modals by default. */
    export let close: () => void = closeModal;

    const { job: store, release } = followBrickJob(workId);
    onDestroy(release);

    $: job = $store;
    $: from = job ? ($myBricksStore ?? []).find((brick) => brick.id === job?.fromId) : undefined;
    $: to = job ? ($myBricksStore ?? []).find((brick) => brick.id === job?.toId) : undefined;
    $: fromName = from?.name ?? $LL.chat.brick.work.yourBrick();
    $: toName = to?.name ?? job?.toName ?? "";

    function time(at: string | null, language: string | undefined): string {
        const date = new Date(at ?? "");
        return Number.isNaN(date.getTime())
            ? ""
            : date.toLocaleTimeString(language, { hour: "numeric", minute: "2-digit" });
    }
    const said = (from: string, to: string, at: string | null, language: string | undefined) =>
        [$LL.chat.brick.work.fromTo({ from, to }), time(at, language)].filter((part) => part !== "").join(" · ");
</script>

{#if isOpen}
    <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
    <div class="wr-scrim" on:click|self={close}>
        <div
            class="wr u-surface"
            role="dialog"
            aria-modal="true"
            aria-labelledby="brick-work-record-title"
            data-testid="brickWorkRecord"
            use:keepFocusInside={close}
            transition:fly={{ y: 16, duration: 200 }}
        >
            <button
                type="button"
                class="u-close absolute top-2 end-2"
                aria-label={$LL.chat.brick.memory.close()}
                data-testid="brickWorkRecordClose"
                on:click={close}><IconX font-size="20" /></button
            >
            <h2 id="brick-work-record-title" class="u-display wr-title">{$LL.chat.brick.work.recordTitle()}</h2>
            {#if job}
                <p class="wr-sub" dir="auto">
                    {$LL.chat.brick.work.recordSub({
                        title: brickWorkTitle(job.ask),
                        day: shortDay(job.createdAt, $locale),
                    })}
                </p>
                <p class="wr-sec">{$LL.chat.brick.work.onlyYou()}</p>
                <div class="wr-line">
                    <BrickPicture look={from?.characterTextureId ?? null} size={34} />
                    <span>
                        <span class="wr-who">{said(fromName, toName, job.createdAt, $locale)}</span>
                        <span class="wr-words" dir="auto">{job.ask}</span>
                    </span>
                </div>
                <div class="wr-line">
                    <BrickPicture look={to?.characterTextureId ?? null} size={34} />
                    <span>
                        {#if job.answer}
                            <span class="wr-who">{said(toName, fromName, job.endedAt, $locale)}</span>
                            <span class="wr-words" dir="auto">{job.answer}</span>
                        {:else}
                            <span class="wr-who">{toName}</span>
                            <span class="wr-words wr-state" data-state={brickWorkState(job)}
                                >{brickWorkLine(job, $LL)}</span
                            >
                        {/if}
                    </span>
                </div>
            {:else if job === null}
                <p class="wr-sub">{$LL.chat.brick.work.recordGone()}</p>
            {/if}
        </div>
    </div>
{/if}

<style>
    .wr-scrim {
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
    .wr {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-sizing: border-box;
        width: 100%;
        max-width: 428px;
        max-height: 100%;
        margin: 0;
        padding: 20px;
        overflow-y: auto;
        border-radius: 20px;
        color: #fff;
        text-align: start;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    @media (max-width: 640px) {
        .wr-scrim {
            align-items: flex-end;
            padding: 0;
        }
        .wr {
            max-width: none;
            padding-bottom: calc(20px + env(safe-area-inset-bottom));
            border-radius: 20px 20px 0 0;
        }
    }
    .wr-title {
        margin: 0;
        padding-inline-end: 40px;
        font-size: 1.25rem;
        line-height: 1.15;
        font-weight: 800;
        text-transform: none;
        letter-spacing: normal;
        font-family: inherit;
    }
    .wr-sub {
        margin: -6px 0 0;
        overflow-wrap: anywhere;
        font-size: 13.5px;
        line-height: 1.4;
        color: rgba(244, 242, 250, 0.64);
    }
    .wr-sec {
        margin: 6px 0 0;
        font-size: 12px;
        font-weight: 700;
        color: rgba(255, 255, 255, 0.62);
    }
    .wr-line {
        display: flex;
        align-items: flex-start;
        gap: 12px;
    }
    .wr-line > span {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
    }
    .wr-who {
        font-size: 12.5px;
        color: rgba(255, 255, 255, 0.68);
    }
    .wr-words {
        overflow-wrap: anywhere;
        white-space: pre-wrap;
        font-size: 14px;
        line-height: 1.45;
    }
    .wr-state {
        color: rgba(255, 255, 255, 0.82);
    }
</style>
