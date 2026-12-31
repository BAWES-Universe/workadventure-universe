<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { discoverWords as shareWords } from "../../../i18n/discoverShare";
    import { TAGS_MAX } from "../../../common/Discover";
    import { getCatalog, type DiscoverChange, type Shelf, type Tag, type TagGroup } from "./api";
    import { categoriesOf, categoryIcon, pickedForYou, placeOf, tagsOf } from "./categories";
    import CategoryGrid from "./CategoryGrid.svelte";
    import type { ShareState } from "./shareState";
    import { IconCheck, IconChevronLeft, IconChevronRight, IconPlus, IconX } from "@wa-icons";

    /* Where a published creation is found: the maker's main category, second category and tags, on the Share panel's
       Discover page. Choosing takes over the page, so the panel hides its own heading while `step` is not "rows". */
    export let controller: ShareState;
    export let busy = false;
    export let step: "rows" | "main" | "second" | "tags" = "rows";

    let tags: Tag[] = [];
    let groups: TagGroup[] = [];
    // The tags being ticked, until Done or Back saves them
    let draft: string[] = [];
    let root: HTMLDivElement;
    void getCatalog().then(
        (catalog) => {
            tags = catalog.tags ?? [];
            groups = catalog.groups ?? [];
        },
        () => undefined
    );

    $: words = discoverWords($locale);
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
    $: status = $controller.status;
    $: categories = categoriesOf($controller.shelves);
    $: place = status ? placeOf(status) : undefined;
    $: disabled = busy || !!$controller.pending;
    $: rows = [
        { slot: "main" as const, title: words.mainCategory, id: place?.main, locked: !!status?.shelf.lock },
        { slot: "second" as const, title: words.secondCategory, id: place?.second, locked: !place?.main },
    ].map((row) => ({ ...row, category: categories.find((one) => one.id === row.id) }));
    $: chosenTags = tagsOf(place?.tags ?? [], tags);
    const number = (count: number) => count.toLocaleString($locale);

    async function focus(selector: string) {
        await tick();
        root?.querySelector<HTMLElement>(selector)?.focus();
    }
    /* A choice opens from its top: the sheet may have been scrolled to reach its row */
    async function start() {
        await tick();
        for (let box = root?.parentElement; box; box = box.parentElement) if (box.scrollTop) box.scrollTop = 0;
        root?.querySelector<HTMLElement>("[data-back]")?.focus({ preventScroll: true });
    }
    function open(next: "main" | "second" | "tags") {
        if (next === "tags") draft = [...(place?.tags ?? [])];
        step = next;
        void start();
    }
    function close() {
        const from = step;
        if (from === "tags" && changed(draft, place?.tags ?? [])) void controller.save({ tags: draft });
        step = "rows";
        void focus(`[data-row="${from}"]`);
    }
    const changed = (a: string[], b: string[]) => a.length !== b.length || a.some((slug) => !b.includes(slug));

    function pickMain({ id }: Shelf) {
        if (!place) return;
        const change: DiscoverChange = { shelf: id };
        // Picking the second category as the main one swaps the two, in one save
        // (so does the maker's saved second, which Orbit would otherwise refuse as the same category twice)
        const saved = status?.second?.maker.state === "shelf" ? status.second.maker.shelfId : null;
        if (id === place.second || id === saved) change.second = place.main ?? "none";
        void controller.save(change);
        close();
    }
    function pickSecond(id: string) {
        void controller.save({ second: id });
        close();
    }
    function toggle(slug: string) {
        draft = draft.includes(slug)
            ? draft.filter((one) => one !== slug)
            : draft.length < TAGS_MAX
            ? [...draft, slug]
            : draft;
    }
    function remove(slug: string) {
        void controller.save({ tags: (place?.tags ?? []).filter((one) => one !== slug) });
        void focus('[data-row="tags"]');
    }
    function keys(event: KeyboardEvent) {
        if (event.key !== "Escape" || step === "rows") return;
        event.preventDefault();
        event.stopPropagation();
        close();
    }
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div
    class="discover-place"
    class:picking={step === "main" || step === "second"}
    dir={language === "ar" ? "rtl" : "ltr"}
    bind:this={root}
    on:keydown={keys}
