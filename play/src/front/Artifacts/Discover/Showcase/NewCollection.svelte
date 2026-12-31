<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { showcaseWords } from "../../../../i18n/showcase";
    import Sheet from "../Saved/Sheet.svelte";
    import type { ShowcaseAudience } from "./api";
    import { IconCheck, IconLock, IconWorld } from "@wa-icons";

    export let create: (title: string, intro: string, audience: ShowcaseAudience) => void;
    export let universe: string;
    export let privateUniverse = false;
    export let busy = false;
    export let error: string | undefined = undefined;
    export let close: () => void;

    $: w = savedWords($locale);
    $: sw = showcaseWords($locale);
    let title = "";
    let intro = "";
    // Chosen once: a collection never changes who it is for
    let audience: ShowcaseAudience = privateUniverse ? "members" : "anyone";
    $: choices = [
        { value: "members", icon: IconLock, name: sw.onlyMembers, about: sw.peopleIn },
        {
            value: "anyone",
            icon: IconWorld,
            name: sw.anyoneCanOpen,
            about: privateUniverse ? sw.ownLinkHidden : sw.ownLink,
        },
    ] as const;
    function submit() {
        if (!busy && title.trim()) create(title.trim(), intro.trim(), audience);
    }
</script>

<Sheet label={w.newCollection} {close}>
    <form class="stack" on:submit|preventDefault={submit}>
        <h2>{w.newCollection}</h2>
        <label>{sw.collectionName}<input required maxlength="120" bind:value={title} dir="auto" /></label>
        <label>{sw.collectionAbout}<textarea rows="2" maxlength="280" bind:value={intro} dir="auto" /></label>
        <fieldset>
            <legend>{sw.whoCanSee}</legend>
            {#each choices as choice (choice.value)}
                <label class="choice" class:chosen={audience === choice.value} data-testid={"audience-" + choice.value}>
                    <input type="radio" name="audience" value={choice.value} bind:group={audience} />
                    <svelte:component this={choice.icon} font-size="22" />
                    <span class="words"
                        ><strong>{choice.name}</strong><small
                            >{choice.about.replace("{universe}", () => universe)}</small
                        ></span
                    >
                    <span class="check"
                        >{#if audience === choice.value}<IconCheck font-size="20" />{/if}</span
                    >
                </label>
            {/each}
        </fieldset>
        {#if error}<p role="alert">{error}</p>{/if}
        <button type="submit" class="pill primary" data-testid="showcaseCreate" disabled={busy || !title.trim()}
            >{w.create}</button
        >
    </form>
</Sheet>

<style>
    h2 {
        margin: 0;
    }
    textarea {
        resize: vertical;
    }
    .primary {
        min-height: 48px;
    }
    fieldset {
        display: grid;
        gap: 8px;
        margin: 0;
        padding: 0;
        border: 0;
        min-width: 0;
    }
    legend {
        font-weight: 650;
        padding: 0 0 8px;
    }
    .choice {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 64px;
        padding: 10px 14px;
        border: 1px solid #ffffff26;
        border-radius: 14px;
        background: #ffffff0a;
        cursor: pointer;
    }
    .choice.chosen {
        border-color: #a78bfa;
        background: #8b3dff33;
    }
    .choice:focus-within {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    /* The whole row is the radio; its own dot is not drawn */
    .choice input {
        position: absolute;
        opacity: 0;
        width: 1px;
        height: 1px;
    }
    .choice :global(svg) {
        flex: none;
    }
    .choice .words {
        display: grid;
        flex: 1;
        min-width: 0;
        text-align: start;
    }
    .choice small {
        color: #b9b3ca;
    }
    .check {
        width: 20px;
        flex: none;
    }
</style>
