<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";

    /**
     * Two whole numbers the owner types and saves together (item 73): the replies all visitors may get and in how many
     * hours, or the space their files may take. Nothing is filled in for them: the fields show only what was saved before.
     */
    export let hint: string;
    export let first: { label: string; unit: string; testId: string; value: number | null };
    export let second: { label: string; unit: string; testId: string; value: number | null };
    export let busy: boolean;
    export let onSave: (first: string, second: string) => void;
    export let onCancel: () => void;

    let one = String(first.value ?? "");
    let two = String(second.value ?? "");
</script>

<form class="bw-editor" novalidate on:submit|preventDefault={() => onSave(one, two)}>
    <p class="bw-hint">{hint}</p>
    <div class="bw-acts">
        <input
            class="bw-num"
            type="number"
            min="1"
            data-testid={first.testId}
            aria-label={first.label}
            value={one}
            readonly={busy}
            on:input={(e) => (one = e.currentTarget.value)}
        />
        {first.unit}
        <input
            class="bw-num"
            type="number"
            min="1"
            data-testid={second.testId}
            aria-label={second.label}
            value={two}
            readonly={busy}
            on:input={(e) => (two = e.currentTarget.value)}
        />
        {second.unit}
    </div>
    <div class="bw-acts">
        <button type="submit" class="bw-small go" data-testid="websiteSave" disabled={busy}
            >{$LL.chat.brick.website.save()}</button
        >
        <button type="button" class="bw-small" on:click={onCancel}>{$LL.chat.brick.website.cancel()}</button>
    </div>
</form>
