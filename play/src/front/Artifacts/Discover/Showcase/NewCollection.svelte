<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import Sheet from "../Saved/Sheet.svelte";

    export let create: (title: string, intro: string) => void;
    export let busy = false;
    export let error: string | undefined = undefined;
    export let close: () => void;

    $: w = savedWords($locale);
    let title = "";
    let intro = "";
    function submit() {
        if (!busy && title.trim()) create(title.trim(), intro.trim());
    }
</script>

<Sheet label={w.newCollection} {close}>
    <form class="stack" on:submit|preventDefault={submit}>
        <h2>{w.newCollection}</h2>
        <label>{w.title}<input required maxlength="120" bind:value={title} dir="auto" /></label>
        <label>{w.intro}<textarea rows="2" maxlength="280" bind:value={intro} dir="auto" /></label>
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
</style>
