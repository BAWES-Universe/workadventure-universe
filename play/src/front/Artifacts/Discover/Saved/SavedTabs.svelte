<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import type { DiscoverCard } from "../api";
    import ListedCard from "./ListedCard.svelte";
    import type { Entry, Collection } from "./api";
    import { requestedMaker } from "./navigation";
    import Starred from "./Starred.svelte";
    import Curated from "./Curated.svelte";
    import MyCollections from "./MyCollections.svelte";
    import CollectionPage from "./CollectionPage.svelte";
    import MakerSettings from "./MakerSettings.svelte";
    import MakerPage from "./MakerPage.svelte";
    import "./saved.css";

    type Tab =
        | { kind: "maker"; handle?: string }
        | { kind: "collection"; id: string; owner: boolean }
        | { kind: "mine" | "stars" | "settings" };
    export let visible: boolean;
    export let home: boolean;
    export let yours = false;
    export let onOpen: (card: DiscoverCard) => void;
    export let expanded = false;
    export let focus: { artifactId?: string; maker?: string } | undefined = undefined;

    let previous: typeof focus;
    let history: Tab[] = [];
    let panel: HTMLElement;
    let depth = 1;
    let reviewed: Pick<Entry, "kind" | "subjectId" | "version"> | undefined;
    let signedIn = false;
    $: w = savedWords($locale);
    $: tab = history[history.length - 1];
    $: expanded = !!tab;
    $: if (visible) {
        signedIn = localUserStore.isLogged();
        if (focus !== previous) {
            previous = focus;
            history = focus?.maker ? [{ kind: "maker", handle: focus.maker }] : [];
        }
        if ($requestedMaker) {
            push({ kind: "maker", handle: $requestedMaker });
            requestedMaker.set(undefined);
        }
    }

    function top() {
        void tick().then(() => {
            const list = panel?.closest(".list");
            if (list) list.scrollTop = 0;
        });
    }
    function push(next: Tab) {
        reviewed = undefined;
        history = [...history, next];
        if (next.kind === "stars") depth = 1;
        top();
    }
    function back() {
        history = history.slice(0, -1);
        top();
    }
    function showPublic({ id }: Collection) {
        push({ kind: "collection", id, owner: false });
    }
    function showMine({ id }: Collection) {
        push({ kind: "collection", id, owner: true });
    }
</script>

<div class="saved-gallery ph-no-capture" bind:this={panel}>
    {#if visible}
        {#if tab}
            <button type="button" class="text-action" data-testid="savedBack" on:click={back}>{w.back}</button>
            {#key tab}
                {#if tab.kind === "maker"}
                    <MakerPage handle={tab.handle} showCollection={showPublic} let:entry>
                        <ListedCard {entry} {onOpen} />
                    </MakerPage>
                {:else if tab.kind === "collection" && (signedIn || !tab.owner)}
                    <CollectionPage
                        id={tab.id}
                        owner={tab.owner}
                        {reviewed}
                        review={({ kind, subjectId, version }) => (reviewed = { kind, subjectId, version })}
                        forget={() => (reviewed = undefined)}
                        close={back}
                    />
                {:else if !signedIn}
                    <p>{w.signIn}</p>
                {:else if tab.kind === "stars"}
                    <Starred all showAll={() => push({ kind: "stars" })} {onOpen} bind:depth />
                {:else if tab.kind === "mine"}
                    <MyCollections show={showMine} />
                {:else if tab.kind === "settings"}
                    <MakerSettings preview={() => push({ kind: "maker" })} />
                {/if}
            {/key}
        {:else if home && signedIn}
            <Starred all={false} {yours} showAll={() => push({ kind: "stars" })} {onOpen} />
            {#if yours}
                <MyCollections compact show={showMine}>
                    <div class="between">
                        <h3>
                            <button type="button" data-testid="myCollections" on:click={() => push({ kind: "mine" })}
                                >{w.yourCollections}</button
                            >
                        </h3>
                        <button
                            type="button"
                            class="text-action"
                            data-testid="myMakerPage"
                            on:click={() => push({ kind: "settings" })}>{w.yourPage}</button
                        >
                    </div>
                </MyCollections>
            {/if}
        {/if}
    {/if}
</div>
<div class="results" hidden={expanded}>
    <slot />
</div>
{#if visible && home && !yours && !tab}
    <div class="saved-gallery ph-no-capture">
        <Curated show={showPublic} />
    </div>
{/if}

<style>
    h3 button {
        padding: 0;
        border: 0;
        background: transparent;
    }
    .results:not([hidden]) {
        display: contents;
    }
</style>
