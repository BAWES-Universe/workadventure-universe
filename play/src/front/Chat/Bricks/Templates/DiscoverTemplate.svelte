<script lang="ts">
    import { discoverWords } from "../../../../i18n/discover";
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import type { TemplateNeed, TemplatePreview } from "./Template";

    export let preview: Pick<TemplatePreview, "name" | "instructions" | "firstThing" | "setupRequired" | "routines">;
    /** The credit as it is said here: a maker without a public name is already in the person's words. */
    export let maker: string;
    export let missing: TemplateNeed[];
    export let ready: boolean;
    export let back: () => void;
    /** A guest who tapped Create: the button asks them to sign in. */
    export let signIn: (() => void) | undefined = undefined;

    // The instructions come along to the new Brick, so they can be read before it is made
    let reading = false;

    $: ar = $locale.startsWith("ar");
    $: t = $LL.chat.brick.templates;
    $: words = discoverWords($locale);
    $: by = words.templateBy.split("{name}");
    $: apps = missing.some((need) => need.kind === "app");
    $: computer = missing.some((need) => need.kind === "computer");
    $: first = preview.firstThing ? (ar ? "«" + preview.firstThing + "»" : "“" + preview.firstThing + "”") : "";
    // The loading sheet's close button had focus. Back takes its place when the preview arrives.
    function focusBack(button: HTMLButtonElement) {
        button.focus({ preventScroll: true });
    }
</script>

<div class="preview ph-no-capture" dir={ar ? "rtl" : "ltr"} data-testid="discoverTemplate">
    <header>
        <div class="tile" aria-hidden="true">
            <b>{words.brick}</b>
            {#if first}<span>{first}</span>{/if}
        </div>
        <div>
            <h2 id="template-sheet-title"><bdi>{preview.name}</bdi></h2>
            <small
                >{#if maker}{by[0]}<bdi>{maker}</bdi>{by[1] ?? ""} · {/if}{words.brick_template}</small
            >
        </div>
    </header>
    {#if first}
        <p><strong>{t.firstThing()}</strong><bdi>{first}</bdi></p>
    {/if}
    {#if missing.length || preview.setupRequired}
        <p data-testid="templateSetup">
            <strong>{words.needs}</strong>
            {#if apps}{words.needsApps}{/if}
            {#if computer}{t.needsComputer()}{/if}
            {#if !missing.length}{t.setupRequired()}{/if}
        </p>
    {/if}
    <p>
        <strong>{words.runsOn}</strong>{words.runsOnAi}
    </p>
    {#if preview.routines.length}
        <p>
            <strong>{words.routines}</strong>{words.routinesOff}
        </p>
    {/if}
    {#if preview.instructions}
        <button
            type="button"
            class="read"
            aria-expanded={reading}
            data-testid="templateReadInstructions"
            on:click={() => (reading = !reading)}>{words.readInstructions}</button
        >
        {#if reading}
            <p class="instructions" dir="auto" data-testid="templateInstructions">{preview.instructions}</p>
        {/if}
    {/if}
    <small>{words.yourBrick}</small>
    <footer>
        <button type="button" on:click={back} use:focusBack data-testid="templateCancel">{words.back}</button>
        {#if signIn}
            <button type="button" class="go" on:click={signIn} data-testid="templateSignIn">{words.signIn}</button>
        {:else}
            <button type="submit" class="go" disabled={!ready} data-testid="templateCreate">{words.createBrick}</button>
        {/if}
    </footer>
</div>

<style>
    .preview {
        display: grid;
        gap: 10px;
        color: white;
        font: 14px/1.3 Inter, system-ui, sans-serif;
        overflow-wrap: anywhere;
    }
    header,
    footer {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    h2 {
        margin: 0 0 3px;
        font: 700 18px/1.2 Inter, system-ui, sans-serif;
        text-transform: none;
    }
    small {
        font-size: 13px;
        color: #c2bed0;
    }
    .tile {
        display: flex;
        flex: none;
        flex-direction: column;
        justify-content: space-between;
        width: min(110px, 34%);
        aspect-ratio: 1.45;
        padding: 7px;
        box-sizing: border-box;
        border-radius: 12px;
        background: linear-gradient(130deg, #451767, #33084b);
    }
    b,
    .tile span {
        background: #10021899;
        font-size: 10px;
        padding: 2px 6px;
        border-radius: 8px;
    }
    .tile span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    b {
        align-self: start;
        text-transform: uppercase;
    }
    p {
        margin: 0;
        background: #ffffff0a;
        border: 1px solid #ffffff14;
        padding: 7px 10px;
        border-radius: 12px;
    }
    strong {
        display: block;
        font-size: 11px;
        color: #aaa6b9;
        text-transform: uppercase;
        letter-spacing: 0.04em;
    }
    button {
        flex: 1;
        margin: 0;
        padding: 6px;
        min-height: 40px;
        color: white;
        border: 1px solid #ffffff24;
        border-radius: 24px;
        background: #ffffff12;
        font-weight: 600;
        cursor: pointer;
    }
    button.read {
        justify-self: start;
        padding: 0 10px;
        color: #cdb9ff;
        border: 0;
        background: none;
        text-decoration: underline;
    }
    .instructions {
        max-height: 30vh;
        overflow-y: auto;
        white-space: pre-wrap;
    }
    button.go {
        background: linear-gradient(135deg, #8629fc, #4156f6);
    }
    button:disabled {
        opacity: 0.55;
        cursor: default;
    }
    button:focus-visible {
        outline: 2px solid #cdb9ff;
        outline-offset: 2px;
    }
</style>
