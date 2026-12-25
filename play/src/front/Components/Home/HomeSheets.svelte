<script lang="ts">
    import { onMount } from "svelte";
    import { fade } from "svelte/transition";
    import { chatSheetLayoutStore } from "../../Chat/ChatSheetStore";
    import { closeHomeSheet, homeSheetStore } from "../../Home/HomeSheets";
    import { askedToChatStore } from "../../Home/Requests";
    import { gameManager } from "../../Phaser/Game/GameManager";
    import { menuVisiblilityStore } from "../../Stores/MenuStore";
    import Menu from "../Menu/Menu.svelte";
    import ReadyPage from "./First/ReadyPage.svelte";
    import AskSheet from "./Sheets/AskSheet.svelte";
    import AvatarBuildPage from "./Sheets/AvatarBuildPage.svelte";
    import AvatarPage from "./Sheets/AvatarPage.svelte";
    import BackgroundSheet from "./Sheets/BackgroundSheet.svelte";
    import BlockSheet from "./Sheets/BlockSheet.svelte";
    import BlockedSheet from "./Sheets/BlockedSheet.svelte";
    import ChoiceSheet from "./Sheets/ChoiceSheet.svelte";
    import CompanionPage from "./Sheets/CompanionPage.svelte";
    import DevicesPage from "./Sheets/DevicesPage.svelte";
    import InviteSheet from "./Sheets/InviteSheet.svelte";
    import LivePage from "./Sheets/LivePage.svelte";
    import LogOutSheet from "./Sheets/LogOutSheet.svelte";
    import NameSheet from "./Sheets/NameSheet.svelte";
    import NewSheet from "./Sheets/NewSheet.svelte";
    import NewVersionSheet from "./Sheets/NewVersionSheet.svelte";
    import NoticeSheet from "./Sheets/NoticeSheet.svelte";
    import OpenPage from "./Sheets/OpenPage.svelte";
    import PeekSheet from "./Sheets/PeekSheet.svelte";
    import PersonMoreSheet from "./Sheets/PersonMoreSheet.svelte";
    import PersonSheet from "./Sheets/PersonSheet.svelte";
    import PlaceSheet from "./Sheets/PlaceSheet.svelte";
    import RequestsPage from "./Sheets/RequestsPage.svelte";
    import SearchPage from "./Sheets/SearchPage.svelte";
    import StatusSheet from "./Sheets/StatusSheet.svelte";
    import ToolsSheet from "./Sheets/ToolsSheet.svelte";
    import UniverseInviteRoleSheet from "./Sheets/UniverseInviteRoleSheet.svelte";
    import UniverseInviteSheet from "./Sheets/UniverseInviteSheet.svelte";
    import UniverseSheet from "./Sheets/UniverseSheet.svelte";
    import WaitingPage from "./Sheets/WaitingPage.svelte";

    /** What opens over everything, one at a time (HomeSheets.ts), over the settings when they are open. */

    $: view = $homeSheetStore;
    $: open = view !== undefined || $menuVisiblilityStore;

    // The keys written into it are not the avatar's.
    let held = false;
    $: hold(open);
    function hold(open: boolean) {
        const controls = gameManager.tryGetCurrentGameScene()?.userInputManager;
        if (open === held || !controls) return;
        held = open;
        if (open) controls.disableControls("store");
        else controls.restoreControls("store");
    }

    onMount(() => () => {
        closeHomeSheet();
        hold(false);
    });
</script>

{#if $menuVisiblilityStore}
    <div class="home-sheets screen-blocker" class:under={view !== undefined && !$chatSheetLayoutStore}>
        <Menu home />
    </div>
{/if}
{#if view}
    <div class="home-sheets screen-blocker" data-testid="homeSheets">
        <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
        <div class="uh-scrim" transition:fade={{ duration: 150 }} on:click={closeHomeSheet} />
        {#key view}
            {#if view.kind === "place"}
                <PlaceSheet />
            {:else if view.kind === "tools"}
                <ToolsSheet />
            {:else if view.kind === "peek"}
                <PeekSheet place={view.place} />
            {:else if view.kind === "new"}
                <NewSheet />
            {:else if view.kind === "invite"}
                <InviteSheet />
            {:else if view.kind === "person"}
                <PersonSheet person={view.person} />
            {:else if view.kind === "personMore"}
                <PersonMoreSheet person={view.person} said={view.said} />
            {:else if view.kind === "ask"}
                {#if $askedToChatStore.has(view.person.uuid)}
                    <WaitingPage person={view.person} />
                {:else}
                    <AskSheet person={view.person} />
                {/if}
            {:else if view.kind === "block"}
                <BlockSheet person={view.person} />
            {:else if view.kind === "blocked"}
                <BlockedSheet />
            {:else if view.kind === "choice"}
                <ChoiceSheet {view} />
            {:else if view.kind === "requests"}
                <RequestsPage />
            {:else if view.kind === "search"}
                <SearchPage {view} />
            {:else if view.kind === "live"}
                <LivePage {view} />
            {:else if view.kind === "open"}
                <OpenPage {view} />
            {:else if view.kind === "status"}
                <StatusSheet />
            {:else if view.kind === "name"}
                <NameSheet />
            {:else if view.kind === "avatar"}
                <AvatarPage />
            {:else if view.kind === "avatarBuild"}
                <AvatarBuildPage />
            {:else if view.kind === "companion"}
                <CompanionPage />
            {:else if view.kind === "devices"}
                <DevicesPage />
            {:else if view.kind === "ready"}
                <ReadyPage room={view.room} onReady={view.walkIn} onBack={closeHomeSheet} />
            {:else if view.kind === "notice"}
                <NoticeSheet notice={view.notice} />
            {:else if view.kind === "newVersion"}
                <NewVersionSheet wasInRoom={view.wasInRoom} />
            {:else if view.kind === "background"}
                <BackgroundSheet />
            {:else if view.kind === "universe"}
                <UniverseSheet universe={view.universe} role={view.role} />
            {:else if view.kind === "universeInvite"}
                <UniverseInviteSheet universe={view.universe} />
            {:else if view.kind === "universeInviteRole"}
                <UniverseInviteRoleSheet />
            {:else if view.kind === "logOut"}
                <LogOutSheet />
            {/if}
        {/key}
    </div>
{/if}

<style>
    /* Over the tabs (HomeNav.svelte), under the line that says what happened (HomeToast.svelte). */
    .home-sheets {
        position: fixed;
        inset: 0;
        z-index: 2002;
    }
    /* One window at a time in the middle of the screen: the settings wait behind the choice they opened. */
    .under {
        visibility: hidden;
        transition: visibility 0s 0.15s;
    }
</style>
