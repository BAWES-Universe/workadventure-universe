<script lang="ts">
    import { AvailabilityStatus } from "@workadventure/messages";
    import LL from "../../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { moodOf } from "../../../Home/Mood";
    import { resetAllStatusStoreExcept } from "../../../Rules/StatusRules/statusChangerFunctions";
    import type { RequestedStatus } from "../../../Rules/StatusRules/statusRules";
    import { availabilityStatusStore } from "../../../Stores/MediaStore";
    import { getStatusInformation } from "../../../Utils/AvailabilityStatus";
    import HomeSheet from "../HomeSheet.svelte";
    import { IconCheck } from "@wa-icons";

    /** What others are told about you right now. */

    const CHOICES: Array<RequestedStatus | AvailabilityStatus.ONLINE> = [
        AvailabilityStatus.ONLINE,
        AvailabilityStatus.BUSY,
        AvailabilityStatus.BACK_IN_A_MOMENT,
        AvailabilityStatus.DO_NOT_DISTURB,
    ];

    function choose(status: RequestedStatus | AvailabilityStatus.ONLINE) {
        resetAllStatusStoreExcept(status === AvailabilityStatus.ONLINE ? null : status);
        homeSheetStore.back();
    }
</script>

<HomeSheet label={$LL.home.you.yourStatus()} title={$LL.home.you.yourStatus()}>
    <div class="uh-box" role="radiogroup" aria-label={$LL.home.you.yourStatus()}>
        {#each getStatusInformation(CHOICES) as { AvailabilityStatus: status, label } (status)}
            <button
                type="button"
                class="uh-row k"
                role="radio"
                aria-checked={$availabilityStatusStore === status}
                data-testid="statusChoice"
                on:click={() => choose(status)}
            >
                <span class="status-dot" style="background: {moodOf(status, $LL).color}" />
                <span class="uh-grow uh-t1">{label}</span>
                {#if $availabilityStatusStore === status}<IconCheck font-size="20" />{/if}
            </button>
        {/each}
    </div>
</HomeSheet>

<style>
    .uh-box {
        flex: none;
        margin-bottom: 8px;
    }
    .status-dot {
        flex: none;
        width: 12px;
        height: 12px;
        margin: 0 5px;
        border-radius: 6px;
    }
</style>
