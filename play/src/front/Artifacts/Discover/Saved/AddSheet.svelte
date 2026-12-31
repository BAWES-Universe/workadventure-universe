<script lang="ts">
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { getStarred, type DiscoverCard } from "../api";
    import { yourArtifactsList } from "../../chatArtifactsList";
    import Cover from "../Cover.svelte";
    import { sameSubject, type Subject } from "./api";
    import Sheet from "./Sheet.svelte";

    /* What can be put in: your own work, and in a private collection what you starred too. */
    export let publicWork: boolean;
    export let taken: Subject[];
    export let add: (card: Choice) => void;
    export let close: () => void;

    type Choice = Pick<
        DiscoverCard,
        "kind" | "subjectId" | "title" | "artifactKind" | "version" | "pictures" | "listingId"
    >;
    $: w = savedWords($locale);
    const yours = yourArtifactsList();
    let starred: Choice[] = [];
    let search = "";

    void yours.refresh();
    if (!publicWork)
        getStarred()
            .then((page) => (starred = page.items))
            // Your own work is still there to choose from
            .catch(() => undefined);

    $: owned = $yours.artifacts.map(
        (artifact): Choice => ({
            kind: "artifact",
            subjectId: artifact.id,
            listingId: "",
            version: artifact.version,
            pictures: artifact.pictures,
            title: artifact.title,
            artifactKind: artifact.kind as Choice["artifactKind"],
        })
    );
    $: choices = [...owned, ...starred]
        .filter((choice, i, all) => all.findIndex((other) => sameSubject(choice, other)) === i)
        .filter((choice) => !taken.some((other) => sameSubject(choice, other)))
        .filter((choice) => choice.title.toLocaleLowerCase($locale).includes(search.trim().toLocaleLowerCase($locale)));
</script>

<Sheet label={w.addHere} {close}>
    <h2>{w.addHere}</h2>
    <input type="search" aria-label={w.searchYours} placeholder={w.searchYours} bind:value={search} dir="auto" />
    <ul>
        {#each choices as choice (choice.kind + choice.subjectId)}
            <li>
                <button type="button" data-testid="addChoice" on:click={() => add(choice)}>
                    <span class="thumb">
                        <Cover
                            passive
                            compact
                            item={choice}
                            format={choice.kind === "brick_template" ? choice.kind : choice.artifactKind ?? "page"}
                        />
                    </span>
                    <bdi>{choice.title}</bdi>
                </button>
            </li>
        {/each}
    </ul>
    {#if $yours.loading}
        <progress aria-label={w.addHere} />
    {:else if $yours.failed}
        <p role="alert">{w.failed}</p>
        <button type="button" on:click={() => yours.retry()}>{w.retry}</button>
    {:else if $yours.next !== null}
        <button type="button" on:click={() => yours.loadMore()}>{w.more}</button>
    {:else if !choices.length}
        <p>{w.nothingToAdd}</p>
    {/if}
</Sheet>

<style>
    h2 {
        margin: 0;
    }
    ul {
        list-style: none;
        margin: 0;
        padding: 0;
        max-height: 46vh;
        overflow-y: auto;
    }
    li button {
        display: flex;
        align-items: center;
        gap: 12px;
        width: 100%;
        text-align: start;
        background: none !important;
        border: 0 !important;
        border-radius: 0 !important;
        padding-inline: 0 !important;
    }
    .thumb {
        flex: none;
        width: 60px;
    }
</style>
