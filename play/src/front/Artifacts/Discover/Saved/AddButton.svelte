<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import type { ArtifactChat } from "../../ArtifactApi";
    import { signIn } from "../target";
    import { has, itemCount, listCollections, refusal, toggleEntry, type Collection, type Versioned } from "./api";
    import CollectionForm from "./CollectionForm.svelte";
    import "./saved.css";

    export let item: Versioned;
    export let chat: ArtifactChat | undefined = undefined;
    $: w = savedWords($locale);
    let open = false;
    let editing = false;
    let mine: Collection[] | undefined;
    let busy = false;
    let error: "failed" | ReturnType<typeof refusal> | undefined;
    let signedIn = false;

    function show(dialog: HTMLDialogElement) {
        if (dialog.showModal) dialog.showModal();
        else dialog.open = true;
        // The floating window behind closes its front item on Escape
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape") event.stopPropagation();
        };
        dialog.addEventListener("keydown", escape);
        return {
            destroy: () => {
                dialog.removeEventListener("keydown", escape);
                dialog.close?.();
            },
        };
    }
    async function load() {
        signedIn = localUserStore.isLogged();
        open = true;
        editing = false;
        error = undefined;
        mine = undefined;
        if (!signedIn) return;
        busy = true;
        try {
            mine = await listCollections("mine");
        } catch {
            error = "failed";
        } finally {
            busy = false;
        }
    }
    async function toggle(collection: Collection) {
        if (busy) return;
        busy = true;
        error = undefined;
        try {
            const result = await toggleEntry(collection, item, chat);
            mine = mine?.map((c) => (c.id === result.id ? result : c));
        } catch (reason) {
            error = refusal(reason);
        } finally {
            // eslint-disable-next-line require-atomic-updates -- The picker blocks further changes until this call returns.
            busy = false;
        }
    }
    function created(collection: Collection) {
        mine = [collection, ...(mine ?? [])];
        editing = false;
        void toggle(collection);
    }
</script>

<button type="button" class="add" aria-label={w.add} title={w.add} data-testid="collectionAdd" on:click={load}>
    <span aria-hidden="true">＋</span>{w.add}
</button>
{#if open}
    <dialog
        class="saved-gallery ph-no-capture"
        dir={$locale.startsWith("ar") ? "rtl" : "ltr"}
        use:show
        aria-label={w.add}
        on:cancel|preventDefault={() => {
            if (!busy) open = false;
        }}
    >
        <div class="stack">
            <h3>{w.addTitle}</h3>
            {#if !signedIn}
                <button type="button" on:click={signIn}>{w.signIn}</button>
            {:else if mine}
                {#each mine as collection (collection.id)}
                    <button
                        type="button"
                        class="row choice"
                        aria-pressed={has(collection, item)}
                        disabled={busy || editing}
                        on:click={() => toggle(collection)}
                    >
                        <span class="check" aria-hidden="true">{has(collection, item) ? "✓" : ""}</span>
                        <span>
                            <bdi>{collection.title}</bdi>
                            <small>
                                {#if collection.state === "public"}
                                    {w.publicNote}
                                {:else}
                                    {w[collection.state]} · {itemCount(collection, $locale)}
                                {/if}
                            </small>
                        </span>
                    </button>
                {/each}
                {#if editing}
                    <CollectionForm saved={created} close={() => (editing = false)} />
                {:else}
                    <button type="button" class="row" disabled={busy} on:click={() => (editing = true)}
                        ><span class="check new" aria-hidden="true">＋</span>{w.newCollection}</button
                    >
                {/if}
                <small>{w.privateNote}</small>
            {:else if !error}
                <progress aria-label={w.yourCollections} />
            {/if}
            {#if error}
                <p role="alert">{w[error]}</p>
                {#if !mine}<button type="button" on:click={load}>{w.retry}</button>{/if}
            {/if}
            <button type="button" class="primary" disabled={busy} on:click={() => (open = false)}>{w.done}</button>
        </div>
    </dialog>
{/if}

<style>
    button.add {
        display: inline-flex;
        align-items: center;
        justify-content: flex-start;
        gap: 6px;
        min-height: 42px;
        font: inherit;
        font-size: 13px;
        text-align: start;
        background: none;
        border: 0;
        color: #f4f0ff;
        padding: 6px 8px;
        margin: 0;
        cursor: pointer;
    }
    button.add span {
        font-size: 19px;
        line-height: 1;
    }
    button.add:hover {
        background: #ffffff12;
        border-radius: 12px;
    }
    dialog {
        padding: 14px;
        background: #1d1a2c;
        border: 1px solid #ffffff25;
        border-radius: 20px;
        width: min(calc(100% - 24px), 425px);
        margin: auto;
        max-height: 85dvh;
        overflow: auto;
    }
    dialog::backdrop {
        background: #0705109c;
    }
    dialog h3 {
        text-transform: uppercase;
        color: var(--mute);
        font-size: 12px;
    }
    dialog .primary {
        border-radius: 24px;
    }
    .check.new {
        border-style: dashed;
    }
    .choice[aria-pressed="true"] {
        background: #773de92a;
        border-color: #a38af9;
    }
    .check {
        height: 22px;
        width: 22px;
        border: 1px solid #ffffff60;
        border-radius: 7px;
        display: grid;
        place-items: center;
        flex: none;
    }
    .choice[aria-pressed="true"] .check {
        background: #8c5df4;
        border: none;
    }
</style>
