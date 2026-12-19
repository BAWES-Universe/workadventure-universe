<script lang="ts">
    import { onDestroy } from "svelte";
    import DailyPublishing from "../DailyPublishing/DailyPublishing.svelte";
    import type { ShareResult } from "../DailyPublishing/calendar";
    import { destination, inDiscover } from "./open";
    import Discover from "./Discover.svelte";

    export let visible: boolean;
    let shell: DailyPublishing;
    let tab: "yours" | "discover" | "library" = "yours";
    let focus: { artifactId?: string; maker?: string } | undefined;
    export function shared(result: ShareResult, date?: string) {
        return shell.shared(result, date);
    }
    $: if (visible && $destination) {
        focus = $destination;
        tab = "discover";
        destination.set(undefined);
    }
    $: if (tab !== "discover") focus = undefined;
    $: inDiscover.set(tab === "discover");
    onDestroy(() => inDiscover.set(false));
</script>

<DailyPublishing bind:this={shell} {visible} bind:tab>
    <Discover slot="discover" {visible} {focus} />
</DailyPublishing>
