<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discoverShare";
    import { statusTitle } from "./share";
    import type { ShareState } from "./shareState";

    export let controller: ShareState;
    export let changing: boolean;
    // The banner opens Share for details. Within Share the detail is already visible.
    export let onWhy: (() => void) | undefined = undefined;

    $: words = discoverWords($locale);
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: status = $controller.status;
    $: state = status?.state;
    $: detail =
        state === "on_discover"
            ? words.public
            : state === "checking"
            ? words.meanwhile
            : state === "cant_verify" && status?.reason?.code === "check_unavailable"
            ? words.slow
            : status?.reason?.[language];
</script>

{#if status?.on}
    <div
        class="status"
        class:bar={!!onWhy}
        class:listed={state === "on_discover"}
        class:slow={state === "cant_verify" || $controller.delayed}
        class:warning={state === "needs_changes" || status.held}
        dir={language === "ar" ? "rtl" : "ltr"}
        data-testid="discoverStatus"
    >
        <span role="status">
            <strong>
                <svg
                    aria-hidden="true"
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                >
                    {#if status.held}
                        <rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" />
                    {:else if state === "needs_changes"}
                        <path d="M12 3 2 21h20L12 3ZM12 10v4m0 3v.1" />
                    {:else if state === "on_discover"}
                        <path d="m4 12 5 5L20 6" />
                    {:else}
                        <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
                    {/if}
                </svg>
                {$controller.delayed ? words.longer : statusTitle(status, $controller.shelves, language, words)}
            </strong>
            {#if detail}{onWhy ? " · " : ""}{detail}{/if}
        </span>
        {#if status.held && status.itemId}
            <button
                type="button"
                disabled={changing || !!$controller.pending || $controller.requested}
                on:click={() => controller.save({ review: true })}
            >
                {$controller.requested ? words.requested : words.review}
            </button>
        {:else if state === "needs_changes" && onWhy}
            <button type="button" on:click={onWhy}>{words.why}</button>
        {/if}
        {#if onWhy && $controller.problem && !$controller.delayed}
            <span role="alert">{$controller.problem}</span>
        {/if}
    </div>
{/if}

<style>
    .status {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        padding: 6px;
        color: #f8f6ff;
        font: 13px/1.35 Inter, system-ui, sans-serif;
        overflow-wrap: anywhere;
        text-align: start;
    }
    .bar {
        flex: none;
        padding: 8px 12px;
        background: #291d42;
        border-bottom: 1px solid #ffffff26;
    }
    .status > span {
        flex: 1 1 130px;
    }
    svg {
        display: inline-block;
        vertical-align: -2px;
    }
    strong {
        color: #8bdafa;
    }
    .status:not(.bar) strong {
        display: block;
        margin-bottom: 4px;
        font-size: 15px;
    }
    .listed strong {
        color: #8cf1bd;
    }
    .slow strong {
        color: #ffe175;
    }
    .warning strong {
        color: #ffbabe;
    }
    button {
        cursor: pointer;
        min-height: 40px;
        max-width: 100%;
        padding: 7px 16px;
        background: linear-gradient(110deg, #8432e7, #4944e8);
        border-radius: 24px;
        border: 0;
        font: inherit;
        font-weight: 600;
        color: #fff;
    }
    button:disabled {
        cursor: default;
        opacity: 0.7;
    }
    button:focus-visible {
        outline: 2px solid #d3c5ff;
    }
</style>
