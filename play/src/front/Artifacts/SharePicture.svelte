<script lang="ts">
    import { onDestroy, tick } from "svelte";
    import type { PictureChoice, PictureChange } from "../../common/ArtifactPictures";
    import { locale } from "../../i18n/i18n-svelte";
    import { localUserStore } from "../Connection/LocalUserStore";
    import {
        fetchArtifactPicture,
        saveArtifactPicture,
        type ArtifactChat,
        type ArtifactVersionPicture,
    } from "./ArtifactApi";
    import { previewAddress, RETRY_AT } from "./cardPreview";
    import { characters, ownPicture, sharePictureWords } from "./sharePicture";
    import { forgetVersionPictures } from "./versionPicture";
    import { IconPencil, IconPhotoEdit } from "@wa-icons";

    // The caller keys this view to the version that a link actually opens.
    export let id: string;
    export let version: number;
    export let title: string;
    export let chat: ArtifactChat | undefined;
    export let picking = false;
    export let onSaved: () => void;
    export let busy = false;
    /** Who it is by, while the picture's own answer has not said it. */
    export let credit = "";
    /** The picture Discover will use: one a person uploaded is not used there, and nothing is changed from here. */
    export let forDiscover = false;
    /** Only shown: nothing is changed from here. */
    export let still = false;
    /** The Brick the page was made with, named beside what it suggests. */
    export let makerName = "";
    /** A suggested description is on screen. */
    export let onSuggestion: (suggestion: string) => void = () => undefined;

    const identity = localUserStore.getAuthToken();
    let result: ArtifactVersionPicture | undefined;
    let pending = true,
        saving = false,
        editing = false,
        reading = false,
        changed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    /** Which opening of the picker is on screen: a picture read for an earlier one is not put in it. */
    let picker = 0;
    let error = "";
    let broken: string | undefined;
    let selected: PictureChoice = "auto";
    let custom: string | undefined;
    let line = "";
    let uploader: HTMLInputElement;
    let field: HTMLTextAreaElement;
    let row: HTMLButtonElement;
    let change: HTMLButtonElement;
    let back: HTMLButtonElement;

    $: words = sharePictureWords($locale);
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: pictures = result?.pictures;
    $: image =
        forDiscover && pictures?.choice === "own"
            ? previewAddress(pictures.automatic)
            : previewAddress(pictures?.link ?? pictures?.card ?? result?.picture);
    $: automatic = previewAddress(pictures?.automatic ?? (pictures?.choice === "auto" ? pictures.card : null));
    $: count = characters(oneLine(line));
    // The description is the owner's to change, on the panel's own page. An older Orbit names no choice: nothing is offered.
    $: describable = !forDiscover && !still && !!pictures?.choice;
    $: suggestion = describable ? result?.suggestion : undefined;
    $: if (suggestion && !editing) onSuggestion(suggestion);
    $: void load(language, 0);

    const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
    const allowed = (turn: number) => turn === generation && localUserStore.getAuthToken() === identity;
    function retryLater(lang: "ar" | "en", step: number) {
        if (step < RETRY_AT.length)
            retry = setTimeout(() => void load(lang, step + 1), RETRY_AT[step] - (RETRY_AT[step - 1] ?? 0));
        else pending = false;
    }
    async function load(lang: "ar" | "en", step: number) {
        if (saving) return;
        const turn = ++generation;
        clearTimeout(retry);
        try {
            const response = await fetchArtifactPicture(id, version, chat, lang === "ar" ? lang : undefined);
            if (!allowed(turn)) return;
            result = response;
            if (response.pictures?.link || !response.pictures?.choice) {
                pending = false;
                return;
            }
        } catch {
            // The existing sharing and copy actions stay available.
        }
        if (allowed(turn)) retryLater(lang, step);
    }
    onDestroy(() => {
        generation++;
        clearTimeout(retry);
    });

    const which = (index: number): PictureChoice => (index === 0 ? "auto" : (`moment${index}` as PictureChoice));
    async function choose() {
        error = "";
        selected = pictures?.choice ?? "auto";
        custom = undefined;
        picker++;
        reading = false;
        picking = true;
        await tick();
        back?.focus();
    }
    async function cancel() {
        if (saving) return;
        error = "";
        custom = undefined;
        if (picking) {
            picker++;
            reading = false;
            picking = false;
            await tick();
            change?.focus();
        }
    }
    async function cancelLine() {
        if (saving) return;
        error = "";
        editing = false;
        await tick();
        row?.focus();
    }
    async function edit() {
        error = "";
        line = result?.line ?? "";
        editing = true;
        await tick();
        field?.focus();
        field?.setSelectionRange(line.length, line.length);
    }
    async function saveLine() {
        if (count > 80) return;
        const written = oneLine(line);
        // Unchanged is not the owner's own words: the Brick still keeps it right
        if (written === (result?.line ?? "")) await cancelLine();
        else await save({ line: written || null });
    }
    async function upload() {
        const file = uploader.files?.[0];
        uploader.value = "";
        if (!file) return;
        error = "";
        const opened = picker;
        reading = true;
        try {
            const imageData = await ownPicture(file);
            if (opened === picker && picking) {
                custom = imageData;
                selected = "own";
            }
        } catch {
            if (opened === picker) error = words.invalid;
        } finally {
            if (opened === picker) reading = false;
        }
    }
    function finishSaving(turn: number) {
        if (!allowed(turn)) return false;
        saving = false;
        return true;
    }
    async function save(edit: PictureChange) {
        if (busy || saving || reading || !allowed(generation)) return;
        const turn = ++generation;
        clearTimeout(retry);
        error = "";
        saving = true;
        const localeAtSave = language;
        try {
            const response = await saveArtifactPicture(id, version, chat, edit, localeAtSave);
            // Saved, also when Share was closed meanwhile: no card keeps the picture it had
            forgetVersionPictures();
            if (!finishSaving(turn)) return;
            result = response;
            pending = false;
            if (!("line" in edit)) changed = true;
            broken = undefined;
            onSaved();
            // A description saved leaves the person on the panel; a picture saved goes back to it
            if ("line" in edit) {
                editing = false;
                await tick();
                row?.focus();
            } else await cancel();
            if (allowed(turn) && (!response.pictures?.link || language !== localeAtSave)) void load(language, 0);
        } catch {
            if (finishSaving(turn)) error = words.failed;
        }
    }
    function keys(event: KeyboardEvent) {
        event.stopPropagation();
        if (event.key === "Escape") {
            event.preventDefault();
            void cancel();
        }
    }
    function lineKeys(event: KeyboardEvent) {
        event.stopPropagation();
        if (event.key === "Escape") {
            event.preventDefault();
            void cancelLine();
        } else if (event.key === "Enter" && !event.isComposing) {
            // One line: Enter saves it
            event.preventDefault();
            void saveLine();
        }
    }
