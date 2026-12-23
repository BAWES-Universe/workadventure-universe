<script lang="ts">
    import { onDestroy } from "svelte";
    import DailyPublishing from "../DailyPublishing/DailyPublishing.svelte";
    import type { ShareResult } from "../DailyPublishing/calendar";
    import { locale } from "../../../i18n/i18n-svelte";
    import { discoverWords } from "../../../i18n/discover";
    import LibraryTab from "../Library/LibraryTab.svelte";
    import LeftNote from "../Library/LeftNote.svelte";
    import { openTeamCopy } from "../Library/open";
    import { libraryDestination } from "../Library/state";
    import { homeNavShownStore } from "../../Home/HomePanelStore";
    import { destination, inDiscover } from "./open";
    import type { DiscoverCard } from "./api";
    import { openCard } from "./target";
    import SavedTabs from "./Saved/SavedTabs.svelte";
    import Discover from "./Discover.svelte";

    export let visible: boolean;
    let expanded = false;
    let opening = false;
    let failure: "offline" | "gone" | undefined;
    async function openSaved(card: DiscoverCard) {
        if (opening) return;
        opening = true;
        failure = undefined;
        try {
            await openCard(card);
        } catch (error) {
            if (visible && tab === "yours")
                failure = (error as { status?: number })?.status === 404 ? "gone" : "offline";
        } finally {
            // eslint-disable-next-line require-atomic-updates -- A second tap returns until this open finishes.
            opening = false;
        }
    }
    let shell: DailyPublishing;
    let tab: "yours" | "discover" | "library" = "yours";
    let focus: { artifactId?: string; maker?: string } | undefined;
    let libraryTeam: string | undefined;
    export function shared(result: ShareResult, date?: string) {
        return shell.shared(result, date);
    }
    $: if (visible && $destination && !$homeNavShownStore) {
        focus = $destination;
        tab = "discover";
        destination.set(undefined);
    }
    $: if (visible && $libraryDestination) {
        libraryTeam = $libraryDestination.teamId;
        tab = "library";
        libraryDestination.set(undefined);
    }
    $: if (tab !== "discover") focus = undefined;
    $: if (tab !== "yours" || !visible) failure = undefined;
    $: inDiscover.set(tab === "discover");
    onDestroy(() => inDiscover.set(false));
</script>

<!-- With the tabs, Discover is one of them and a team's Library is on its universe's page: here is only what is yours. -->
<DailyPublishing
    bind:this={shell}
    {visible}
    bind:tab
    onlyYours={$homeNavShownStore}
    savedExpanded={expanded && tab === "yours"}
    {openTeamCopy}
>
    <svelte:fragment slot="saved">
        <LeftNote visible={visible && tab === "yours"} />
        {#if failure}<p role="alert">{discoverWords($locale)[failure]}</p>{/if}
        <SavedTabs {visible} home yours onOpen={openSaved} bind:expanded />
    </svelte:fragment>
    <Discover slot="discover" {visible} {focus} />
    <LibraryTab
        slot="library"
        visible={visible && tab === "library"}
        teamId={libraryTeam}
        on:yours={() => (tab = "yours")}
    />
</DailyPublishing>
