<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import Cover from "../Cover.svelte";
    import { discoverWords } from "../../../../i18n/discover";
    import { openCard } from "../target";
    import {
        asCard,
        collectionRequest,
        deleteCollection,
        itemCount,
        listCollections,
        move,
        refusal,
        sameReview,
        versions,
        type Collection,
        type Entry,
        type Reviewed,
    } from "./api";
    import ShareAddress from "./ShareAddress.svelte";
    import CollectionForm from "./CollectionForm.svelte";
    import { requestedMaker } from "./navigation";
    import { holdPlace } from "./focus";

    export let id: string;
    export let owner: boolean;
    export let close: () => void;
    let collection: Collection | undefined;
    let mode: "read" | "edit" | "delete" = "read";
    let busy = false;
    let page: HTMLElement;
    export let reviewed: Reviewed | undefined;
    export let review: (entry: Entry) => void;
    export let forget: () => void;
    let error: "failed" | "unavailable" | "reviewAgain" | ReturnType<typeof refusal> | undefined;
    $: w = savedWords($locale);

    function accept(result: Collection) {
        collection = result;
        mode = "read";
        error = undefined;
    }

    async function load() {
        busy = true;
        error = undefined;
        try {
            // The public get intentionally drops replacements, even for an
            // owner. Only the private read can show the review action.
            const result = owner
                ? (await listCollections("mine")).find((c) => c.id === id)
                : await collectionRequest({ action: "get", id });
            if (!result || (!owner && result.state !== "public")) throw new Error("Unavailable");
            accept(result);
        } catch {
            collection = undefined;
            error = "failed";
        } finally {
            busy = false;
        }
    }
    void load();

    async function change(task: Promise<Collection> | undefined) {
        if (!task) return;
        const keepPlace = holdPlace(page);
        busy = true;
        error = undefined;
        try {
            accept(await task);
        } catch (reason) {
            error = refusal(reason);
        } finally {
            busy = false;
            void keepPlace();
        }
    }

    async function replace(entry: Entry) {
        const keepPlace = holdPlace(page);
        busy = true;
        error = undefined;
        try {
            const { kind, subjectId, version, listingId, epoch } = entry;
            accept(
                await collectionRequest({
                    action: "replace",
                    id,
                    kind,
                    subjectId,
                    version,
                    listingId: listingId ?? undefined,
                    epoch: epoch ?? undefined,
                })
            );
        } catch (reason) {
            const why = refusal(reason);
            if (why !== "changed") {
                error = why;
                return;
            }
            // What was reviewed is not what is there any more: read the collection again and ask for a new review
            forget();
            await load();
            error ??= "reviewAgain";
        } finally {
            busy = false;
            void keepPlace();
        }
    }

    async function remove() {
        busy = true;
        try {
            await deleteCollection(id);
            close();
        } catch {
            error = "notSaved";
        } finally {
            busy = false;
        }
    }

    async function open(entry: Entry, preview = false) {
        if (entry.unavailable || busy) return;
        busy = true;
        error = undefined;
        try {
            await openCard(asCard(entry));
            if (preview) review(entry);
        } catch {
            error = "unavailable";
        } finally {
            // eslint-disable-next-line require-atomic-updates -- Open and edit actions are disabled while opening.
            busy = false;
        }
    }
</script>

