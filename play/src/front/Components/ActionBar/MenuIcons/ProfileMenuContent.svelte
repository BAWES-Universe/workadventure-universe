<script lang="ts">
    import { AvailabilityStatus } from "@workadventure/messages";
    import { createEventDispatcher, onMount, setContext } from "svelte";
    import type { SvelteComponentTyped } from "svelte";

    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import type { RightMenuItem } from "../../../Stores/MenuStore";
    import { SubMenusInterface, userIsConnected, showMenuItem, showSettingsPage } from "../../../Stores/MenuStore";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { ENABLE_OPENID } from "../../../Enum/EnvironmentVariable";
    import Woka from "../../Woka/WokaFromUserId.svelte";
    import Companion from "../../Companion/Companion.svelte";
    import ProfilIcon from "../../Icons/ProfilIcon.svelte";
    import CamSettingsIcon from "../../Icons/CamSettingsIcon.svelte";
    import SettingsIcon from "../../Icons/SettingsIcon.svelte";
    import DeskIcon from "../../Icons/DeskIcon.svelte";
    import { getStatusInformation } from "../../../Utils/AvailabilityStatus";
    import ExternalComponents from "../../ExternalModules/ExternalComponents.svelte";
    import AvailabilityStatusList from "../AvailabilityStatus/AvailabilityStatusList.svelte";
    import type { RequestedStatus } from "../../../Rules/StatusRules/statusRules";
    import ActionBarButton from "../ActionBarButton.svelte";
    import { installApp } from "../../../Install/InstallWiring";
    import {
        pushAvailability,
        thisDeviceStateStore,
        updateThisDeviceState,
    } from "../../../Notification/Push/PushDevice";
    import type { PersonalDesk } from "./ProfileActions";
    import {
        canEditName,
        canReportProblem,
        editAvatar,
        editCameraAndMicrophone,
        editCompanion,
        editName,
        findPersonalDesk,
        logOut,
        reportProblem,
        unclaimPersonalDesk,
        walkToPersonalDesk,
    } from "./ProfileActions";
    import ContextualMenuItems from "./ContextualMenuItems.svelte";
    import HeaderMenuItem from "./HeaderMenuItem.svelte";
    import AdditionalMenuItems from "./AdditionalMenuItems.svelte";
    import { IconBell, IconBug, IconDownload, IconLogout } from "@wa-icons";

    /** The rows of the profile menu (ProfileMenu.svelte), which the You tab shows too (YouTab.svelte). */

    /** The buttons of the bar that do not fit in it, or are not in it. */
    export let barItems: RightMenuItem<SvelteComponentTyped>[] = [];
    /** Follow, Lock, sharing the screen: here when the bar is too small to hold them. */
    export let contextualItems = true;

    // The ActionBarButton component is displayed differently in the profile menu.
    // We use the context to decide how to render it.
    setContext("profileMenu", true);
    setContext("inMenu", true);

    /** A row that opens something, or walks the player away, asks the menu to close. */
    const dispatch = createEventDispatcher<{ close: void }>();
    function close() {
        dispatch("close");
    }

    // Only where this browser can show notifications at all (an iPhone tab can, from the Home Screen).
    const canShowNotifications = typeof Notification !== "undefined" || pushAvailability() === "iphone-tab";

    let desk: PersonalDesk | undefined;
    function checkPersonalDesk() {
        desk = findPersonalDesk();
    }

    // The rows are on the page only while the menu, or the You tab, is open.
    onMount(() => {
        // The browser's notification answer can change in its own settings: read it again each time
        updateThisDeviceState();
        checkPersonalDesk();
        const checkInterval = setInterval(checkPersonalDesk, 2000);
        return () => clearInterval(checkInterval);
    });

    const statusToShow: Array<RequestedStatus | AvailabilityStatus.ONLINE> = [
        AvailabilityStatus.ONLINE,
        AvailabilityStatus.BUSY,
        AvailabilityStatus.BACK_IN_A_MOMENT,
        AvailabilityStatus.DO_NOT_DISTURB,
    ];

    const { canInstallStore } = installApp;

    function installFromMenu() {
        // The menu closes first: the browser's window, or the guide, opens over the game.
        close();
        void installApp.install("menu");
    }

    async function goToDesk() {
        close();
        await walkToPersonalDesk();
    }

    async function unclaimDesk() {
        if (!(await unclaimPersonalDesk())) return;
        checkPersonalDesk();
        close();
    }
</script>

