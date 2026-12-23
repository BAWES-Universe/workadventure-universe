<script lang="ts">
    import LL from "../../../i18n/i18n-svelte";
    import { homeSheetStore } from "../../Home/HomeSheets";
    import { openHomeTab } from "../../Home/HomeTabs";
    import { moodOf } from "../../Home/Mood";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { availabilityStatusStore } from "../../Stores/MediaStore";
    import WokaFromUserId from "../Woka/WokaFromUserId.svelte";

    /** Yourself, first in a list of the people online: how the others see you there. It opens You. */
    const name = gameManager.playerNameStore;

    $: mood = moodOf($availabilityStatusStore, $LL);

    function open() {
        homeSheetStore.set(undefined);
        openHomeTab("you");
    }
</script>

<div class="uh-row k">
    <button type="button" class="uh-who" data-testid="homeMe" on:click={open}>
        <span class="uh-pic m" aria-hidden="true">
            <WokaFromUserId userId={-1} placeholderSrc="" customWidth="32px" />
            <span class="uh-dot {mood.dot}" />
        </span>
        <span class="uh-grow">
            <span class="uh-t1">{$name}</span>
            <span class="uh-t2">{$LL.home.people.you()}{mood.dot === "" ? "" : ` · ${mood.word}`}</span>
        </span>
    </button>
</div>
