<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discoverShare";
    import type { PublishState } from "../publishState";
    import { canTurnOn, shelfChoice, statusTitle } from "./share";
    import type { ShareState } from "./shareState";
    export let controller: ShareState;
    export let publication: PublishState;
    export let changing: boolean;
    export let publishedAt: string;
    export let publicTitle: string | undefined;
    let toggle: HTMLButtonElement;
    let cancelButton: HTMLButtonElement;
    let consent = false;
    $: words = discoverWords($locale);
    $: ar = $locale.toLowerCase().startsWith("ar");
    $: language = ar ? ("ar" as const) : ("en" as const);
    $: status = $controller.status;
    $: busy = changing || !!$controller.pending;
    $: eligible = canTurnOn(publication, true, busy);
    $: if (!eligible || status?.on || !status) consent = false;
    async function ask() {
        if (busy || !status) return;
        if (status.on) return controller.save({ on: false });
        if (!eligible) return;
        consent = true;
        await tick();
        cancelButton?.focus();
    }
    async function cancel() {
        consent = false;
        await tick();
        toggle?.focus();
    }
    async function choose(select: HTMLSelectElement) {
        await controller.save({ shelf: select.value });
        // A save that failed leaves the menu on the shelf Orbit last confirmed.
        // eslint-disable-next-line require-atomic-updates -- The menu is disabled while its change is being saved.
        if ($controller.status) select.value = shelfChoice($controller.status);
    }
    function keys(event: KeyboardEvent) {
        event.stopPropagation();
        if (event.key === "Escape" && consent) {
            event.preventDefault();
            void cancel();
        }
    }
</script>

