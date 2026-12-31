<script lang="ts">
    import { onDestroy } from "svelte";
    import type { Unsubscriber } from "svelte/store";
    import { whenGameScene } from "../../Phaser/Game/WhenGameScene";
    import Woka from "../Woka/Woka.svelte";

    /** A Brick's picture on a round frame: kept once found, so it stays after the Brick has walked off the map. */
    export let userId: number;
    export let name: string;
    export let size = 44;

    let picture: string | undefined;
    let shownFor: number | undefined;
    let unsubscribe: Unsubscriber | undefined;

    $: if (userId !== shownFor) show(userId);

    function show(id: number) {
        shownFor = id;
        picture = undefined;
        unsubscribe?.();
        unsubscribe = whenGameScene((scene) =>
            scene.MapPlayersByKey.getNestedStore(id, (player) => player.pictureStore)?.subscribe((source) => {
                if (source) picture = source;
            })
        );
    }

    onDestroy(() => unsubscribe?.());
</script>

<span
    class="grid flex-none place-items-center overflow-hidden rounded-full bg-[#1f3a5f]"
    style:width="{size}px"
    style:height="{size}px"
    aria-hidden="true"
>
    {#if picture}
        <Woka src={picture} customWidth="{Math.round(size * 0.8)}px" />
    {:else}
        <span class="text-base font-bold uppercase text-white">{name.charAt(0)}</span>
    {/if}
</span>
