<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discoverShare";
    import type { PublishState } from "../publishState";
    import { canTurnOn, shelfChoice } from "./share";
    import type { ShareState } from "./shareState";
    import DiscoverStatus from "./DiscoverStatus.svelte";

    export let controller: ShareState;
    export let publication: PublishState;
    export let changing: boolean;
    export let publishedAt: string;
    export let publicTitle: string | undefined;
    let choice: HTMLButtonElement;
    let cancelButton: HTMLButtonElement;
    let confirm: "list" | "remove" | undefined;

    $: words = discoverWords($locale);
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: status = $controller.status;
    $: busy = changing || !!$controller.pending;
    $: eligible = canTurnOn(publication, true, busy);
    $: selected = !!status?.on && publication.kind === "published";
    $: suggestion = $controller.shelves.find((row) => row.id === status?.shelf.auto);
    $: if (confirm && (!status || busy || (confirm === "list" ? status.on || !eligible : !status.on))) {
        confirm = undefined;
    }

    // Choosing the link row for a listed page removes only its listing, never its link.
    export function askToRemove() {
        if (!busy && status?.on) void ask("remove");
    }
    async function ask(action: "list" | "remove") {
        confirm = action;
        await tick();
        cancelButton?.focus();
    }
    async function cancel() {
        confirm = undefined;
        await tick();
        choice?.focus();
    }
    async function choose(select: HTMLSelectElement) {
        await controller.save({ shelf: select.value });
        // A save that failed leaves the menu on the shelf Orbit last confirmed.
        // eslint-disable-next-line require-atomic-updates -- The menu is disabled while its change is being saved.
        if ($controller.status) select.value = shelfChoice($controller.status);
    }
    function keys(event: KeyboardEvent) {
        event.stopPropagation();
        if (event.key === "Escape" && confirm) {
            event.preventDefault();
            void cancel();
        }
    }
</script>

<section dir={language === "ar" ? "rtl" : "ltr"} aria-label={words.listed} data-testid="discoverShare">
    {#if status && confirm}
        <div class="explain" role="group" aria-label={confirm === "remove" ? words.removeQuestion : words.question}>
            {#if confirm === "remove"}
                <h3>{words.removeQuestion}</h3>
                <p>
                    <bdi>{publicTitle || words.publishedPage}</bdi>
                    {words.leaves}
                    {selected && !status.held && status.state !== "not_listed"
                        ? words.linkRemains
                        : words.accessUnchanged}
                </p>
            {:else}
                <strong><bdi>{publicTitle || words.publishedPage}</bdi></strong>
                <small>{publishedAt}</small>
                <h3>{words.question}</h3>
                <p>{words.consent}</p>
                <aside>{words.privateEdits}<br />{words.nextPublish}</aside>
            {/if}
            <div class="actions">
                <button on:keydown={keys} type="button" bind:this={cancelButton} on:click={cancel}
                    >{words.cancel}</button
                >
                <button
                    on:keydown={keys}
                    type="button"
                    class="primary"
                    data-testid="discoverConfirm"
                    disabled={busy}
                    on:click={() => confirm && controller.save({ on: confirm === "list" })}
                    >{confirm === "remove" ? words.remove : words.turnOn}</button
                >
            </div>
        </div>
    {:else if status}
        <button
            on:keydown={keys}
            type="button"
            bind:this={choice}
            role="radio"
            aria-checked={selected}
            data-testid="discoverChoice"
            class="choice"
            class:picked={selected}
            disabled={busy || !eligible}
            on:click={() => !status?.on && ask("list")}
        >
            <span>
                <b>{words.listed}</b>
                <small>
                    {publication.kind === "none"
                        ? words.shareFirst
                        : publication.kind !== "published"
                        ? words.publishFirst
                        : words.disclosure}
                </small>
            </span>
            <i aria-hidden="true" />
        </button>
        {#if $controller.pending === "on" || $controller.pending === "off"}
            <p role="status">{$controller.pending === "on" ? words.savingOn : words.savingOff}</p>
        {:else if status.on}
            {#if selected}
                {#if $controller.shelves.length}
                    <label>
                        <small>{words.shelf}</small>
                        <select
                            on:keydown={keys}
                            disabled={busy || !!status.shelf.lock}
                            value={shelfChoice(status)}
                            on:change={(event) => choose(event.currentTarget)}
                        >
                            <option value="auto">
                                {suggestion ? suggestion.label[language] + " · " + words.suggested : words.automatic}
                            </option>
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
                <!-- Only the plain cover exists in the current listing contract. -->
                <div class="cover"><small>{words.picture}</small>{words.cover}</div>
                <small class="help">{words.check} {words.privateEdits}</small>
            {:else}
                <button on:keydown={keys} type="button" disabled={busy} on:click={askToRemove}>{words.remove}</button>
            {/if}
            <DiscoverStatus {controller} {changing} />
        {/if}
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
    section {
        display: grid;
        gap: 6px;
        grid-template-columns: minmax(0, 1fr);
        flex: none;
        text-align: start;
        color: #fff;
        font: 14px/1.3 Inter, system-ui, sans-serif;
        overflow-wrap: anywhere;
    }
    button,
    select {
        font: inherit;
        color: inherit;
        cursor: pointer;
        border: 1px solid #ffffff26;
        background: #ffffff12;
        border-radius: 22px;
        padding: 7px 12px;
        min-height: 42px;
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
        outline-offset: 1px;
    }
    button:hover:enabled {
        background-color: #483566;
    }
    .choice,
    .actions {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    .choice,
    label,
    .cover {
        text-align: start;
        color: #fff;
        font-weight: normal;
        background: #ffffff08;
        border: 1px solid #ffffff15;
        border-radius: 12px;
        padding: 5px 12px;
    }
    .choice span {
        flex: 1;
    }
    .choice.picked {
        background: #8629fc2e;
        border-color: #a78bfab3;
    }
    i {
        box-sizing: border-box;
        width: 20px;
        height: 20px;
        border-radius: 50%;
        border: 2px solid #ffffff59;
    }
    .picked i {
        border: 0;
        background: radial-gradient(circle, #fff 0 4px, transparent 4.5px), linear-gradient(135deg, #8629fc, #4156f6);
    }
    select {
        padding: 1px 0;
        min-height: 22px;
        font-weight: normal;
        background: transparent;
        color-scheme: dark;
        width: 100%;
        border: 0;
        border-radius: 4px;
    }
    .cover small,
    label small {
        text-transform: uppercase;
        letter-spacing: 0.04em;
        font-size: 11px;
        font-weight: 600;
    }
    small {
        display: block;
        color: #c5bfd2;
        font-size: 12px;
    }
    .help,
    .explain {
        padding: 4px 6px;
    }
    h3 {
        font: 700 17px/1.3 Inter, system-ui, sans-serif;
        text-transform: none;
        margin: 4px 0 8px;
    }
    aside {
        font-size: 13px;
        color: #cec4e6;
        margin: 10px 0;
    }
    p {
        margin: 0 0 10px;
    }
    .actions {
        flex-wrap: wrap;
    }
    .actions button {
        flex: 1 1 auto;
    }
    .primary {
        background: linear-gradient(110deg, #8432e7, #4944e8);
        border: 0;
    }
</style>
