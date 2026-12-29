<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { IconExternalLink, IconShieldExclamation, IconWorld } from "@wa-icons";

    /** The other website, or null when the address the page was going to is no website. */
    export let site: { name: string; address: string } | null;
    /** Whose page this is, when there is a name to show. */
    export let owner: string | undefined = undefined;
    export let back: () => void;

    // The words around the other website's name, which is kept in its own direction between them
    $: [beforeSite, afterSite] = $LL.chat.artifacts.leftOpen({ site: "\u0000" }).split("\u0000");
</script>

<!-- Shown in place of a page that tried to send its reader to another website. Nothing reloads by itself: a page that
     leaves as soon as it opens would loop. -->
<div class="left" role="alert" data-testid="artifactLeft">
    <div class="badge"><IconShieldExclamation font-size="36" /></div>
    <h2>{$LL.chat.artifacts.leftTitle()}</h2>
    {#if site}
        <p class="site" dir="ltr" data-testid="artifactLeftSite">
            <IconWorld font-size="18" /> <span>{site.name}</span>
        </p>
    {/if}
    <p class="note">{owner ? $LL.chat.artifacts.leftNotPartOf({ owner }) : $LL.chat.artifacts.leftNotPart()}</p>
    <button type="button" class="choice main" data-testid="artifactLeftBack" on:click={back}
        >{$LL.chat.artifacts.leftBack()}</button
    >
    {#if site}
        <a class="choice" href={site.address} target="_blank" rel="noopener noreferrer" data-testid="artifactLeftOpen"
            ><span>{beforeSite}<bdi dir="ltr">{site.name}</bdi>{afterSite}</span> <IconExternalLink font-size="18" /></a
        >
    {/if}
</div>

<style>
    /* `safe` keeps the top reachable when the window is shorter than the message */
    .left {
        height: 100%;
        box-sizing: border-box;
        overflow: auto;
        padding: 24px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: safe center;
        gap: 12px;
        text-align: center;
        color: #fff;
        background: radial-gradient(circle at 50% 35%, #2a1d47 0%, #15121f 70%);
    }
    .badge {
        flex: none;
        display: grid;
        place-items: center;
        width: 72px;
        height: 72px;
        border-radius: 999px;
        background: rgba(251, 191, 36, 0.14);
        color: #fbbf24;
    }
    h2 {
        margin: 8px 0 0;
        max-width: 22ch;
        font-family: "Space Grotesk", "Inter", system-ui, sans-serif;
        font-size: 22px;
        line-height: 1.25;
        font-weight: 700;
        text-wrap: balance;
        /* The game sets its headings in capitals; this one reads as a sentence, as approved */
        text-transform: none;
    }
    .site {
        display: inline-flex;
        align-items: center;
        gap: 10px;
        max-width: 100%;
        box-sizing: border-box;
        margin: 0;
        padding: 10px 18px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 12px;
        background: rgba(255, 255, 255, 0.06);
        font-size: 15px;
        font-weight: 700;
    }
    .site :global(svg) {
        flex: none;
        color: #b9a6ff;
    }
    /* A long name wraps: cut off, its end (the part that says whose it is) would be the part not seen */
    .site span {
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .note {
        margin: 0 0 8px;
        max-width: 34ch;
        font-size: 14px;
        line-height: 1.6;
        color: rgba(255, 255, 255, 0.7);
    }
    .choice {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        width: 100%;
        max-width: 320px;
        min-height: 48px;
        box-sizing: border-box;
        padding: 10px 18px;
        text-align: center;
        line-height: 1.35;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.06);
        font: inherit;
        font-weight: 700;
        color: #fff;
        text-decoration: none;
        cursor: pointer;
    }
    /* The name wraps rather than being cut: its end says whose it is */
    .choice span {
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .choice :global(svg) {
        flex: none;
    }
    .choice.main {
        border-color: transparent;
        background: linear-gradient(90deg, #8629fc, #4156f6);
        box-shadow: 0 8px 24px -8px rgba(134, 41, 252, 0.7);
    }
    .choice:focus-visible {
        outline: 2px solid #fff;
        outline-offset: 2px;
    }
</style>