<section class="discover-setting" dir={ar ? "rtl" : "ltr"} aria-label={words.switchLabel} data-testid="discoverShare">
    {#if status && consent && eligible}
        <div class="explain" role="group" aria-label={words.question}>
            <strong><bdi>{publicTitle || words.publishedPage}</bdi></strong>
            <small>{publishedAt}</small>
            <h3>{words.question}</h3>
            <p>{words.disclosure}</p>
            <aside>{words.privateEdits}<br />{words.nextPublish}</aside>
            <div class="actions">
                <button on:keydown={keys} type="button" bind:this={cancelButton} on:click={cancel}
                    >{words.cancel}</button
                >
                <button
                    on:keydown={keys}
                    type="button"
                    class="primary"
                    data-testid="discoverConfirm"
                    on:click={() => controller.save({ on: true })}>{words.turnOn}</button
                >
            </div>
        </div>
    {:else if status}
        <button
            on:keydown={keys}
            type="button"
            bind:this={toggle}
            role="switch"
            aria-checked={status.on}
            aria-label={words.switchLabel}
            data-testid="discoverSwitch"
            class="toggle"
            disabled={busy || (!status.on && !eligible)}
            on:click={ask}
        >
            <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"><circle cx="12" cy="12" r="10" /><path d="m16 8-2.5 5.5L8 16l2.5-5.5Z" /></svg
            >
            <strong>{words.switchLabel}</strong>
            <span>{status.on ? words.on : words.off}</span><i class:active={status.on} />
        </button>
        <div class="explain" aria-live="polite">
            {#if $controller.pending === "on" || $controller.pending === "off"}
                <b>{$controller.pending === "on" ? words.savingOn : words.savingOff}</b>
            {:else if !status.on}
                <p>
                    {publication.kind === "none"
                        ? words.shareFirst
                        : publication.kind !== "published"
                        ? words.publishFirst
                        : words.disclosure}
                </p>
            {:else}
                <b>{$controller.delayed ? words.longer : statusTitle(status, $controller.shelves, language, words)}</b>
                {#if status.held}
                    <button
                        on:keydown={keys}
                        type="button"
                        class="review"
                        disabled={busy || $controller.requested}
                        on:click={() => controller.save({ review: true })}
                    >
                        {$controller.requested ? words.requested : words.review}
                    </button>
                {:else if status.reason && status.state !== "on_discover"}
                    <p>{status.reason[language]}</p>
                {/if}
                {#if status.state === "not_listed"}<p>{words.kept}</p>{/if}
            {/if}
            {#if $controller.shelves.length}
                <label
                    >{words.shelf}
                    <select
                        on:keydown={keys}
                        disabled={busy || !!status.shelf.lock}
                        value={shelfChoice(status)}
                        on:change={(event) => choose(event.currentTarget)}
                    >
                        <option value="auto">{words.automatic}</option>
                        {#each $controller.shelves.filter((s) => s.id !== "new") as row (row.id)}
                            <option value={row.id}>{row.label[language]}</option>
                        {/each}
                        <option value="none">{words.newOnly}</option>
                    </select>
                </label>
                {#if status.shelf.lock}<small>{words.locked}</small>{/if}
            {:else if $controller.shelvesFailed}
                <button on:keydown={keys} type="button" on:click={controller.shelves}>{words.retryShelves}</button>
            {/if}
        </div>
    {:else if !$controller.problem}
        <div class="explain" role="status">{words.loading}</div>
    {/if}
    {#if $controller.problem}
        <div class="explain" role="alert">
            {#if !$controller.delayed}{$controller.problem}{/if}
            <button on:keydown={keys} type="button" on:click={controller.read}>{words.retry}</button>
        </div>
    {/if}
</section>

<style>
    .discover-setting {
        margin: 8px 2px 2px;
        flex: none;
        color: #f8f6ff;
        background: #211d33;
        border: 1px solid #675085;
        border-radius: 15px;
        overflow: hidden;
        text-align: start;
        font: 14px/1.45 Inter, system-ui, sans-serif;
        overflow-wrap: anywhere;
    }
    button,
    select {
        font: inherit;
        color: inherit;
        cursor: pointer;
        border: 1px solid #635778;
        background: #312b45;
        border-radius: 18px;
        padding: 7px 12px;
        min-height: 38px;
        font-weight: 600;
    }
    button:disabled,
    select:disabled {
        opacity: 0.66;
        cursor: default;
    }
    button:focus-visible,
    select:focus-visible {
        outline: 2px solid #d3c5ff;
        outline-offset: -3px;
    }
    button:hover:enabled {
        background-color: #483566;
    }
    .toggle,
    label,
    .actions {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .toggle {
        width: 100%;
        text-align: start;
        background: linear-gradient(115deg, #493070, #29223e);
        border: 0;
        border-radius: 0;
        padding: 11px 12px;
    }
    strong {
        flex: 1;
        font-size: 15px;
    }
    .toggle span {
        font-size: 13px;
    }
    i {
        display: flex;
        flex: none;
        align-items: center;
        width: 40px;
        height: 24px;
        border-radius: 16px;
        background: #635e75;
        border: 1px solid #948ba8;
        padding: 2px;
        box-sizing: border-box;
    }
    i.active {
        background: #7141e5;
        justify-content: flex-end;
    }
    i:before {
        content: "";
        height: 18px;
        width: 18px;
        border-radius: 50%;
        background: white;
        box-shadow: 0 1px 4px #0005;
    }
    .explain {
        padding: 11px 13px;
    }
    label {
        justify-content: space-between;
        margin-top: 10px;
    }
    select {
        min-width: 0;
        max-width: 78%;
        font-size: 13px;
        border-radius: 10px;
    }
    h3 {
        font-size: 18px;
        font-weight: 700;
        margin: 12px 0 6px;
    }
    aside {
        background: #312a48;
        border: 1px solid #544574;
        padding: 10px;
        border-radius: 12px;
        margin: 12px 0;
    }
    b {
        color: #e2d8ff;
    }
    small {
        display: block;
        color: #cec4e6;
    }
    p {
        margin: 0;
        color: #eeeaf9;
    }
    .actions {
        flex-wrap: wrap;
    }
    .primary {
        flex: auto;
        background: linear-gradient(110deg, #8432e7, #4944e8);
        border: 0;
    }
    .review,
    [role="alert"] button {
        display: block;
        margin-top: 8px;
    }
</style>