<div class="stack" tabindex="-1" bind:this={page}>
    {#if error}
        <p role="alert">{w[error]}</p>
        <button type="button" disabled={busy} on:click={load}>{w.retry}</button>
    {/if}
    {#if collection}
        {@const current = collection}
        <div class="item">
            <span class="collection-cover" aria-hidden="true" />
            <div>
                <h2 dir="auto">{current.title}</h2>
                <small role="status">
                    {current.curated ? w.byTeam : w[current.state]} · {itemCount(current, $locale)}
                </small>
            </div>
        </div>
        {#if current.intro}<p class="bio" dir="auto">{current.intro}</p>{/if}
        {#if mode === "edit" && owner}
            <CollectionForm {current} saved={accept} close={() => (mode = "read")} />
        {:else if mode === "delete" && owner}
            <p>{w.confirmDelete}</p>
            <div class="buttons">
                <button type="button" disabled={busy} on:click={() => (mode = "read")}>{w.cancel}</button>
                <button type="button" class="danger" disabled={busy} on:click={remove}>{w.delete}</button>
            </div>
        {:else}
            <div class="buttons">
                <ShareAddress resource={{ collection: current }} />
                {#if owner}
                    <button type="button" disabled={busy} on:click={() => (mode = "edit")}>{w.edit}</button>
                    {#if current.state === "private"}
                        <button
                            type="button"
                            class="primary"
                            disabled={busy || !current.entries.length}
                            on:click={() => change(collectionRequest({ action: "publish", id }))}>{w.publish}</button
                        >
                    {:else}
                        <button
                            type="button"
                            disabled={busy}
                            on:click={() => change(collectionRequest({ action: "private", id }))}>{w.hide}</button
                        >
                    {/if}
                {/if}
            </div>
            {#if owner && current.state === "public"}<small class="box">{w.curator}</small>{/if}
            {#if owner && current.state === "private"}<small>{w.publicRule}</small>{/if}
            {#each current.entries as entry, i (entry.kind + entry.subjectId)}
                {@const ref = { id, kind: entry.kind, subjectId: entry.subjectId }}
                <article class="box stack" class:review={entry.reviewReplacement}>
                    <div class="item">
                        <span aria-hidden="true" class="number">{(i + 1).toLocaleString($locale)}</span>
                        {#if !entry.unavailable}
                            <span class="thumbnail" aria-hidden="true">
                                <Cover
                                    compact
                                    title={entry.title}
                                    format={entry.kind === "brick_template" ? entry.kind : entry.artifactKind ?? "page"}
                                />
                            </span>
                        {/if}
                        <div>
                            {#if entry.unavailable}<span>{w.unavailable}</span>
                            {:else}
                                <button class="opener" type="button" disabled={busy} on:click={() => open(entry)}
                                    ><bdi>{entry.title}</bdi></button
                                >
                                {#if entry.makerHandle}
                                    <button
                                        type="button"
                                        class="text-action"
                                        on:click={() => entry.makerHandle && requestedMaker.set(entry.makerHandle)}
                                        ><bdi>{entry.makerName || entry.makerHandle}</bdi></button
                                    >
                                {:else if entry.makerName}<small
                                        ><bdi
                                            >{entry.makerHandle === null
                                                ? discoverWords($locale).member
                                                : entry.makerName}</bdi
                                        ></small
                                    >{/if}
                                {#if entry.brickName}<small> · <bdi>{entry.brickName}</bdi></small>{/if}
                                {#if owner && entry.reviewReplacement}
                                    <small class="changed">
                                        {w.newVersion}{#if current.state === "checking"} · {w.checking}{/if}
                                    </small>
                                {/if}
                                {@const pair = versions(entry)}
                                {#if pair}
                                    <small class="versions"
                                        >{w.versions
                                            .replace("{saved}", pair.saved.toLocaleString($locale))
                                            .replace("{newer}", pair.newer.toLocaleString($locale))}</small
                                    >
                                {/if}
                            {/if}
                        </div>
                    </div>
                    {#if owner}
                        {#if entry.reviewReplacement}
                            {#if !entry.unavailable && sameReview(reviewed, entry)}
                                <button type="button" class="primary" disabled={busy} on:click={() => replace(entry)}
                                    >{w.accept}</button
                                >
                            {:else}
                                <button
                                    type="button"
                                    disabled={busy || entry.unavailable}
                                    on:click={() => open(entry, true)}>{w.replacement}</button
                                >
                            {/if}
                        {/if}
                        <div class="buttons">
                            <button
                                type="button"
                                disabled={busy || i === 0}
                                aria-label={w.up}
                                title={w.up}
                                on:click={() => change(move(current, i, -1))}>↑</button
                            >
                            <button
                                type="button"
                                disabled={busy || i === current.entries.length - 1}
                                aria-label={w.down}
                                title={w.down}
                                on:click={() => change(move(current, i, 1))}>↓</button
                            >
                            <button
                                type="button"
                                class="danger"
                                disabled={busy}
                                on:click={() => change(collectionRequest({ action: "remove", ...ref }))}
                                >{w.remove}</button
                            >
                        </div>
                    {/if}
                </article>
            {:else}
                {#if owner}<p>{w.empty}</p>{/if}
            {/each}
            {#if owner}
                <button type="button" class="danger" disabled={busy} on:click={() => (mode = "delete")}
                    >{w.delete}</button
                >
            {/if}
        {/if}
    {:else if busy}
        <progress aria-label={w.collections} />
    {/if}
</div>

<style>
    .item {
        position: relative;
        display: flex;
        gap: 12px;
        align-items: center;
    }
    .item .thumbnail {
        flex: 0 0 min(30%, 96px);
        min-width: 0;
    }
    .review .thumbnail {
        opacity: 0.55;
    }
    .item .changed {
        color: #ffda72;
        display: block;
    }
    .item .opener {
        display: block;
        width: 100%;
        padding: 0;
        text-align: start;
        background: none;
        border: 0;
        font-weight: 650;
        font-size: 16px;
    }
    .item .opener::before {
        position: absolute;
        inset: 0;
        content: "";
    }
    .item .text-action {
        position: relative;
    }
    .number {
        display: grid;
        place-items: center;
        color: #100e1c;
        background: white;
        border-radius: 30px;
        width: 26px;
        height: 26px;
        font-weight: 700;
        flex: none;
    }
    .versions {
        display: block;
    }
    .review {
        border: 1px dashed #e4b740;
    }
</style>