</script>

<section
    class="share-picture ph-no-capture"
    dir={language === "ar" ? "rtl" : "ltr"}
    aria-label={picking ? words.choose : words.title}
>
    {#if picking}
        <div class="head">
            <button
                type="button"
                class="back"
                on:keydown={keys}
                bind:this={back}
                on:click={cancel}
                disabled={saving}
                aria-label={words.back}
            >
                <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true"
                    ><path stroke="currentColor" stroke-width="2" stroke-linecap="round" d="m12 4-6 6 6 6" /></svg
                >
            </button>
            <strong>{words.choose}</strong>
        </div>
        <div class="options">
            {#each [automatic, ...(pictures?.moments ?? []).map((src) => previewAddress(src))] as src, i (i)}
                {@const mode = which(i)}
                {#if src}
                    <button
                        type="button"
                        class="tile"
                        aria-label={i === 0 ? words.automatic : words.moment + " " + i}
                        aria-pressed={selected === mode}
                        disabled={saving || reading}
                        on:keydown={keys}
                        on:click={() => {
                            error = "";
                            selected = mode;
                        }}
                    >
                        <img {src} width="740" height="444" alt="" draggable="false" referrerpolicy="no-referrer" />
                    </button>
                {/if}
            {/each}
            <button
                type="button"
                class="tile own"
                on:keydown={keys}
                on:click={() => uploader.click()}
                aria-pressed={selected === "own"}
                disabled={saving || reading}
                aria-label={words.own}
            >
                {#if custom || (pictures?.choice === "own" && image)}
                    <img
                        src={custom ?? image}
                        width="740"
                        height="444"
                        alt=""
                        draggable="false"
                        referrerpolicy="no-referrer"
                    />
                {:else}
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true"
                        ><path
                            d="M12 16V3m-6 6 6-6 6 6M4 15v5h16v-5"
                            stroke="currentColor"
                            stroke-width="1.7"
                            stroke-linejoin="round"
                            stroke-linecap="round"
                        /></svg
                    >
                    {words.own}
                {/if}
            </button>
            <input
                type="file"
                hidden
                bind:this={uploader}
                accept="image/png,image/jpeg,image/webp"
                on:change={upload}
            />
        </div>
        {#if selected !== "auto" || (pictures?.choice && pictures.choice !== "auto")}
            <button
                type="button"
                on:keydown={keys}
                class="reset"
                disabled={reading || saving}
                on:click={() => {
                    error = "";
                    selected = "auto";
                }}>{words.reset}</button
            >
        {/if}
        <button
            type="button"
            class="done"
            data-testid="savePicture"
            on:keydown={keys}
            disabled={busy || saving || reading}
            on:click={() => save({ choice: selected, ...(selected === "own" && custom ? { image: custom } : {}) })}
            >{saving ? words.saving : words.done}</button
        >
    {:else}
        <div class="card">
            <div class="frame">
                {#if image && image !== broken}
                    <img
                        src={image}
                        width="1200"
                        height="630"
                        alt=""
                        draggable="false"
                        referrerpolicy="no-referrer"
                        on:error={() => (broken = image)}
                    />
                {:else}
                    <span>{pending ? words.preparing : words.unavailable}</span>
                {/if}
            </div>
            <div class="details">
                <div class="caption">
                    <strong dir="auto">{result?.title ?? title}</strong>
                    {#if result?.credit || credit}<small dir="auto">{result?.credit || credit}</small>{/if}
                </div>
                {#if !forDiscover && !still && pictures?.choice}
                    <button
                        type="button"
                        class="change"
                        disabled={busy}
                        bind:this={change}
                        data-testid="changePicture"
                        aria-label={words.changeCover}
                        on:click={choose}
                    >
                        <IconPhotoEdit font-size="17" />
                        {words.change}
                    </button>
                {/if}
            </div>
            {#if describable}
                <div class="about">
                    {#if editing}
                        <form on:submit|preventDefault={saveLine}>
                            <textarea
                                rows="2"
                                dir="auto"
                                maxlength="4096"
                                bind:value={line}
                                bind:this={field}
                                aria-label={words.line}
                                aria-invalid={count > 80}
                                on:keydown={lineKeys}
                                disabled={saving}
                            />
                            <div class="edit">
                                <span class="count" class:bad={count > 80}
                                    >{words.of
                                        .replace("{count}", count.toLocaleString($locale))
                                        .replace("{max}", (80).toLocaleString($locale))}</span
                                >
                                <button type="button" class="pill" on:click={cancelLine} disabled={saving}
                                    >{words.cancel}</button
                                >
                                <button type="submit" class="pill save" disabled={saving || busy || count > 80}
                                    >{saving ? words.saving : words.save}</button
                                >
                            </div>
                        </form>
                    {:else}
                        <button
                            type="button"
                            class="row"
                            data-testid="editDescription"
                            bind:this={row}
                            disabled={busy || saving}
                            on:click={edit}
                        >
                            <span dir="auto" class:empty={!result?.line}>{result?.line || words.line}</span>
                            {#if result?.line}<span class="sr">{words.editLine}</span>{/if}
                            <IconPencil font-size="17" />
                        </button>
                        {#if suggestion}
                            <div class="suggestion" data-testid="descriptionSuggestion">
                                <span class="offer">
                                    <small>{words.suggests.replace("{name}", () => makerName)}</small>
                                    <span dir="auto">{suggestion}</span>
                                </span>
                                <button
                                    type="button"
                                    class="pill"
                                    data-testid="useSuggestion"
                                    disabled={busy || saving}
                                    on:click={() => save({ line: suggestion })}>{words.use}</button
                                >
                            </div>
                        {/if}
                    {/if}
                </div>
            {/if}
        </div>
        {#if changed}<small role="status">{words.previous}</small>{/if}
    {/if}
    {#if error}<small class="bad" role="alert">{error}</small>{/if}
</section>

<style>
    section {
        color: #fff;
        font: 13px/1.4 Inter, system-ui, sans-serif;
        display: grid;
        gap: 8px;
        min-width: 0;
        flex: none;
    }
    strong {
        font-size: 16px;
        font-weight: 600;
        overflow-wrap: anywhere;
    }
    small,
    .frame {
        color: #d0cbdc;
        font-size: 12px;
    }
    .frame,
    .tile {
        display: flex;
        position: relative;
        background: #ffffff09;
        overflow: hidden;
        align-items: center;
        justify-content: center;
    }
    .frame {
        height: 172px;
    }
    .card {
        /* The picture runs to the card's edges; a page-wide .card rule pads it otherwise */
        padding: 0;
        background: #ffffff09;
        border: 1px solid #ffffff20;
        overflow: hidden;
        border-radius: 14px;
    }
    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        position: absolute;
        inset: 0;
        pointer-events: none;
    }
    .details,
    .edit,
    .head,
    button {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .details {
        padding: 10px 12px;
    }
    /* A title or name in another script stays on the reading side of the panel */
    section[dir="rtl"] .caption > * {
        text-align: right;
    }
    .caption {
        display: grid;
        min-width: 0;
        flex: 1;
        gap: 2px;
    }
    button {
        background: transparent;
        border: 0;
        color: inherit;
        font: inherit;
        cursor: pointer;
        padding: 7px 9px;
        justify-content: center;
    }
    button:focus-visible,
    textarea:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    button:disabled {
        opacity: 0.55;
        cursor: default;
    }
    .change {
        flex: none;
        min-height: 38px;
        padding: 0 16px;
        border-radius: 999px;
        background: #ffffff14;
        border: 1px solid #ffffff2b;
        font-weight: 600;
        font-size: 14px;
        white-space: nowrap;
    }
    .caption small {
        font-size: 14px;
    }
    .reset:hover {
        text-decoration: underline;
    }
    .about {
        border-top: 1px solid #ffffff1c;
    }
    .row {
        box-sizing: border-box;
        width: 100%;
        min-height: 46px;
        padding: 10px 12px;
        justify-content: space-between;
        gap: 12px;
        text-align: start;
        font-size: 14px;
    }
    .row > span:first-child,
    .offer {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .row :global(svg) {
        flex: none;
        color: #d0cbdc;
    }
    .empty {
        color: #c1bbcf;
    }
    section[dir="rtl"] .row > span,
    section[dir="rtl"] .offer > * {
        text-align: right;
    }
    .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
    }
    form {
        padding: 10px 12px;
        display: grid;
        gap: 10px;
    }
    textarea {
        box-sizing: border-box;
        width: 100%;
        margin: 0;
        padding: 10px 12px;
        color: white;
        background: #181524;
        border: 1px solid #a782ff;
        border-radius: 12px;
        font: inherit;
        font-size: 14px;
        resize: none;
    }
    .edit {
        justify-content: flex-end;
        font-size: 12px;
    }
    .count {
        margin-inline-end: auto;
        color: #c1bbcf;
    }
    .count.bad {
        color: #ffb6b6;
    }
    .pill {
        flex: none;
        min-height: 36px;
        padding: 0 16px;
        border-radius: 999px;
        background: #ffffff14;
        border: 1px solid #ffffff2b;
        font-weight: 600;
        font-size: 13px;
    }
    .pill.save {
        background: linear-gradient(95deg, #8629fc, #4156f6);
        border-color: transparent;
    }
    .suggestion {
        display: flex;
        align-items: center;
        gap: 10px;
        margin: 0 8px 8px;
        padding: 9px 11px;
        border-radius: 12px;
        background: #7642ea2e;
        border: 1px solid #a782ff55;
        font-size: 14px;
    }
    .offer {
        display: grid;
    }
    .bad {
        color: #ffb6b6;
    }
    .options {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 10px;
        padding: 4px;
    }
    .tile {
        aspect-ratio: 5/3;
        border-radius: 12px;
        border: 1px solid #ffffff28;
        padding: 0;
        flex-direction: column;
    }
    .tile[aria-pressed="true"] {
        outline: 2px solid #a782ff;
        outline-offset: 1px;
    }
    .tile[aria-pressed="true"]::after {
        position: absolute;
        content: "✓";
        background: #7642ea;
        color: white;
        border-radius: 50%;
        width: 22px;
        height: 22px;
        inset-block-start: 6px;
        inset-inline-end: 6px;
        font-weight: 700;
    }
    .own {
        border-style: dashed;
    }
    .done {
        background: linear-gradient(95deg, #8629fc, #4156f6);
        border-radius: 14px;
        min-height: 44px;
        font-weight: bold;
    }
    [dir="rtl"] .back svg {
        transform: scaleX(-1);
    }
</style>
