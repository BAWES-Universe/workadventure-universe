<script lang="ts">
    import LL, { locale } from "../../../../i18n/i18n-svelte";
    import type { TemplateNeed, TemplatePreview } from "./Template";

    export let preview: TemplatePreview;
    export let missing: TemplateNeed[];
    export let ready: boolean;
    export let back: () => void;

    $: ar = $locale.startsWith("ar");
    $: t = $LL.chat.brick.templates;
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
            <b>{ar ? "بريك" : "Brick"}</b>
            {#if first}<span>{first}</span>{/if}
        </div>
        <div>
            <h2 id="template-sheet-title"><bdi>{preview.name}</bdi></h2>
            <small
                >{#if preview.makerName}{ar ? "من" : "By"} <bdi>{preview.makerName}</bdi> · {/if}{ar
                    ? "قالب «بريك»"
                    : "Brick template"}</small
            >
        </div>
    </header>
    {#if first}
        <p><strong>{t.firstThing()}</strong><bdi>{first}</bdi></p>
    {/if}
    {#if missing.length || preview.setupRequired}
        <p data-testid="templateSetup">
            <strong>{ar ? "يحتاج" : "Needs"}</strong>
            {#if apps}{ar
                    ? "تطبيقات تربطها عند إنشاء «البريك»."
                    : "Apps. You connect them when you create the Brick."}{/if}
            {#if computer}{t.needsComputer()}{/if}
            {#if !missing.length}{t.setupRequired()}{/if}
        </p>
    {/if}
    <p>
        <strong>{ar ? "يعمل على" : "Runs on"}</strong>{ar
            ? "ذكائك الاصطناعي، مثل باقي «بريكاتك»."
            : "Your AI, like your other Bricks."}
    </p>
    {#if preview.routines.length}
        <p>
            <strong>{ar ? "المهام الدورية" : "Routines"}</strong>{ar
                ? "متوقفة حتى تشغّلها."
                : "Off until you turn them on."}
        </p>
    {/if}
    <small>{ar ? "«بريك» باسمك. غيّر ما تشاء بعد ذلك." : "Your Brick, your name. Change anything after."}</small>
    <footer>
        <button type="button" on:click={back} use:focusBack data-testid="templateCancel">{ar ? "رجوع" : "Back"}</button>
        <button type="submit" disabled={!ready} data-testid="templateCreate">{ar ? "أنشئ «بريك»" : t.create()}</button>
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
    button[type="submit"] {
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