>
    {#if step === "rows"}
        {#each rows as row (row.slot)}
            <button
                type="button"
                class="row"
                data-testid="place-{row.slot}"
                data-row={row.slot}
                disabled={disabled || row.locked}
                on:click={() => open(row.slot)}
            >
                <span class="tile">
                    {#if row.category}<svelte:component
                            this={categoryIcon(row.category.slug)}
                            font-size="20"
                        />{:else}<IconPlus font-size="20" />{/if}
                </span>
                <span class="names">
                    <small>{row.title}</small>
                    <strong>{row.category?.label[language] ?? words.none}</strong>
                </span>
                <span class="chevron" aria-hidden="true">
                    {#if language === "ar"}<IconChevronLeft font-size="20" />{:else}<IconChevronRight
                            font-size="20"
                        />{/if}
                </span>
            </button>
        {/each}
        {#if status?.shelf.lock}<p class="note">{shareWords($locale).locked}</p>{/if}
        <div class="tagged" role="group" aria-label={words.tags}>
            <small>{words.tags}</small>
            <div class="wrap">
                {#each chosenTags as tag (tag.slug)}
                    <button
                        type="button"
                        class="chip"
                        data-testid="place-tag-{tag.slug}"
                        aria-label={words.removeTag.replace("{tag}", () => tag.label[language])}
                        {disabled}
                        on:click={() => remove(tag.slug)}>{tag.label[language]}<IconX font-size="14" /></button
                    >
                {/each}
                <button
                    type="button"
                    class="chip add"
                    data-testid="place-add"
                    data-row="tags"
                    disabled={disabled || !tags.length}
                    on:click={() => open("tags")}><IconPlus font-size="15" />{words.add}</button
                >
            </div>
        </div>
        {#if status && pickedForYou(status)}<p class="note">{words.pickedForYou}</p>{/if}
    {:else}
        <div class="head">
            <button type="button" class="back" data-back aria-label={words.back} on:click={close}>
                {#if language === "ar"}<IconChevronRight font-size="22" />{:else}<IconChevronLeft font-size="22" />{/if}
            </button>
            <h3>
                {step === "main" ? words.mainCategory : step === "second" ? words.secondCategory : words.tags}
            </h3>
            {#if step === "tags"}
                <small class="count" role="status"
                    >{words.tagCount
                        .replace("{count}", () => number(draft.length))
                        .replace("{max}", () => number(TAGS_MAX))}</small
                >
            {/if}
        </div>
        {#if step === "tags"}
            {#each groups as group (group.slug)}
                <div class="group" role="group" aria-label={group.label[language]}>
                    <h4>{group.label[language]}</h4>
                    <div class="wrap">
                        {#each tags.filter((tag) => tag.group === group.slug) as tag (tag.slug)}
                            <button
                                type="button"
                                class="chip"
                                data-testid="tag-{tag.slug}"
                                aria-pressed={draft.includes(tag.slug)}
                                disabled={disabled || (draft.length >= TAGS_MAX && !draft.includes(tag.slug))}
                                on:click={() => toggle(tag.slug)}
                                >{#if draft.includes(tag.slug)}<IconCheck font-size="14" />{/if}{tag.label[
                                    language
                                ]}</button
                            >
                        {/each}
                    </div>
                </div>
            {/each}
            <div class="foot">
                <button type="button" class="done" data-testid="place-done" on:click={close}>{words.done}</button>
            </div>
        {:else if step === "main"}
            <CategoryGrid {categories} {language} {disabled} picked={place?.main} onPick={pickMain} />
        {:else}
            <CategoryGrid
                categories={categories.filter((one) => one.id !== place?.main)}
                {language}
                {disabled}
                picked={place?.second}
                onPick={(category) => pickSecond(category.id)}
            />
            <button
                type="button"
                class="none"
                data-testid="place-no-second"
                {disabled}
                on:click={() => pickSecond("none")}>{words.noSecond}</button
            >
        {/if}
    {/if}
</div>

<style>
    .discover-place {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 8px;
        text-align: start;
        color: #fff;
        font: 14px/1.3 Inter, system-ui, sans-serif;
    }
    .discover-place button {
        margin: 0;
        font: inherit;
        color: inherit;
        cursor: pointer;
    }
    .discover-place button:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .discover-place button:focus-visible {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    .discover-place h3,
    .discover-place h4,
    .discover-place p {
        margin: 0;
        font-family: inherit;
        text-transform: none;
    }
    .discover-place small {
        display: block;
        font-size: 12px;
        color: #c5bfd2;
    }
    .discover-place button.row,
    .discover-place .tagged {
        border: 1px solid #ffffff20;
        border-radius: 16px;
        background: #ffffff0e;
        padding: 10px 12px;
    }
    .discover-place button.row {
        display: flex;
        align-items: center;
        gap: 12px;
        text-align: start;
    }
    .discover-place button.row:hover:enabled {
        background: #41345c;
    }
    .discover-place .tile {
        display: grid;
        place-items: center;
        flex: none;
        width: 38px;
        height: 38px;
        border-radius: 11px;
        background: #ffffff14;
        color: #c9b6ff;
    }
    .discover-place .names {
        flex: 1;
        min-width: 0;
    }
    .discover-place strong {
        display: block;
        font-size: 15.5px;
        font-weight: 650;
    }
    .discover-place .chevron {
        display: flex;
    }
    .discover-place .tagged {
        display: grid;
        gap: 9px;
    }
    .discover-place .wrap {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
    }
    .discover-place button.chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 40px;
        padding: 0 13px;
        font-size: 13.5px;
        font-weight: 600;
        border: 1px solid #ffffff26;
        border-radius: 22px;
        background: #ffffff0e;
    }
    .discover-place button.chip[aria-pressed="true"] {
        background: #4b2a86;
        border-color: #a984ff;
    }
    .discover-place button.add {
        border-style: dashed;
        background: none;
        color: #d7c7ff;
    }
    .discover-place .note {
        padding: 2px 6px;
        text-align: center;
        font-size: 13px;
        color: #b9b3ca;
    }
    .discover-place .head {
        display: flex;
        align-items: center;
        gap: 6px;
    }
    .discover-place .head h3 {
        flex: 1;
        font-size: 17px;
        font-weight: 700;
    }
    .discover-place button.back {
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        padding: 0;
        margin-inline-start: -10px;
        border: 0;
        border-radius: 50%;
        background: none;
    }
    .discover-place .count {
        color: #d7c7ff;
        font-weight: 600;
    }
    .discover-place .group {
        display: grid;
        gap: 8px;
        margin-bottom: 8px;
    }
    .discover-place h4 {
        font-size: 14px;
        font-weight: 600;
        color: #cfc8e0;
    }
    /* Stays at the sheet's lower edge, over its padding, so nothing shows beside or below Done */
    .discover-place .foot {
        --side: 12px;
        --end: 12px;
        display: grid;
        position: sticky;
        bottom: calc(-1 * var(--end));
        margin: 0 calc(-1 * var(--side)) calc(-1 * var(--end));
        padding: 10px var(--side) var(--end);
        background: rgb(20 18 30);
    }
    /* The Share panel's phone sheet has a deeper lower edge */
    :global(.share-sheet) .discover-place .foot {
        --side: 16px;
        --end: 30px;
    }
    .discover-place button.done {
        text-align: center;
        min-height: 48px;
        border: 0;
        border-radius: 24px;
        font-weight: 700;
        background: linear-gradient(105deg, #8428ff, #4654fa);
    }
    .discover-place button.none {
        text-align: center;
        min-height: 44px;
        border: 0;
        background: none;
        font-weight: 600;
        color: #d7c7ff;
    }
    /* A phone's chat button floats over the sheet's lower end corner: Done sits beside it, the lists scroll clear */
    @media (max-width: 768px) {
        .discover-place button.done {
            margin-inline-end: 64px;
        }
        .discover-place.picking {
            padding-bottom: 72px;
        }
    }
</style>
