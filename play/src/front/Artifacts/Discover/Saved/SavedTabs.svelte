<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import type { DiscoverCard } from "../api";
    import { signIn } from "../target";
    import ListedCard from "./ListedCard.svelte";
    import type { Collection } from "./api";
    import { requestedMaker, yoursRequest } from "./navigation";
    import { focusLost } from "./focus";
    import Starred from "./Starred.svelte";
    import Curated from "./Curated.svelte";
    import MyCollections from "./MyCollections.svelte";
    import CollectionPage from "./CollectionPage.svelte";
    import MakerPage from "./MakerPage.svelte";
    import YoursPage from "./YoursPage.svelte";
    import MadeAll from "./MadeAll.svelte";
    import "./saved.css";

    type Tab =
        | { kind: "maker"; handle?: string }
        | { kind: "collection"; id: string; owner: boolean }
        | { kind: "mine" | "stars" | "made" };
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
            // Also asked for from outside this panel: the keyboard only follows when it was in here
            push({ kind: "maker", handle: $requestedMaker }, !!panel?.contains(document.activeElement));
            requestedMaker.set(undefined);
        }
        // "Your page", from the avatar menu or your own card
        if (yours && $yoursRequest) {
            history = [];
            yoursRequest.set(false);
            top(false);
        }
    }

    function top(follow: boolean) {
        void tick().then(() => {
            const list = panel?.closest(".list");
            if (list) list.scrollTop = 0;
            // The control that led here is gone, so the keyboard goes to the start of what replaced it
            if (follow && focusLost())
                (panel?.querySelector<HTMLElement>('[data-testid="savedBack"]') ?? panel)?.focus({
                    preventScroll: true,
                });
        });
    }
    function push(next: Tab, follow = true) {
        history = [...history, next];
        if (next.kind === "stars") depth = 1;
        top(follow);
    }
    function back() {
        history = history.slice(0, -1);
        top(true);
    }
    function showPublic({ id }: Collection) {
        push({ kind: "collection", id, owner: false });
    }
    function showMine({ id }: Collection) {
        push({ kind: "collection", id, owner: true });
    }
</script>

<div class="saved-gallery ph-no-capture" tabindex="-1" bind:this={panel}>
    {#if visible}
        {#if tab}
            <!-- A collection draws its own way back, with its menu beside it. -->
            <!-- A person's page too, over its picture. -->
            {#if (tab.kind !== "collection" && tab.kind !== "maker") || (tab.kind === "collection" && !signedIn && tab.owner)}
                <button type="button" class="text-action" data-testid="savedBack" on:click={back}>{w.back}</button>
            {/if}
            {#key tab}
                {#if tab.kind === "maker"}
                    <MakerPage handle={tab.handle} {back} showCollection={showPublic} let:entry let:by>
                        <ListedCard {entry} {onOpen} {by} />
                    </MakerPage>
                {:else if tab.kind === "collection" && (signedIn || !tab.owner)}
                    <CollectionPage id={tab.id} owner={tab.owner} close={back} />
                {:else if !signedIn}
                    <p>{w.signIn}</p>
                {:else if tab.kind === "stars"}
                    <Starred all showAll={() => push({ kind: "stars" })} {onOpen} bind:depth />
                {:else if tab.kind === "mine"}
                    <MyCollections show={showMine} />
                {:else if tab.kind === "made"}
                    <MadeAll />
                {/if}
            {/key}
        {:else if home && signedIn}
            {#if yours}
                <!-- Yours is your page: you, your Bricks and what you made, then your stars and collections -->
                <YoursPage preview={() => push({ kind: "maker" })} seeAll={() => push({ kind: "made" })} />
            {/if}
            <Starred all={false} {yours} showAll={() => push({ kind: "stars" })} {onOpen} />
            {#if yours}
                <MyCollections compact show={showMine}>
                    <h3>
                        <button type="button" data-testid="myCollections" on:click={() => push({ kind: "mine" })}
                            >{w.yourCollections}</button
                        >
                    </h3>
                </MyCollections>
            {/if}
        {:else if home && yours}
            <div class="stack" data-testid="guestPage">
                <p>{w.signInPage}</p>
                <button type="button" class="primary" on:click={signIn}>{w.signInAction}</button>
            </div>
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
