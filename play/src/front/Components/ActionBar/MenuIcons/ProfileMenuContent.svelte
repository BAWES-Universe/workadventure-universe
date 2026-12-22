<script lang="ts">
    import * as Sentry from "@sentry/svelte";
    import { AvailabilityStatus } from "@workadventure/messages";
    import { createEventDispatcher, onMount, setContext } from "svelte";
    import type { SvelteComponentTyped } from "svelte";
    import type { AreaData } from "@workadventure/map-editor";
    import { isAreaPropertyActive } from "@workadventure/map-editor";
    import { enableCameraSceneVisibilityStore } from "../../../Stores/MediaStore";

    import { gameManager } from "../../../Phaser/Game/GameManager";
    import { analyticsClient } from "../../../Administration/AnalyticsClient";
    import type { RightMenuItem } from "../../../Stores/MenuStore";
    import { SubMenusInterface, userIsConnected, showMenuItem, showSettingsPage } from "../../../Stores/MenuStore";
    import { LL } from "../../../../i18n/i18n-svelte";
    import { ENABLE_OPENID, SENTRY_DSN_FRONT } from "../../../Enum/EnvironmentVariable";
    import Woka from "../../Woka/WokaFromUserId.svelte";
    import Companion from "../../Companion/Companion.svelte";
    import ProfilIcon from "../../Icons/ProfilIcon.svelte";
    import CamSettingsIcon from "../../Icons/CamSettingsIcon.svelte";
    import SettingsIcon from "../../Icons/SettingsIcon.svelte";
    import DeskIcon from "../../Icons/DeskIcon.svelte";
    import { connectionManager } from "../../../Connection/ConnectionManager";
    import { getStatusInformation } from "../../../Utils/AvailabilityStatus";
    import ExternalComponents from "../../ExternalModules/ExternalComponents.svelte";
    import AvailabilityStatusList from "../AvailabilityStatus/AvailabilityStatusList.svelte";
    import type { RequestedStatus } from "../../../Rules/StatusRules/statusRules";
    import { loginSceneVisibleStore } from "../../../Stores/LoginSceneStore";
    import { LoginScene, LoginSceneName } from "../../../Phaser/Login/LoginScene";
    import { selectCharacterSceneVisibleStore } from "../../../Stores/SelectCharacterStore";
    import { SelectCharacterScene, SelectCharacterSceneName } from "../../../Phaser/Login/SelectCharacterScene";
    import { selectCompanionSceneVisibleStore } from "../../../Stores/SelectCompanionStore";
    import { SelectCompanionScene, SelectCompanionSceneName } from "../../../Phaser/Login/SelectCompanionScene";
    import { EnableCameraScene, EnableCameraSceneName } from "../../../Phaser/Login/EnableCameraScene";
    import ActionBarButton from "../ActionBarButton.svelte";
    import { localUserStore } from "../../../Connection/LocalUserStore";
    import { warningMessageStore } from "../../../Stores/ErrorStore";
    import { installApp } from "../../../Install/InstallWiring";
    import {
        pushAvailability,
        thisDeviceStateStore,
        updateThisDeviceState,
    } from "../../../Notification/Push/PushDevice";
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

    let hasPersonalDesk = false;
    let personalAreaData: AreaData | null = null;
    let isInsidePersonalDesk = false;

    // Check if user has a personal desk and if they're inside it
    function checkPersonalDesk() {
        const userUUID = localUserStore.getLocalUser()?.uuid;
        if (!userUUID) {
            hasPersonalDesk = false;
            personalAreaData = null;
            isInsidePersonalDesk = false;
            return;
        }

        const gameScene = gameManager.tryGetCurrentGameScene();
        if (!gameScene) {
            hasPersonalDesk = false;
            personalAreaData = null;
            isInsidePersonalDesk = false;
            return;
        }

        const gameMapFrontWrapper = gameScene.getGameMapFrontWrapper();
        const personalAreas =
            gameMapFrontWrapper.areasManager?.getAreasByPropertyType("personalAreaPropertyData") ?? [];

        // Find the user's personal area
        for (const area of personalAreas) {
            const property = area.areaData.properties
                .filter(isAreaPropertyActive)
                .find((property) => property.type === "personalAreaPropertyData");
            if (property && property.ownerId === userUUID) {
                hasPersonalDesk = true;
                personalAreaData = area.areaData;

                // Check if the current player is inside the personal desk
                const currentPlayer = gameScene.CurrentPlayer;
                if (currentPlayer && personalAreaData) {
                    isInsidePersonalDesk = gameMapFrontWrapper.isInsideAreaByCoordinates(
                        {
                            x: personalAreaData.x,
                            y: personalAreaData.y,
                            width: personalAreaData.width,
                            height: personalAreaData.height,
                        },
                        { x: currentPlayer.x, y: currentPlayer.y }
                    );
                } else {
                    isInsidePersonalDesk = false;
                }
                return;
            }
        }

        hasPersonalDesk = false;
        personalAreaData = null;
        isInsidePersonalDesk = false;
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

    function showWokaNameMenuItem() {
        return connectionManager.currentRoom?.opidWokaNamePolicy !== "force_opid";
    }

    function openEditNameScene() {
        loginSceneVisibleStore.set(true);
        gameManager.leaveGame(LoginSceneName, new LoginScene());
    }

    function openEditSkinScene() {
        selectCharacterSceneVisibleStore.set(true);
        gameManager.leaveGame(SelectCharacterSceneName, new SelectCharacterScene());
    }

    function openEditCompanionScene() {
        selectCompanionSceneVisibleStore.set(true);
        gameManager.leaveGame(SelectCompanionSceneName, new SelectCompanionScene());
    }

    function openEnableCameraScene() {
        enableCameraSceneVisibilityStore.showEnableCameraScene();
        gameManager.leaveGame(EnableCameraSceneName, new EnableCameraScene());
        analyticsClient.editCamera();
    }

    async function openFeedbackScene() {
        // Get the instance returned by `feedbackIntegration()`
        const feedbackIntegrationInstance = Sentry.feedbackIntegration({
            colorScheme: "system",
            showBranding: false,
            enableScreenshot: true,
            formTitle: $LL.actionbar.issueReport.formTitle(),
            emailLabel: $LL.actionbar.issueReport.emailLabel(),
            nameLabel: $LL.actionbar.issueReport.nameLabel(),
            messageLabel: $LL.actionbar.issueReport.descriptionLabel(),
            messagePlaceholder: $LL.actionbar.issueReport.descriptionPlaceholder(),
            submitButtonLabel: $LL.actionbar.issueReport.submitButtonLabel(),
            cancelButtonLabel: $LL.actionbar.issueReport.cancelButtonLabel(),
            confirmButtonLabel: $LL.actionbar.issueReport.confirmButtonLabel(),
            addScreenshotButtonLabel: $LL.actionbar.issueReport.addScreenshotButtonLabel(),
            removeScreenshotButtonLabel: $LL.actionbar.issueReport.removeScreenshotButtonLabel(),
            successMessageText: $LL.actionbar.issueReport.successMessageText(),
            removeHighlightText: $LL.actionbar.issueReport.removeHighlightText(),
            highlightToolText: $LL.actionbar.issueReport.highlightToolText(),
            hideToolText: $LL.actionbar.issueReport.hideToolText(),
            isRequiredLabel: "",
            onFormOpen: () => {
                // Disable the user inputs
                gameManager.getCurrentGameScene().userInputManager.disableControls("store");
                // Close the menu
                close();
            },
            onFormClose: () => {
                gameManager.getCurrentGameScene().userInputManager.restoreControls("store");
                // Remove the actor buttom from the DOM
                form?.close();
            },
            onSubmitSuccess: () => {
                gameManager.getCurrentGameScene().userInputManager.restoreControls("store");
                // Remove the actor buttom from the DOM
                form?.close();
            },
        });
        const form = await feedbackIntegrationInstance?.createForm();
        form?.appendToDom();
        form?.open();
    }

    const { canInstallStore } = installApp;

    function installFromMenu() {
        // The menu closes first: the browser's window, or the guide, opens over the game.
        close();
        void installApp.install("menu");
    }

    async function goToPersonalDesk() {
        // Close the menu
        close();

        // Walk to the personal desk using the GameScene method
        try {
            await gameManager.getCurrentGameScene()?.walkToPersonalDesk();
        } catch (error) {
            console.error("Error while walking to personal desk", error);
            warningMessageStore.addWarningMessage($LL.actionbar.personalDesk.errorMoving(), { closable: true });
        }
    }

    async function unclaimPersonalDesk() {
        if (!personalAreaData) {
            checkPersonalDesk();
            if (!personalAreaData) {
                warningMessageStore.addWarningMessage($LL.actionbar.personalDesk.errorNotFound(), { closable: true });
                return;
            }
        }

        try {
            const gameScene = gameManager.getCurrentGameScene();
            const mapEditorModeManager = gameScene.getMapEditorModeManager();
            if (!mapEditorModeManager) {
                warningMessageStore.addWarningMessage($LL.actionbar.personalDesk.errorUnclaiming(), { closable: true });
                return;
            }
            // Use unclaim personal area method of the map editor mode manager
            await mapEditorModeManager.unclaimPersonalArea(personalAreaData as unknown as AreaData);

            // Update local state to check if the personal desk is unclaimed
            checkPersonalDesk();

            // Send analytics event
            analyticsClient.unclaimPersonalDesk();

            // Close the menu
            close();
        } catch (error) {
            console.error("Error while unclaiming personal desk", error);
            warningMessageStore.addWarningMessage($LL.actionbar.personalDesk.errorUnclaiming(), { closable: true });
        }
    }
</script>

<ExternalComponents zone="menuTop" />
<AvailabilityStatusList statusInformation={getStatusInformation(statusToShow)} />
<HeaderMenuItem label={$LL.menu.sub.profile()} />
{#if showWokaNameMenuItem()}
    <ActionBarButton
        label={$LL.actionbar.profil()}
        chevron
        on:click={() => {
            openEditNameScene();
            analyticsClient.editName();
        }}
    >
        <ProfilIcon />
    </ActionBarButton>
{/if}
<ActionBarButton
    label={$LL.actionbar.woka()}
    chevron
    imageTile
    on:click={() => {
        openEditSkinScene();
        analyticsClient.editWoka();
    }}
>
    <Woka userId={-1} placeholderSrc="" customWidth="32px" />
</ActionBarButton>
<ActionBarButton
    label={$LL.actionbar.companion()}
    chevron
    imageTile
    on:click={() => {
        openEditCompanionScene();
        analyticsClient.editCompanion();
    }}
>
    <Companion userId={-1} placeholderSrc="../static/images/default-companion.png" width="32px" height="32px" />
</ActionBarButton>
{#if hasPersonalDesk}
    <ActionBarButton
        label={$LL.actionbar.personalDesk.label()}
        on:click={goToPersonalDesk}
        state={isInsidePersonalDesk ? "disabled" : "normal"}
        classList="group/btn-personal-desk"
    >
        <DeskIcon height="22" width="22" />
    </ActionBarButton>
    <ActionBarButton
        label={$LL.actionbar.personalDesk.unclaim()}
        on:click={unclaimPersonalDesk}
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
<ActionBarButton label={$LL.actionbar.editCamMic()} chevron on:click={openEnableCameraScene}>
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

{#if SENTRY_DSN_FRONT != undefined && connectionManager.currentRoom?.isIssueReportEnabled}
    <ActionBarButton label={$LL.actionbar.issueReport.menuAction()} chevron on:click={openFeedbackScene}>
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
    <button
        type="button"
        on:click={() => analyticsClient.logout()}
        on:click={() => connectionManager.logout()}
        class="u-menu-row u-danger group pointer-events-auto mb-0"
    >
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
