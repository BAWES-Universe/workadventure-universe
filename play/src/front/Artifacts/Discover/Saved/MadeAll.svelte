<script lang="ts">
    import { onDestroy } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { yoursPage, type Creation, type Yours } from "./api";
    import MadeCards from "./MadeCards.svelte";

    /** Everything you made, newest change first, with a search by title. More load on request. */
    $: w = savedWords($locale);
    let items: Creation[] = [];
    let bricks: Yours["bricks"] = [];
    let next: number | null = null;
    let search = "";
    let loading = false;
    let failed = false;
    let retryMore = false;
    let turn = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function load(more: boolean) {
        const request = ++turn;
        loading = true;
        failed = false;
        retryMore = more;
        const q = search.trim();
        try {
            const page = await yoursPage({ ...(q ? { q } : {}), ...(more && next ? { offset: next } : {}) });
            if (request !== turn) return;
            // A creation saved meanwhile moves to the front, and the next page can then answer one already here
            items = more
                ? [...items, ...page.items.filter((item) => !items.some((one) => one.id === item.id))]
                : page.items;
            bricks = page.bricks;
            // eslint-disable-next-line require-atomic-updates -- the turn check above drops older replies
            next = page.next;
        } catch {
            if (request === turn) failed = true;
        } finally {
            if (request === turn) loading = false;
        }
    }
    function typed() {
        clearTimeout(timer);
        // The pause after typing that search boxes wait for: https://www.nngroup.com/articles/response-times-3-important-limits/
        timer = setTimeout(() => void load(false), 300);
    }
    void load(false);
    onDestroy(() => {
        clearTimeout(timer);
        turn++;
    });
</script>

<div class="stack" data-testid="madeAll">
    <h2>{w.youMade}</h2>
    <input
        type="search"
        maxlength="100"
        aria-label={w.searchMade}
        placeholder={w.searchMade}
        bind:value={search}
        on:input={typed}
    />
    <MadeCards {items} {bricks} changed={() => void load(false)} />
    {#if failed}
        <p role="alert">{w.failed}</p>
        <button type="button" on:click={() => load(retryMore)}>{w.retry}</button>
    {:else if loading}
        <progress aria-label={w.youMade} />
    {:else if !items.length}
        <p>{w.noMatch}</p>
    {:else if next}
        <button type="button" data-testid="madeMoreRows" on:click={() => load(true)}>{w.more}</button>
    {/if}
</div>
