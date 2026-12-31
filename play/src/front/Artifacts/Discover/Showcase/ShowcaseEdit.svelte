<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { showcaseWords } from "../../../../i18n/showcase";
    import Cover from "../Cover.svelte";
    import { creditLine } from "../credit";
    import Sheet from "../Saved/Sheet.svelte";
    import SortableRows from "../Saved/SortableRows.svelte";
    import {
        changeShowcase,
        collectionEntries,
        refusal,
        type Refusal,
        type ShowcaseCollection,
        type ShowcaseEntry,
        type ShowcaseView,
        workCount,
    } from "./api";

    export let view: ShowcaseView;
    export let collection: ShowcaseCollection | undefined = undefined;
    export let saved: (view: ShowcaseView | null) => void;
    export let cancel: () => void;

    /* Nothing here is sent until Done: it all works on this copy, taken when editing began. */
    $: w = showcaseWords($locale);
    $: sw = savedWords($locale);
    // What is being edited is settled now: a collection deleted meanwhile must never turn Done into a Showcase save
    const collectionId = collection?.id;
    const startTitle = collection?.title ?? "";
    const startIntro = collection ? collection.intro : view.intro;
    const startRows = collection ? collectionEntries(view, collection) : view.entries;
    const startGroups = collection ? [] : view.collections;
    let title = startTitle;
    let intro = startIntro;
    let rows: ShowcaseEntry[] = [...startRows];
    let groups: ShowcaseCollection[] = [...startGroups];
    let removed: string[] = [];
    let adding = false;
    let saving = false;
    let failed: Refusal | undefined;

    const same = <T>(a: T[], b: T[]) => a.length === b.length && a.every((one, i) => one === b[i]);
    $: changed =
        title.trim() !== startTitle ||
        intro.trim() !== startIntro ||
        removed.length > 0 ||
        !same(rows, startRows) ||
        !same(groups, startGroups);
    // An "Anyone" collection takes nothing that only members may see
    $: addable = collectionId
        ? view.entries.filter(
              (entry) =>
                  !entry.unavailable &&
                  (collection?.audience === "members" || !entry.membersOnly) &&
                  !rows.some((row) => row.entryId === entry.entryId)
          )
        : [];

    function moved<T>(list: T[], from: number, to: number): T[] {
        const next = [...list];
        next.splice(to, 0, ...next.splice(from, 1));
        return next;
    }
    function takeOut(index: number) {
        const { entryId } = rows[index];
        removed = [...removed, entryId];
        rows = rows.filter((row) => row.entryId !== entryId);
    }
    function putIn(entry: ShowcaseEntry) {
        adding = false;
        removed = removed.filter((id) => id !== entry.entryId);
        rows = [...rows, entry];
    }
    const format = (entry: ShowcaseEntry) =>
        entry.kind === "brick_template" ? entry.kind : entry.artifactKind ?? "page";

    async function done() {
        if (saving || (collectionId && !title.trim())) return;
        if (!changed) {
            cancel();
            return;
        }
        saving = true;
        failed = undefined;
        const entries = rows.map((row) => row.entryId);
        try {
            const answer = await changeShowcase(
                view.universeId,
                collectionId
                    ? {
                          action: "saveCollection",
                          collectionId,
                          title: title.trim(),
                          intro: intro.trim(),
                          entries,
                          removed,
                      }
                    : {
                          action: "save",
                          intro: intro.trim(),
                          entries,
                          removed,
                          collections: groups.map((group) => group.id),
                      }
            );
            saved(answer.showcase);
        } catch (error) {
            failed = refusal(error);
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second Done returns while the first is saving.
            saving = false;
        }
    }
</script>

<div class="nav">
    <button type="button" class="text-action" data-testid="showcaseEditCancel" disabled={saving} on:click={cancel}
        >{sw.cancel}</button
    >
    <h2>{collectionId ? sw.editCollection : w.editTitle}</h2>
    <button
        type="button"
        class="pill primary"
        data-testid="showcaseEditDone"
        disabled={saving || (!!collectionId && !title.trim())}
        on:click={done}>{sw.done}</button
    >
</div>
{#if failed}<p role="alert">{failed === "notSaved" || failed === "notListed" ? sw.notSaved : w[failed]}</p>{/if}
{#if collectionId}
    <label>{sw.title}<input required maxlength="120" bind:value={title} dir="auto" disabled={saving} /></label>
{/if}
<label>{sw.intro}<textarea rows="2" maxlength="280" bind:value={intro} dir="auto" disabled={saving} /></label>
{#if groups.length > 1}
    <strong>{sw.collections}</strong>
    <SortableRows
        rows={groups.map((group) => ({ key: group.id, title: group.title }))}
        disabled={saving}
        move={(from, to) => (groups = moved(groups, from, to))}
    />
{/if}
<div class="between">
    <strong>{workCount(rows.length, $locale)}</strong>
    {#if collectionId}
        <button
            type="button"
            class="text-action"
            data-testid="showcaseEditAdd"
            disabled={saving}
            on:click={() => (adding = true)}>＋ {sw.addItem}</button
        >
    {/if}
</div>
<SortableRows
    rows={rows.map((row) => ({
        key: row.entryId,
        title: row.unavailable ? sw.unavailable : row.title,
        sub: row.unavailable ? undefined : creditLine(row, $locale),
        format: format(row),
        item: row.unavailable ? undefined : row,
    }))}
    disabled={saving}
    move={(from, to) => (rows = moved(rows, from, to))}
    remove={takeOut}
/>
{#if adding}
    <Sheet label={w.addFromShowcase} close={() => (adding = false)}>
        <h2>{w.addFromShowcase}</h2>
        <div class="stack">
            {#each addable as entry (entry.entryId)}
                <button type="button" class="row" data-testid="showcaseAddChoice" on:click={() => putIn(entry)}>
                    <span class="thumb"><Cover passive compact item={entry} format={format(entry)} /></span>
                    <bdi>{entry.title}</bdi>
                </button>
            {:else}
                <p>{sw.nothingToAdd}</p>
            {/each}
        </div>
    </Sheet>
{/if}

<style>
    .nav {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
    }
    h2 {
        margin: 0;
        font-size: 16px;
    }
    textarea {
        resize: vertical;
    }
    .between {
        display: flex;
        align-items: center;
        justify-content: space-between;
    }
    .thumb {
        flex: none;
        width: 60px;
    }
</style>
