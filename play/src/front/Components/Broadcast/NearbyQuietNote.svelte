<script lang="ts">
    import { fly } from "svelte/transition";
    import LL from "../../../i18n/i18n-svelte";
    import { liveBroadcastersStore, nearbyTalkVolumeStore } from "../../Stores/LiveBroadcastersStore";
    import { streamableCollectionStore } from "../../Stores/StreamableCollectionStore";
    import { blackListManager } from "../../WebRtc/BlackListManager";
    import { isNearbyTalk } from "./nearbyTalk";
    import { IconVolume } from "@wa-icons";

    // The people we are talking with who are turned down right now, once each (a screen share is a second box).
    $: quieter = [
        ...new Map(
            [...$streamableCollectionStore.values()]
                .filter(
                    (box) =>
                        isNearbyTalk(box, $liveBroadcastersStore) && !blackListManager.isBlackListed(box.spaceUser.uuid)
                )
                .map((box) => [box.spaceUser.spaceUserId, box.spaceUser.name])
        ).values(),
    ];
    $: live = $liveBroadcastersStore[0]?.name;
    $: text =
        $nearbyTalkVolumeStore >= 1 || !live || quieter.length === 0
            ? undefined
            : quieter.length === 1
            ? $LL.broadcast.quieter.one({ name: quieter[0], live })
            : $LL.broadcast.quieter.many({ live });
</script>

{#if text}
    <!-- Says why nearby talk is quieter, for as long as it is. Nothing to press, and taps go to the map. -->
    <div class="pointer-events-none flex-none flex justify-center px-3 py-2">
        <div
            class="u-surface flex items-center gap-2 max-w-full rounded-full py-2 ps-3 pe-4 text-sm font-semibold text-white"
            role="status"
            transition:fly={{ y: -12, duration: 180 }}
            data-testid="nearby-quiet-note"
        >
            <IconVolume class="flex-none text-[#fbbf24] rtl:-scale-x-100" font-size="17" aria-hidden="true" />
            <span><bdi>{text}</bdi></span>
        </div>
    </div>
{/if}
