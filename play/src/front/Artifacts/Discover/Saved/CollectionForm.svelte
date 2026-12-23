<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { collectionRequest, refusal, type Collection } from "./api";

    export let current: Collection | undefined = undefined;
    export let saved: (result: Collection) => void;
    export let close: () => void;

    $: w = savedWords($locale);
    let title = current?.title ?? "";
    let intro = current?.intro ?? "";
    let saving = false;
    let failed: ReturnType<typeof refusal> | undefined;

    async function submit() {
        if (saving || !title.trim()) return;
        saving = true;
        failed = undefined;
        try {
            const fields = { title: title.trim(), intro: intro.trim() };
            saved(
                await collectionRequest(
                    current ? { action: "rename", id: current.id, ...fields } : { action: "create", ...fields }
                )
            );
        } catch (reason) {
            failed = refusal(reason);
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second submit returns while the form is saving.
            saving = false;
        }
    }
</script>

<form class="stack box" on:submit|preventDefault={submit}>
    <label>{w.title}<input required maxlength="120" bind:value={title} dir="auto" /></label>
    <label>{w.intro}<input bind:value={intro} maxlength="280" dir="auto" /></label>
    {#if failed}<p role="alert">{w[failed]}</p>{/if}
    <div class="buttons">
        <button type="button" disabled={saving} on:click={close}>{w.cancel}</button>
        <button type="submit" class="primary" disabled={saving || !title.trim()}>{current ? w.save : w.create}</button>
    </div>
</form>
