<script lang="ts">
    import { tick } from "svelte";
    import { artifactKindOf } from "../artifactCard";
    import Cover from "../Discover/Cover.svelte";
    import { listItems, type LibraryItem, type LibraryShelf } from "./api";

    export let teamId: string;
    export let shelf: LibraryShelf;
    export let recent: LibraryItem[];

    let loaded: LibraryItem[] | undefined;
    $: tiles = (loaded ?? recent.filter((item) => item.shelfIds.includes(shelf.id)))
        .filter((item) => !item.withdrawn)
        .slice(0, 4);

    function visible(node: HTMLElement, first: LibraryShelf) {
        let read = first;
        let turn = 0;
        let observer: IntersectionObserver | undefined;
        function watch() {
            const mine = ++turn;
            observer?.disconnect();
            if (typeof IntersectionObserver === "undefined" || tiles.length >= Math.min(4, shelf.itemCount)) return;
            const seen = new IntersectionObserver((entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return;
                seen.disconnect();
                void listItems(teamId, { shelfId: shelf.id })
                    .then(({ items }) => {
                        if (mine === turn) loaded = items;
                    })
                    .catch(() => undefined);
            });
            observer = seen;
            seen.observe(node);
        }
        watch();
        return {
            // The shelves were read again: what was fetched for this one may have been taken out since
            update(next: LibraryShelf) {
                if (next === read) return;
                read = next;
                const mine = ++turn;
                loaded = undefined;
                void tick().then(() => {
                    if (mine === turn) watch();
                });
            },
            destroy() {
                turn++;
                observer?.disconnect();
            },
        };
    }
</script>

<span class="mosaic" aria-hidden="true" use:visible={shelf}>
    {#each tiles as item (item.id)}
        <Cover
            passive
            item={{ subjectId: item.id, version: item.latestVersion, pictures: item.pictures, team: true }}
            compact
            format={artifactKindOf(item.kind) ?? "page"}
        />
    {/each}
</span>

<style>
    .mosaic {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        grid-template-rows: repeat(2, minmax(0, 1fr));
        gap: 2px;
        width: 40px;
        height: 40px;
        flex: none;
        border-radius: 8px;
        overflow: hidden;
        background: #ffffff0a;
    }
    .mosaic :global(.cover) {
        height: 100%;
        aspect-ratio: auto;
        border-radius: 0;
    }
    .mosaic :global(.cover:only-child) {
        grid-area: 1/1/3/3;
    }
</style>
