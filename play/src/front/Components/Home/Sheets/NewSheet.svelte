<script lang="ts">
    import { openModal } from "svelte-modals";
    import LL from "../../../../i18n/i18n-svelte";
    import NewBrickDialog from "../../../Chat/Bricks/NewBrickDialog.svelte";
    import type { NewChatOption } from "../../../Chat/Components/Header/ChatHeaderNewMenu";
    import { getNewChatOptions } from "../../../Chat/Components/Header/ChatHeaderNewMenu";
    import { startNewChat } from "../../../Chat/Components/Header/startNewChat";
    import { openOrbitPage } from "../../../external-modules/admin-api/index";
    import { orbitInReachStore } from "../../../Home/OrbitReach";
    import { homeSheetStore } from "../../../Home/HomeSheets";
    import { openHomeTab } from "../../../Home/HomeTabs";
    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { inviteUserActivated, userIsConnected } from "../../../Stores/MenuStore";
    import HomeSheet from "../HomeSheet.svelte";
    import SheetAction from "../SheetAction.svelte";
    import { IconDoor, IconFolder, IconMessage, IconRobot, IconSearch, IconUserPlus, IconUsersGroup } from "@wa-icons";

    /** Everything one can start, behind one plus. */

    const chatStatus = gameManager.chatConnection.connectionStatus;
    const isMatrixGuest = gameManager.chatConnection.isGuest;

    $: words = $LL.home.create;
    $: chats = getNewChatOptions({
        isSignedIn: $userIsConnected,
        isMatrixGuest: $isMatrixGuest,
        chatStatus: $chatStatus,
        isPeopleListEnabled: gameManager.tryGetCurrentGameScene()?.room.isChatOnlineListEnabled ?? false,
    });
    $: orbit = $orbitInReachStore;

    function chat(option: NewChatOption) {
        homeSheetStore.set(undefined);
        openHomeTab("chats");
        startNewChat(option);
    }
    function brick() {
        homeSheetStore.set(undefined);
        openModal(NewBrickDialog);
    }
    function orbitPage(path: string) {
        homeSheetStore.set(undefined);
        openOrbitPage(path);
    }
</script>

<HomeSheet label={words.title()} title={words.title()}>
    <div class="uh-scroll">
        {#if chats.includes("newMessage")}
            <SheetAction
                icon={IconMessage}
                title={words.message()}
                hint={words.messageHint()}
                testId="openNewMessageButton"
                on:click={() => homeSheetStore.open({ kind: "search", query: "" })}
            />
        {/if}
        {#if chats.includes("newGroup")}
            <SheetAction
                icon={IconUsersGroup}
                title={words.group()}
                hint={words.groupHint()}
                testId="openCreateRoomModalButton"
                on:click={() => chat("newGroup")}
            />
        {/if}
        {#if $userIsConnected}
            <SheetAction
                icon={IconRobot}
                title={words.brick()}
                hint={words.brickHint()}
                testId="newBrick"
                on:click={brick}
            />
        {/if}
        {#if orbit}
            <SheetAction
                icon={IconDoor}
                title={words.room()}
                hint={words.roomHint()}
                testId="newRoom"
                on:click={() => orbitPage("/admin/rooms/new")}
            />
        {/if}
        {#if $inviteUserActivated}
            <SheetAction
                icon={IconUserPlus}
                title={words.invite()}
                hint={words.inviteHint()}
                testId="newInvite"
                on:click={() => homeSheetStore.open({ kind: "invite" })}
            />
        {/if}
        {#if chats.includes("findGroup")}
            <SheetAction
                icon={IconSearch}
                title={words.findGroup()}
                hint={words.findGroupHint()}
                testId="openFindGroupButton"
                on:click={() => chat("findGroup")}
            />
        {/if}
        {#if chats.includes("newFolder")}
            <SheetAction
                icon={IconFolder}
                title={words.folder()}
                hint={words.folderHint()}
                testId="openCreateFolderModalButton"
                on:click={() => chat("newFolder")}
            />
        {/if}
    </div>
</HomeSheet>
