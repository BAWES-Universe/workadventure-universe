<script lang="ts">
    import { LL, locale } from "../../../i18n/i18n-svelte";
    import type { SpaceUserExtended } from "../../Space/SpaceInterface";
    import { IconUser } from "@wa-icons";

    /** Who is live on a broadcast we receive; at least one. */
    export let people: SpaceUserExtended[];

    $: picture = people[0].pictureStore;
    $: names = new Intl.ListFormat($locale, { style: "long", type: "conjunction" }).format(
        people.map((person) => person.name)
    );
</script>

<div
    class="flex items-center gap-3 rounded-2xl border border-[#fbbf24]/40 bg-[#fbbf24]/10 px-3 py-3"
    role="status"
    data-testid="broadcast-already-live"
>
    <span class="flex-none grid place-items-center w-10 h-10 rounded-full bg-white/10 overflow-hidden">
        {#if $picture}
            <img src={$picture} alt="" class="w-8 h-8 [image-rendering:pixelated]" draggable="false" />
        {:else}
            <IconUser font-size="22" aria-hidden="true" />
        {/if}
    </span>
    <div class="flex-1 min-w-0 leading-snug">
        <div class="text-sm font-bold break-words">
            {#if people.length === 1}
                {$LL.broadcast.live.alreadyLive({ name: names })}
            {:else}
                {$LL.broadcast.live.severalLive({ names })}
            {/if}
        </div>
        <div class="text-sm text-white/70">
            {people.length === 1 ? $LL.broadcast.live.alreadyLiveHint() : $LL.broadcast.live.severalLiveHint()}
        </div>
    </div>
</div>
