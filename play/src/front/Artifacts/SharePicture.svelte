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

    // The caller keys this view to the version that a link actually opens.
    export let id: string;
    export let version: number;
    export let title: string;
    export let chat: ArtifactChat | undefined;
    export let picking = false;
    export let onSaved: () => void;
    export let busy = false;
    export let onClose: (() => void) | undefined = undefined;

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
    let field: HTMLInputElement;
    let change: HTMLButtonElement;
    let back: HTMLButtonElement;

    $: words = sharePictureWords($locale);
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: pictures = result?.pictures;
    $: image = previewAddress(pictures?.link ?? pictures?.card ?? result?.picture);
    $: automatic = previewAddress(pictures?.automatic ?? (pictures?.choice === "auto" ? pictures.card : null));
    $: count = characters(line.trim().replace(/\s+/g, " "));
    $: void load(language, 0);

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
        editing = false;
    }
    async function edit() {
        error = "";
        line = result?.line ?? "";
        editing = true;
        await tick();
        field?.focus();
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
            changed = true;
            broken = undefined;
            onSaved();
            await cancel();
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
        {#if onClose}
            <div class="head share-head">
                <strong>{words.share} <bdi>{result?.title ?? title}</bdi></strong>
                <button type="button" disabled={saving} on:click={onClose} aria-label={words.close}>
                    <svg viewBox="0 0 20 20" width="18" height="18" fill="none" aria-hidden="true"
                        ><path
                            d="M4 4L16 16M4 16L16 4"
                            stroke="currentColor"
                            stroke-width="1.7"
                            stroke-linecap="round"
                        /></svg
                    >
                </button>
            </div>
        {/if}
        <small>{words.title}</small>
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
                    {#if editing}
                        <form on:submit|preventDefault={() => save({ line: line.trim() || null })}>
                            <input
                                dir="auto"
                                type="text"
                                maxlength="4096"
                                bind:value={line}
                                bind:this={field}
                                aria-label={words.line}
                                aria-invalid={count > 80}
                                on:keydown={keys}
                                disabled={saving}
                            />
                            <div class="edit">
                                {#if count >= 60}<span class:bad={count > 80} dir="ltr">{count}/80</span>{/if}
                                <button type="button" on:click={cancel} disabled={saving}>{words.cancel}</button>
                                <button type="submit" disabled={saving || busy || count > 80}
                                    >{saving ? words.saving : words.done}</button
                                >
                            </div>
                        </form>
                    {:else if pictures?.choice}
                        <button
                            type="button"
                            class="line"
                            data-testid="editPictureLine"
                            dir="auto"
                            disabled={busy}
                            on:click={edit}>{result?.line || words.line}</button
                        >
                    {:else if result?.line}
                        <span dir="auto">{result.line}</span>
                    {/if}
                    {#if result?.credit}<small dir="auto">{result.credit}</small>{/if}
                </div>
                {#if !editing && pictures?.choice}
                    <button
                        type="button"
                        class="change"
                        disabled={busy}
                        bind:this={change}
                        data-testid="changePicture"
                        on:click={choose}
                    >
                        <svg
                            viewBox="0 0 20 20"
                            width="16"
                            height="16"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="1.4"
                            aria-hidden="true"
                            ><rect x="2" y="3" width="16" height="14" rx="3" /><path d="m3 14 4-4 3 3 3-4 5 5" /><circle
                                cx="7"
                                cy="7"
                                r="1"
                            /></svg
                        >
                        {words.change}
                    </button>
                {/if}
            </div>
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
        margin: 5px 3px 10px;
    }
    strong {
        font-size: 15px;
        overflow-wrap: anywhere;
    }
    small,
    .line,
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
        aspect-ratio: 1200/630;
    }
    .card {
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
    .share-head {
        justify-content: space-between;
        padding-bottom: 8px;
        border-bottom: 1px solid #ffffff20;
    }
    .share-head strong {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .share-head button {
        border-radius: 50%;
        background: #ffffff12;
        width: 38px;
        height: 38px;
        flex: none;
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
    input:focus-visible {
        outline: 2px solid #c4b5fd;
        outline-offset: 2px;
    }
    button:disabled {
        opacity: 0.55;
        cursor: default;
    }
    .change {
        border-radius: 999px;
        background: #ffffff12;
        border: 1px solid #ffffff2a;
    }
    .line {
        padding: 2px 0;
        justify-content: start;
        text-align: start;
        overflow-wrap: anywhere;
        display: block;
    }
    .line:hover,
    .reset:hover {
        text-decoration: underline;
    }
    input[type="text"] {
        box-sizing: border-box;
        width: 100%;
        padding: 8px;
        color: white;
        background: #181524;
        border: 1px solid #ffffff40;
        border-radius: 8px;
        font: inherit;
    }
    .edit {
        justify-content: flex-end;
        font-size: 12px;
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
