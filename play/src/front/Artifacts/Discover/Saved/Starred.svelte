<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { getStarred, type DiscoverCard, type DiscoverPage } from "../api";
    import { append, emptyPage, onStar } from "../model";
    import Card from "../Card.svelte";

    export let all: boolean;
    export let yours = false;
    export let showAll: () => void;
    export let onOpen: (card: DiscoverCard) => void;
    export let depth = 1;

    $: w = savedWords($locale);
    let page = emptyPage() as DiscoverPage;
    let loading = false;
    let error = false;
    let turn = 0;
    let retryMore = false;

    async function load(more: boolean) {
        const request = ++turn;
        loading = true;
        error = false;
        retryMore = more;
        try {
            let next = await getStarred(more ? page.next : undefined);
            if (request !== turn) return;
            if (!more) {
                for (let i = 1; i < depth && next.next; i++) {
                    // eslint-disable-next-line no-await-in-loop -- The previous page supplies the next cursor.
                    next = append(next, await getStarred(next.next));
                    if (request !== turn) return;
                }
            } else depth++;
            // eslint-disable-next-line require-atomic-updates -- The turn check after each read drops older replies.
            page = more ? append(page, next) : next;
        } catch {
            if (request === turn) error = true;
        } finally {
            if (request === turn) loading = false;
        }
    }
    void load(false);
    onDestroy(onStar(() => void load(false)));
    onDestroy(() => turn++);
</script>

<section aria-label={w.starred}>
    {#if all}
        <h2>{w.starred}</h2>
        <small>{w.privateStars}</small>
    {:else if page.items.length}
        <div class="between">
            <h3>
                {w.starred}
                {#if yours && !page.next}<small>{page.items.length.toLocaleString($locale)}</small>{/if}
            </h3>
            <button type="button" class="text-action" data-testid="savedStarred" on:click={showAll}>{w.seeAll}</button>
        </div>
    {/if}
    {#if error}
        <p role="alert">{w.failed}</p>
        <button type="button" on:click={() => load(retryMore)}>{w.retry}</button>
    {/if}
    {#if page.items.length}
        <div class:tiles={all} class:strip={!all}>
            {#each page.items as card (card.kind + card.subjectId)}
                <Card {card} {onOpen} />
            {/each}
        </div>
    {:else if all && !loading && !error}
        <p>{w.emptyStars}</p>
    {/if}
    {#if all && loading}<progress aria-label={w.starred} />
    {:else if all && page.next && !error}<button type="button" on:click={() => load(true)}>{w.more}</button>{/if}
</section>
