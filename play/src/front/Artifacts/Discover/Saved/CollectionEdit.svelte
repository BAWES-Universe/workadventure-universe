<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { creditLine } from "../credit";
    import {
        collectionRequest,
        itemCount,
        refusal,
        sameSubject,
        type Collection,
        type Entry,
        type Subject,
    } from "./api";
    import AddSheet from "./AddSheet.svelte";
    import SortableRows from "./SortableRows.svelte";

    export let collection: Collection;
    export let saved: (result: Collection) => void;
    export let cancel: () => void;

    /* Nothing here is sent until Done: it all works on this copy. */
    type Row = Subject &
        Pick<Entry, "version" | "pictures"> & { title: string; artifactKind: Entry["artifactKind"]; from?: Entry };
    $: w = savedWords($locale);
    let title = collection.title;
    let intro = collection.intro;
    let rows: Row[] = collection.entries.map((entry) => ({
        kind: entry.kind,
        subjectId: entry.subjectId,
        title: entry.title,
        version: entry.version,
        pictures: entry.pictures,
        artifactKind: entry.artifactKind,
        from: entry,
    }));
    let removed: Subject[] = [];
    let adding = false;
    let saving = false;
    let failed: ReturnType<typeof refusal> | undefined;

    const keyOf = (row: Subject) => `${row.kind}:${row.subjectId}`;
    $: changed =
        title.trim() !== collection.title ||
        intro.trim() !== collection.intro ||
        removed.length > 0 ||
        rows.length !== collection.entries.length ||
        rows.some((row, i) => !sameSubject(row, collection.entries[i]));

    function move(from: number, to: number) {
        const next = [...rows];
        next.splice(to, 0, ...next.splice(from, 1));
        rows = next;
    }

    function takeOut(row: Row) {
        rows = rows.filter((other) => other !== row);
        if (row.from) removed = [...removed, { kind: row.kind, subjectId: row.subjectId }];
    }
    function putIn(choice: Omit<Row, "from">) {
        adding = false;
        const gone = removed.find((other) => sameSubject(other, choice));
        const from = gone && collection.entries.find((entry) => sameSubject(entry, choice));
        // Put back what was just taken out: it is still the version that was saved
        removed = removed.filter((other) => !sameSubject(other, choice));
        rows = [...rows, { ...choice, from }];
    }

    async function done() {
        if (saving || !title.trim()) return;
        if (!changed) {
            cancel();
            return;
        }
        saving = true;
        failed = undefined;
        try {
            saved(
                await collectionRequest({
                    action: "save",
                    id: collection.id,
                    title: title.trim(),
                    intro: intro.trim(),
                    entries: rows.map(({ kind, subjectId, from }) =>
                        from ? { kind, subjectId } : { kind, subjectId, add: true }
                    ),
                    removed,
                })
            );
        } catch (reason) {
            failed = refusal(reason);
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second Done returns while the first is saving.
            saving = false;
        }
    }
</script>

<div class="nav">
    <button type="button" class="text-action" data-testid="editCancel" disabled={saving} on:click={cancel}
        >{w.cancel}</button
    >
    <h2>{w.editCollection}</h2>
    <button type="button" class="pill primary" data-testid="editDone" disabled={saving || !title.trim()} on:click={done}
        >{w.done}</button
    >
</div>
{#if failed}<p role="alert">{w[failed]}</p>{/if}
<label>{w.title}<input required maxlength="120" bind:value={title} dir="auto" disabled={saving} /></label>
<label>{w.intro}<textarea rows="2" maxlength="280" bind:value={intro} dir="auto" disabled={saving} /></label>
<div class="between">
    <strong
        >{itemCount({ ...collection, entries: rows.map((row) => row.from ?? collection.entries[0]) }, $locale)}</strong
    >
    <button type="button" class="text-action" data-testid="editAdd" disabled={saving} on:click={() => (adding = true)}
        >＋ {w.addItem}</button
    >
</div>
<SortableRows
    rows={rows.map((row) => ({
        key: keyOf(row),
        title: row.from?.unavailable ? w.unavailable : row.title,
        sub: row.from && !row.from.unavailable ? creditLine(row.from, $locale) : undefined,
        format: row.kind === "brick_template" ? row.kind : row.artifactKind ?? "page",
        item: row.from?.unavailable ? undefined : row.from ?? row,
    }))}
    disabled={saving}
    {move}
    remove={(index) => takeOut(rows[index])}
/>
{#if adding}
    <AddSheet publicWork={collection.state !== "private"} taken={rows} add={putIn} close={() => (adding = false)} />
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
</style>
