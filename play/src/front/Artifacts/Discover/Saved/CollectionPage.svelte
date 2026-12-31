<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import Cover from "../Cover.svelte";
    import { creditLine } from "../credit";
    import { openCard } from "../target";
    import {
        asCard,
        collectionRequest,
        deleteCollection,
        itemCount,
        listCollections,
        refusal,
        sameSubject,
        type Collection,
        type Entry,
    } from "./api";
    import CollectionEdit from "./CollectionEdit.svelte";
    import Face from "./Face.svelte";
    import Mosaic from "./Mosaic.svelte";
    import ReviewSheet from "./ReviewSheet.svelte";
    import Sheet from "./Sheet.svelte";
    import ShareSheet from "./ShareSheet.svelte";
    import { holdPlace } from "./focus";
    import {
        IconAlertTriangle,
        IconChevronLeft,
        IconDots,
        IconEdit,
        IconLock,
        IconShare,
        IconTrash,
        IconWorld,
    } from "@wa-icons";

    export let id: string;
    export let owner: boolean;
    export let close: () => void;

    let collection: Collection | undefined;
    let editing = false;
    let menu = false;
    let sharing = false;
    let deleting = false;
    let reviewing: Entry | undefined;
    let busy = false;
    let page: HTMLElement;
    let actions: HTMLDivElement;
    let menuButton: HTMLButtonElement;
    let error: "failed" | "unavailable" | "reviewAgain" | ReturnType<typeof refusal> | undefined;
    $: w = savedWords($locale);
    $: by = !collection
        ? undefined
        : collection.curated
        ? w.byTeam
        : owner
        ? w.byYou
        : collection.ownerName
        ? w.byName.replace("{name}", () => collection?.ownerName ?? "")
        : w.collection;

    function accept(result: Collection) {
        collection = result;
        editing = false;
        error = undefined;
    }

    async function load() {
        busy = true;
        error = undefined;
        try {
            // The public get intentionally drops replacements, even for an
            // owner. Only the private read can show what is waiting for them.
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

    async function change(task: Parameters<typeof collectionRequest>[0]) {
        const keepPlace = holdPlace(page);
        busy = true;
        error = undefined;
        try {
            accept(await collectionRequest(task));
            reviewing = undefined;
        } catch (reason) {
            const why = refusal(reason);
            if (why === "changed" && task.action === "replace") {
                // What was looked at is not what is there any more: read it again and ask for a new look
                reviewing = undefined;
                await load();
                error ??= "reviewAgain";
            } else error = why;
        } finally {
            busy = false;
            void keepPlace();
        }
    }

    function replace({ kind, subjectId, version, listingId, epoch }: Entry) {
        void change({
            action: "replace",
            id,
            kind,
            subjectId,
            version,
            listingId: listingId ?? undefined,
            epoch: epoch ?? undefined,
        });
    }

    async function remove() {
        busy = true;
        error = undefined;
        try {
            await deleteCollection(id);
            close();
        } catch {
            error = "notSaved";
        } finally {
            busy = false;
        }
    }

    async function open(entry: Entry) {
        if (entry.unavailable || busy) return;
        busy = true;
        error = undefined;
        try {
            await openCard(asCard(entry));
        } catch {
            error = "unavailable";
        } finally {
            // eslint-disable-next-line require-atomic-updates -- Opening is switched off while it opens.
            busy = false;
        }
    }

    function press(entry: Entry) {
        error = undefined;
        if (owner && entry.reviewReplacement) reviewing = entry;
        else void open(entry);
    }

    // The entry as it is now, so a sheet left open never shows what was saved before
    $: looked = reviewing && collection?.entries.find((entry) => reviewing && sameSubject(entry, reviewing));

    function outside(event: Event) {
        if (menu && !(event.target as Element | null)?.closest?.("[data-menu]")) menu = false;
    }
    function escape(event: KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        menu = false;
        menuButton?.focus();
    }
</script>

<svelte:window on:pointerdown={outside} />

<div class="stack" tabindex="-1" bind:this={page}>
    {#if editing && collection}
        <CollectionEdit {collection} saved={accept} cancel={() => (editing = false)} />
    {:else}
        <div class="nav">
            <button type="button" class="round" data-testid="savedBack" aria-label={w.back} on:click={close}
                ><IconChevronLeft class="flip" font-size="22" /></button
            >
            <span class="where">{w.discover}</span>
            {#if owner && collection}
                <span class="menu-anchor" data-menu>
                    <button
                        type="button"
                        class="round"
                        data-testid="collectionMore"
                        aria-label={w.moreOptions}
                        aria-expanded={menu}
                        bind:this={menuButton}
                        on:click={() => (menu = !menu)}><IconDots font-size="22" /></button
                    >
                    {#if menu}
                        <!-- svelte-ignore a11y-no-static-element-interactions -->
                        <div class="menu" on:keydown={escape}>
                            {#if collection.state !== "private"}
                                <button
                                    type="button"
                                    data-testid="collectionPrivate"
                                    disabled={busy}
                                    on:click={() => {
                                        menu = false;
                                        void change({ action: "private", id });
                                    }}
                                    ><IconLock font-size="20" /><span>{w.hide}<small>{w.onlyYou}</small></span></button
                                >
                            {/if}
                            <button
                                type="button"
                                class="danger-row"
                                data-testid="collectionDelete"
                                disabled={busy}
                                on:click={() => {
                                    menu = false;
                                    deleting = true;
                                }}><IconTrash font-size="20" /><span>{w.delete}</span></button
                            >
                        </div>
                    {/if}
                </span>
            {:else}
                <span class="round-space" />
            {/if}
        </div>
        {#if error && !sharing && !reviewing && !deleting}
            <p role="alert">{w[error]}</p>
            <button type="button" disabled={busy} on:click={load}>{w.retry}</button>
        {/if}
        {#if collection}
            {@const current = collection}
            <div class="hero">
                <Mosaic entries={current.entries} />
                <div class="about">
                    <h2 dir="auto">{current.title}</h2>
                    <p class="by" data-testid="collectionBy">
                        {#if !current.curated}<Face layers={current.ownerPicture} />{/if}
                        <span><bdi>{by}</bdi> · {itemCount(current, $locale)}</span>
                    </p>
                    {#if owner}
                        <p class="state" role="status">
                            {#if current.state === "public"}<IconWorld font-size="16" />{:else}<IconLock
                                    font-size="16"
                                />{/if}
                            {w[current.state]}
                        </p>
                    {/if}
                </div>
            </div>
            {#if current.intro}<p class="bio" dir="auto">{current.intro}</p>{/if}
            <div class="actions" bind:this={actions}>
                <button
                    type="button"
                    class="pill primary"
                    data-testid="collectionShare"
                    on:click={() => {
                        error = undefined;
                        sharing = true;
                    }}><IconShare font-size="19" />{w.copy}</button
                >
                {#if owner}
                    <button
                        type="button"
                        class="pill"
                        data-testid="collectionEdit"
                        disabled={busy}
                        on:click={() => {
                            error = undefined;
                            editing = true;
                        }}><IconEdit font-size="18" />{w.edit}</button
                    >
                {/if}
            </div>
            <ul>
                {#each current.entries as entry (entry.kind + entry.subjectId)}
                    {@const changed = owner && entry.reviewReplacement}
                    {@const credit = entry.unavailable ? undefined : creditLine(entry, $locale)}
                    <li>
                        <article>
                            {#if entry.unavailable && !changed}
                                <span class="gone">{w.unavailable}</span>
                            {:else}
                                <button
                                    type="button"
                                    class="entry"
                                    data-testid="collectionEntry"
                                    disabled={busy}
                                    on:click={() => press(entry)}
                                >
                                    {#if !entry.unavailable}
                                        <span class="thumb">
                                            <Cover
                                                compact
                                                item={entry}
                                                format={entry.kind === "brick_template"
                                                    ? entry.kind
                                                    : entry.artifactKind ?? "page"}
                                            />
                                        </span>
                                    {/if}
                                    <span class="words">
                                        <strong><bdi>{entry.unavailable ? w.unavailable : entry.title}</bdi></strong>
                                        {#if !entry.unavailable && entry.line}
                                            <span class="about"><bdi>{entry.line}</bdi></span>
                                        {/if}
                                        {#if changed}
                                            <span class="changed"
                                                ><IconAlertTriangle font-size="15" />{w.newForOwner}</span
                                            >
                                        {:else if credit}
                                            <small><Face layers={entry.makerPicture} /><bdi>{credit}</bdi></small>
                                        {/if}
                                    </span>
                                </button>
                            {/if}
                        </article>
                    </li>
                {/each}
            </ul>
            {#if owner && !current.entries.length}<p>{w.empty}</p>{/if}
        {:else if busy}
            <progress aria-label={w.collections} />
        {/if}
    {/if}
    {#if collection && sharing}
        <ShareSheet
            {collection}
            {owner}
            {busy}
            error={error && w[error]}
            anchor={actions}
            publish={() => change({ action: "publish", id })}
            close={() => {
                sharing = false;
                error = undefined;
            }}
        />
    {/if}
    {#if collection && looked}
        {@const entry = looked}
        <ReviewSheet
            {collection}
            {entry}
            {busy}
            error={error && w[error]}
            open={() => {
                // A sheet would cover what is opened
                reviewing = undefined;
                void open(entry);
            }}
            use={() => replace(entry)}
            remove={() => change({ action: "remove", id, kind: entry.kind, subjectId: entry.subjectId })}
            close={() => {
                reviewing = undefined;
                error = undefined;
            }}
        />
    {/if}
    {#if collection && deleting}
        <Sheet label={w.delete} close={() => (deleting = false)}>
            <h2>{w.delete}</h2>
            <p>{w.confirmDelete}</p>
            {#if error}<p role="alert">{w[error]}</p>{/if}
            <button type="button" class="pill danger" data-testid="confirmDelete" disabled={busy} on:click={remove}
                >{w.delete}</button
            >
            <button type="button" class="pill" disabled={busy} on:click={() => (deleting = false)}>{w.cancel}</button>
        </Sheet>
    {/if}
</div>

<style>
    .nav {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    .where {
        flex: 1;
        font-weight: 650;
        font-size: 15px;
    }
    .round {
        display: grid;
        place-items: center;
        width: 44px;
        padding: 0 !important;
        border-radius: 50% !important;
    }
    .round-space {
        width: 44px;
    }
    .nav :global(.flip):dir(rtl) {
        transform: scaleX(-1);
    }
    .menu-anchor {
        position: relative;
    }
    .menu {
        position: absolute;
        z-index: 5;
        inset-inline-end: 0;
        top: calc(100% + 6px);
        width: 268px;
        max-width: 80vw;
        padding: 6px;
        border: 1px solid #ffffff1f;
        border-radius: 18px;
        background: #211d30;
        box-shadow: 0 14px 34px #0008;
    }
    .menu button {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        text-align: start;
        background: none !important;
        border: 0 !important;
    }
    .menu button span {
        display: grid;
    }
    .menu .danger-row {
        color: #ff8d8d !important;
    }
    .menu button + .danger-row {
        border-top: 1px solid #ffffff1f !important;
        border-radius: 0 !important;
    }
    .hero {
        display: flex;
        align-items: center;
        gap: 14px;
    }
    .about {
        display: grid;
        gap: 6px;
        min-width: 0;
    }
    .about h2 {
        font-size: 25px;
        line-height: 1.2;
    }
    .by,
    .state {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .state {
        gap: 7px;
        font-size: 13.5px;
        color: #c2bed0;
    }
    .actions {
        display: flex;
        gap: 10px;
    }
    .actions button {
        display: inline-flex;
        flex: 1;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 48px;
        border-radius: 30px !important;
    }
    ul {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    li + li {
        border-top: 1px solid #ffffff14;
    }
    .entry {
        display: flex;
        align-items: center;
        gap: 14px;
        width: 100%;
        padding: 10px 0 !important;
        text-align: start;
        background: none !important;
        border: 0 !important;
        border-radius: 0 !important;
    }
    .thumb {
        flex: none;
        width: 92px;
    }
    .thumb :global(.cover) {
        aspect-ratio: 5 / 3;
        border-radius: 11px;
    }
    .words {
        display: grid;
        gap: 4px;
        min-width: 0;
    }
    .words strong {
        font-size: 16px;
        font-weight: 650;
    }
    .words .about {
        font-size: 14px;
        line-height: 1.35;
        overflow-wrap: anywhere;
    }
    .words small {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .changed {
        display: flex;
        align-items: flex-start;
        gap: 6px;
        color: #fcd34d;
        font-size: 13px;
        font-weight: 600;
    }
    .gone {
        display: block;
        padding: 16px 0;
        color: #c2bed0;
    }
</style>
