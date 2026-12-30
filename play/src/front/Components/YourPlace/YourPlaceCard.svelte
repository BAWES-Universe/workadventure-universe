<script lang="ts">
    import { fly } from "svelte/transition";
    import { LL } from "../../../i18n/i18n-svelte";
    import { canOpenOrbit, requestOrbitPage } from "../../external-modules/admin-api/index";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { mapEditorModeStore } from "../../Stores/MapEditorStore";
    import { adminDashboardActivatedStore } from "../../Stores/MenuStore";
    import { mobileLayoutStore } from "../../Stores/MobileLayoutStore";
    import { closeYourPlaceCard, yourPlaceStore } from "../../Stores/YourPlaceStore";
    import { IconX } from "@wa-icons";

    $: canEdit = $yourPlaceStore ? gameManager.getCurrentGameScene().connection?.userCanEdit === true : false;
    // Members are invited in Orbit: no button where Orbit cannot be opened, rather than one that does nothing.
    $: canInvite = $adminDashboardActivatedStore && canOpenOrbit();

    function edit() {
        mapEditorModeStore.switchMode(true);
    }

    function invite() {
        if (!$yourPlaceStore) return;
        requestOrbitPage("room-members", { roomPath: new URL($yourPlaceStore.roomUrl).pathname });
    }
</script>

<!-- "This is your place": shown to its owner until they close it. On a phone it sits at the top, clear of the bar. -->
<div
    class="u-surface pointer-events-auto absolute z-[23] flex gap-3 rounded-2xl p-3 text-white {$mobileLayoutStore
        ? 'left-2 right-2 top-[calc(8px+env(safe-area-inset-top))] flex-col'
        : 'bottom-4 left-1/2 w-max max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center pl-5'}"
    role="region"
    aria-label={$LL.yourPlace.title()}
    data-testid="your-place-card"
    transition:fly={{ y: $mobileLayoutStore ? -40 : 40, duration: 250 }}
>
    <div class="min-w-0 {$mobileLayoutStore ? 'pr-9' : 'mr-3'}">
        <div class="text-sm font-bold">{$LL.yourPlace.title()}</div>
        {#if $yourPlaceStore?.membersOnly}
            <div class="text-xs text-white/70">{$LL.yourPlace.line()}</div>
        {/if}
    </div>
    <div class="flex gap-2">
        {#if canEdit}
            <button type="button" class="place-button bg-white/10 hover:bg-white/20" on:click={edit}>
                {$LL.yourPlace.edit()}
            </button>
        {/if}
        {#if canInvite}
            <button type="button" class="place-button bg-secondary hover:brightness-110" on:click={invite}>
                {$LL.yourPlace.invite()}
            </button>
        {/if}
    </div>
    <button
        type="button"
        class="flex h-8 w-8 flex-none items-center justify-center rounded-full text-white/80 hover:bg-white/10 {$mobileLayoutStore
            ? 'absolute right-2 top-2'
            : ''}"
        aria-label={$LL.yourPlace.close()}
        on:click={closeYourPlaceCard}
    >
        <IconX font-size="18" />
    </button>
</div>

<style lang="scss">
    .place-button {
        flex: 1;
        border-radius: 999px;
        padding: 0.5rem 1.25rem;
        font-size: 0.8rem;
        font-weight: 600;
        white-space: nowrap;
    }
</style>
