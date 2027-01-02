<script lang="ts">
    import { tick } from "svelte";
    import { locale } from "../../../../i18n/i18n-svelte";
    import { savedWords } from "../../../../i18n/savedGallery";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import type { DiscoverCard } from "../api";
    import { signIn } from "../target";
    import PageBar from "../PageBar.svelte";
    import { focusWayBack, keepPlace } from "../top";
    import ListedCard from "./ListedCard.svelte";
    import type { Collection } from "./api";
    import { requestedMaker, yoursRequest } from "./navigation";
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
        | { kind: "mine" | "stars" | "made" | "curated" };
    export let visible: boolean;
    export let home: boolean;
    export let yours = false;
    export let onOpen: (card: DiscoverCard) => void;
    export let expanded = false;
    export let focus: { artifactId?: string; maker?: string } | undefined = undefined;

    let previous: typeof focus;
    let history: Tab[] = [];
    // The way back to where each page was opened from, one for each page of the history
    let places: ((() => void) | undefined)[] = [];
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
            // A page opened from a link has no place behind it
            places = focus?.maker ? [undefined] : [];
        }
        if ($requestedMaker) {
            // Also asked for from outside this panel: the keyboard only follows when it was in here
            push({ kind: "maker", handle: $requestedMaker }, !!panel?.contains(document.activeElement));
            requestedMaker.set(undefined);
        }
        // "Your page", from the avatar menu or your own card
        if (yours && $yoursRequest) {
            history = [];
            places = [];
            yoursRequest.set(false);
            top(false);
        }
    }

    // Who the token on this device names. Another tab can sign in as somebody else, and what is on screen here was
    // read for the account before: it goes, and what the new one may see is read from the start
    const whose = () => {
        const token = localUserStore.getAuthToken();
        return token ? localUserStore.identifierOf(token) ?? token : "";
    };
    let account = whose();
    function stored() {
        const now = whose();
        if (now === account) return;
        account = now;
        history = [];
        places = [];
    }

    function top(follow: boolean) {
        void tick().then(() => {
            const list = panel?.closest(".list");
            if (list) list.scrollTop = 0;
            // The control that led here is gone, so the keyboard goes to the page's way back, which may be in the bar
            if (follow) focusWayBack(panel);
        });
    }
    function push(next: Tab, follow = true) {
        places = [...places, keepPlace(panel)];
        history = [...history, next];
        if (next.kind === "stars") depth = 1;
        top(follow);
    }
    function back() {
        const place = places[history.length - 1];
        places = places.slice(0, -1);
        history = history.slice(0, -1);
        // A page asked for from outside has no place behind it to go back to
        if (place) place();
        else top(true);
    }
    function pageName(page: Tab) {
        if (page.kind === "stars") return w.starred;
        if (page.kind === "mine") return w.yourCollections;
        if (page.kind === "made") return w.youMade;
        return page.kind === "curated" ? w.collections : "";
    }
    function showPublic({ id }: Collection) {
        push({ kind: "collection", id, owner: false });
    }
    function showMine({ id }: Collection) {
        push({ kind: "collection", id, owner: true });
    }
</script>

<svelte:window on:storage={stored} />

<div class="saved-gallery ph-no-capture" tabindex="-1" bind:this={panel}>
    {#key account}
        {#if visible}
            {#if tab}
                <!-- A person's page and a collection draw their own bar -->
                {#if (tab.kind !== "collection" && tab.kind !== "maker") || (tab.kind === "collection" && !signedIn && tab.owner)}
                    <PageBar {back} name={pageName(tab)} />
                {/if}
                {#key tab}
                    {#if tab.kind === "maker"}
                        <MakerPage handle={tab.handle} {back} showCollection={showPublic} let:entry let:by>
                            <ListedCard {entry} {onOpen} {by} />
                        </MakerPage>
                    {:else if tab.kind === "collection" && (signedIn || !tab.owner)}
                        <CollectionPage id={tab.id} owner={tab.owner} close={back} />
                    {:else if tab.kind === "curated"}
                        <Curated all show={showPublic} />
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
                        <h3 class="section">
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
    {/key}
</div>
<div class="results" hidden={expanded}>
    <slot />
</div>
{#if visible && home && !yours && !tab}
    <div class="saved-gallery ph-no-capture">
        <Curated show={showPublic} showAll={() => push({ kind: "curated" })} />
    </div>
{/if}

<style>
    h3 button {
        padding: 0;
        border: 0;
        background: transparent;
        /* The heading sits by what it introduces, and can still be tapped over its whole height */
        margin-block: -10px;
    }
    h3.section {
        margin-top: 18px;
    }
    .results:not([hidden]) {
        display: contents;
    }
</style>
