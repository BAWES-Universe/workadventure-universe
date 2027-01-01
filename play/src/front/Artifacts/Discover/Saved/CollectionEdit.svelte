<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import Cover from "../Cover.svelte";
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
    let moved = "";
    let lifted: string | undefined;
    let list: HTMLElement;

    const keyOf = (row: Subject) => `${row.kind}:${row.subjectId}`;
    $: changed =
        title.trim() !== collection.title ||
        intro.trim() !== collection.intro ||
        removed.length > 0 ||
        rows.length !== collection.entries.length ||
        rows.some((row, i) => !sameSubject(row, collection.entries[i]));

    function move(row: Row, to: number) {
        const from = rows.indexOf(row);
        if (from < 0 || to < 0 || to >= rows.length || to === from) return;
        const next = [...rows];
        next.splice(from, 1);
        next.splice(to, 0, row);
        rows = next;
        moved = w.movedTo
            .replace("{title}", () => row.title)
            .replace("{n}", (to + 1).toLocaleString($locale))
            .replace("{total}", rows.length.toLocaleString($locale));
    }
    async function moveByKey(event: KeyboardEvent, row: Row) {
        const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const handle = event.currentTarget as HTMLElement;
        move(row, rows.indexOf(row) + step);
        // The handle moved with its row: the keyboard stays on it
        await tick();
        handle.focus();
    }
    function lift(event: PointerEvent, row: Row) {
        if (event.button > 0) return;
        const handle = event.currentTarget as HTMLElement;
        handle.setPointerCapture?.(event.pointerId);
        lifted = keyOf(row);
    }
    function drag(event: PointerEvent, row: Row) {
        if (lifted !== keyOf(row)) return;
        const places = Array.from(list.children, (child) => {
            const box = child.getBoundingClientRect();
            return box.top + box.height / 2;
        });
        // The row lands after every other row whose middle the pointer has passed
        const from = rows.indexOf(row);
        move(row, places.filter((middle, i) => i !== from && event.clientY > middle).length);
    }
    const drop = () => (lifted = undefined);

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
<ul bind:this={list}>
    {#each rows as row (keyOf(row))}
        {@const credit = row.from && !row.from.unavailable ? creditLine(row.from, $locale) : undefined}
        <li class:lifted={lifted === keyOf(row)}>
            <button
                type="button"
                class="out"
                data-testid="editRemove"
                disabled={saving}
                aria-label={w.removeTitle.replace("{title}", row.title || w.unavailable)}
                on:click={() => takeOut(row)}><span aria-hidden="true" /></button
            >
            {#if !row.from?.unavailable}
                <span class="thumb">
                    <Cover
                        passive
                        compact
                        item={row.from ?? row}
                        format={row.kind === "brick_template" ? row.kind : row.artifactKind ?? "page"}
                    />
                </span>
            {/if}
            <span class="words">
                <strong><bdi>{row.from?.unavailable ? w.unavailable : row.title}</bdi></strong>
                {#if credit}<small><bdi>{credit}</bdi></small>{/if}
            </span>
            <button
                type="button"
                class="handle"
                data-testid="editDrag"
                disabled={saving}
                aria-label={w.dragToMove.replace("{title}", row.title || w.unavailable)}
                on:keydown={(event) => moveByKey(event, row)}
                on:pointerdown={(event) => lift(event, row)}
                on:pointermove={(event) => drag(event, row)}
                on:pointerup={drop}
                on:pointercancel={drop}><span aria-hidden="true" /></button
            >
        </li>
    {/each}
</ul>
<p class="sr" aria-live="polite">{moved}</p>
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
    ul {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    li {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 9px 0;
        border-bottom: 1px solid #ffffff14;
    }
    li.lifted {
        background: #ffffff12;
        border-radius: 12px;
    }
    .thumb {
        flex: none;
        width: 60px;
    }
    .words {
        display: grid;
        flex: 1;
        min-width: 0;
    }
    .words strong {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: 15px;
        font-weight: 650;
    }
    .out,
    .handle {
        flex: none;
        display: grid;
        place-items: center;
        width: 32px;
        min-height: 44px;
        padding: 0 !important;
        background: none !important;
        border: 0 !important;
    }
    .out span {
        display: grid;
        place-items: center;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: #e5484d;
    }
    .out span::after {
        content: "";
        width: 11px;
        height: 2px;
        background: #fff;
    }
    .handle {
        cursor: grab !important;
        touch-action: none !important;
    }
    .handle span {
        width: 18px;
        height: 10px;
        border-block: 2px solid #ffffff80;
    }
    .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        overflow: hidden;
        clip-path: inset(50%);
    }
</style>