<ExternalComponents zone="menuTop" />
<AvailabilityStatusList statusInformation={getStatusInformation(statusToShow)} />
<HeaderMenuItem label={$LL.menu.sub.profile()} />
{#if canEditName()}
    <ActionBarButton label={$LL.actionbar.profil()} chevron on:click={editName}>
        <ProfilIcon />
    </ActionBarButton>
{/if}
<ActionBarButton label={$LL.actionbar.woka()} chevron imageTile on:click={editAvatar}>
    <Woka userId={-1} placeholderSrc="" customWidth="32px" />
</ActionBarButton>
<ActionBarButton label={$LL.actionbar.companion()} chevron imageTile on:click={editCompanion}>
    <Companion userId={-1} placeholderSrc="../static/images/default-companion.png" width="32px" height="32px" />
</ActionBarButton>
{#if desk}
    <ActionBarButton
        label={$LL.actionbar.personalDesk.label()}
        on:click={goToDesk}
        state={desk.inside ? "disabled" : "normal"}
        classList="group/btn-personal-desk"
    >
        <DeskIcon height="22" width="22" />
    </ActionBarButton>
    <ActionBarButton
        label={$LL.actionbar.personalDesk.unclaim()}
        on:click={unclaimDesk}
        classList="group/btn-personal-desk"
    >
        <DeskIcon height="22" width="22" />
    </ActionBarButton>
{/if}
<!--                                <button-->
<!--                                    class="group flex p-2 gap-2 items-center hover:bg-white/10 transition-all cursor-pointer font-bold text-sm w-full pointer-events-auto text-left rounded"-->
<!--                                >-->
<!--                                    <div-->
<!--                                        class="transition-all w-6 h-6 aspect-square text-center flex items-center justify-center"-->
<!--                                    >-->
<!--                                        <AchievementIcon />-->
<!--                                    </div>-->
<!--                                    <div class="text-left flex items-center">{$LL.actionbar.quest()}</div>-->
<!--                                </button>-->
<HeaderMenuItem label={$LL.menu.sub.settings()} />
<ActionBarButton label={$LL.actionbar.editCamMic()} chevron on:click={editCameraAndMicrophone}>
    <CamSettingsIcon />
</ActionBarButton>
{#if canShowNotifications}
    <!-- On, Off or Blocked for this device; opens Settings > Notifications. -->
    <ActionBarButton
        label={$LL.menu.settings.tabs.notifications()}
        chevron
        dataTestId="notifications-menu-row"
        on:click={() => {
            showSettingsPage("notifications");
            close();
        }}
    >
        <IconBell font-size="22" />
        <span slot="end" class="u-menu-hint">{$LL.notification.push.menu[$thisDeviceStateStore]()}</span>
    </ActionBarButton>
{/if}

{#if $canInstallStore}
    <!-- Hidden inside the installed app, and where the browser cannot install (Firefox on a computer). -->
    <ActionBarButton label={$LL.install.menuRow()} chevron on:click={installFromMenu}>
        <IconDownload font-size="22" />
        <span slot="end" class="u-menu-hint">{$LL.install.menuRowHint()}</span>
    </ActionBarButton>
{/if}

{#if canReportProblem()}
    <ActionBarButton label={$LL.actionbar.issueReport.menuAction()} chevron on:click={() => reportProblem(close)}>
        <IconBug font-size="22" />
    </ActionBarButton>
{/if}

<ActionBarButton
    label={$LL.actionbar.allSettings()}
    chevron
    on:click={() => {
        showMenuItem(SubMenusInterface.settings);
        analyticsClient.openedMenu();
        close();
    }}
>
    <SettingsIcon />
</ActionBarButton>

{#if contextualItems}
    <div class="@sm/actions:hidden items-center">
        <!-- Hidden by CSS when the contextual items render nothing (it is then the only child). -->
        <div class="u-menu-divider contextual-divider" />
        <ContextualMenuItems />
    </div>
{/if}

<AdditionalMenuItems menu="profileMenu" />

{#each barItems as button (button.id)}
    <svelte:component this={button.component} {...button.props} />
{/each}

{#if ENABLE_OPENID && $userIsConnected}
    <div class="u-menu-divider" />
    <button type="button" on:click={logOut} class="u-menu-row u-danger group pointer-events-auto mb-0">
        <span class="u-menu-tile">
            <IconLogout height="20" width="20" />
        </span>
        <span class="u-menu-label">{$LL.menu.profile.logout()}</span>
    </button>
{/if}

<style>
    .contextual-divider:last-child {
        display: none;
    }
</style>
