<script lang="ts">
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import { getCatalog, type DiscoverCard } from "./api";
    import { categoryIcon, likeOf } from "./categories";
    import { openCategory } from "./open";

    /* "Find more like this", at the top of an open creation's menu. */
    export let card: DiscoverCard;

    const catalog = getCatalog().catch(() => undefined);
    $: words = discoverWords($locale);
    $: language = $locale.startsWith("ar") ? ("ar" as const) : ("en" as const);
</script>

{#await catalog then answer}
    {@const like = likeOf(card, answer?.shelves ?? [], answer?.tags ?? [])}
    {#if like.categories.length || like.tags.length}
        <div class="find" role="group" aria-label={words.similar} dir={language === "ar" ? "rtl" : "ltr"}>
            <small>{words.similar}</small>
            <div>
                {#each like.categories as category (category.id)}
                    <button type="button" class="category" on:click={() => openCategory(category.id)}>
                        <svelte:component this={categoryIcon(category.slug)} font-size="17" />
                        {category.label[language]}
                    </button>
                {/each}
                {#each like.tags as tag (tag.slug)}
                    <!-- A tag filters inside a category: the creation's main one, where it is in use -->
                    <button
                        type="button"
                        class="tag"
                        on:click={() => openCategory(like.categories[0]?.id ?? "new", tag.slug)}
                        >{tag.label[language]}</button
                    >
                {/each}
            </div>
        </div>
    {/if}
{/await}

<style>
    .find {
        padding: 6px 10px 12px;
        margin-bottom: 4px;
        border-bottom: 1px solid #ffffff1a;
        text-align: start;
    }
    small {
        display: block;
        font-size: 12px;
        color: #c2bed0;
    }
    .find > div {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
        margin-top: 7px;
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-height: 38px;
        margin: 0;
        padding: 0 12px;
        font: 600 13.5px/1.25 Inter, system-ui, sans-serif;
        color: #fff;
        border: 1px solid #a984ff80;
        border-radius: 20px;
        background: none;
        cursor: pointer;
    }
    button:hover {
        background: #41345c;
    }
    button:focus-visible {
        outline: 2px solid #c5b2ff;
        outline-offset: 1px;
    }
    .category > :global(svg) {
        color: #c9b6ff;
    }
    .tag {
        border-color: transparent;
        border-radius: 10px;
        background: #ffffff14;
        font-weight: 500;
    }
</style>
