import * as Sentry from "@sentry/svelte";
import { get } from "svelte/store";
import type { AreaData } from "@workadventure/map-editor";
import { isAreaPropertyActive } from "@workadventure/map-editor";
import LL from "../../../../i18n/i18n-svelte";
import { analyticsClient } from "../../../Administration/AnalyticsClient";
import { connectionManager } from "../../../Connection/ConnectionManager";
import { localUserStore } from "../../../Connection/LocalUserStore";
import { SENTRY_DSN_FRONT } from "../../../Enum/EnvironmentVariable";
import { gameManager } from "../../../Phaser/Game/GameManager";
import { EnableCameraScene, EnableCameraSceneName } from "../../../Phaser/Login/EnableCameraScene";
import { LoginScene, LoginSceneName } from "../../../Phaser/Login/LoginScene";
import { SelectCharacterScene, SelectCharacterSceneName } from "../../../Phaser/Login/SelectCharacterScene";
import { SelectCompanionScene, SelectCompanionSceneName } from "../../../Phaser/Login/SelectCompanionScene";
import { homeNavShownStore } from "../../../Home/HomePanelStore";
import { homeSheetStore } from "../../../Home/HomeSheets";
import { warningMessageStore } from "../../../Stores/ErrorStore";
import { loginSceneVisibleStore } from "../../../Stores/LoginSceneStore";
import { enableCameraSceneVisibilityStore } from "../../../Stores/MediaStore";
import { selectCharacterSceneVisibleStore } from "../../../Stores/SelectCharacterStore";
import { selectCompanionSceneVisibleStore } from "../../../Stores/SelectCompanionStore";

/**
 * What the rows of the profile menu do (ProfileMenuContent.svelte), which the You tab does too (YouTab.svelte). In the
 * new home these open over the room; without it they are screens of their own, and the room is left for them.
 */

/** Some rooms take the name from the account: it can't be changed there. */
export function canEditName(): boolean {
    return connectionManager.currentRoom?.opidWokaNamePolicy !== "force_opid";
}

export function editName(): void {
    analyticsClient.editName();
    if (get(homeNavShownStore)) {
        homeSheetStore.open({ kind: "name" });
        return;
    }
    loginSceneVisibleStore.set(true);
    gameManager.leaveGame(LoginSceneName, new LoginScene());
}

export function editAvatar(): void {
    analyticsClient.editWoka();
    if (get(homeNavShownStore)) {
        homeSheetStore.open({ kind: "avatar" });
        return;
    }
    selectCharacterSceneVisibleStore.set(true);
    gameManager.leaveGame(SelectCharacterSceneName, new SelectCharacterScene());
}

export function editCompanion(): void {
    analyticsClient.editCompanion();
    if (get(homeNavShownStore)) {
        homeSheetStore.open({ kind: "companion" });
        return;
    }
    selectCompanionSceneVisibleStore.set(true);
    gameManager.leaveGame(SelectCompanionSceneName, new SelectCompanionScene());
}

export function editCameraAndMicrophone(): void {
    analyticsClient.editCamera();
    if (get(homeNavShownStore)) {
        homeSheetStore.open({ kind: "devices" });
        return;
    }
    enableCameraSceneVisibilityStore.showEnableCameraScene();
    gameManager.leaveGame(EnableCameraSceneName, new EnableCameraScene());
}

export function logOut(): void {
    analyticsClient.logout();
    connectionManager.logout();
}

export interface PersonalDesk {
    area: AreaData;
    /** The player stands in it. */
    inside: boolean;
}

/** The player's own desk in the room on screen, if they have one there. */
export function findPersonalDesk(): PersonalDesk | undefined {
    const uuid = localUserStore.getLocalUser()?.uuid;
    const scene = gameManager.tryGetCurrentGameScene();
    if (!uuid || !scene) return undefined;
    const map = scene.getGameMapFrontWrapper();
    const area = (map.areasManager?.getAreasByPropertyType("personalAreaPropertyData") ?? []).find((area) =>
        area.areaData.properties
            .filter(isAreaPropertyActive)
            .some((property) => property.type === "personalAreaPropertyData" && property.ownerId === uuid)
    )?.areaData;
    if (!area) return undefined;
    const player = scene.CurrentPlayer;
    const { x, y, width, height } = area;
    return {
        area,
        inside: player ? map.isInsideAreaByCoordinates({ x, y, width, height }, { x: player.x, y: player.y }) : false,
    };
}

export async function walkToPersonalDesk(): Promise<void> {
    try {
        await gameManager.getCurrentGameScene()?.walkToPersonalDesk();
    } catch (error) {
        console.error("Error while walking to personal desk", error);
        warningMessageStore.addWarningMessage(get(LL).actionbar.personalDesk.errorMoving(), { closable: true });
    }
}

/** Gives the player's own desk back. Says whether it was. */
export async function unclaimPersonalDesk(): Promise<boolean> {
    const words = get(LL).actionbar.personalDesk;
    const desk = findPersonalDesk();
    if (!desk) {
        warningMessageStore.addWarningMessage(words.errorNotFound(), { closable: true });
        return false;
    }
    try {
        const editor = gameManager.getCurrentGameScene().getMapEditorModeManager();
        if (!editor) {
            warningMessageStore.addWarningMessage(words.errorUnclaiming(), { closable: true });
            return false;
        }
        await editor.unclaimPersonalArea(desk.area);
        analyticsClient.unclaimPersonalDesk();
        return true;
    } catch (error) {
        console.error("Error while unclaiming personal desk", error);
        warningMessageStore.addWarningMessage(words.errorUnclaiming(), { closable: true });
        return false;
    }
}

export function canReportProblem(): boolean {
    return SENTRY_DSN_FRONT != undefined && Boolean(connectionManager.currentRoom?.isIssueReportEnabled);
}

/** Opens the form a problem is reported with, over the page. */
export async function reportProblem(onOpen?: () => void): Promise<void> {
    const words = get(LL).actionbar.issueReport;
    // Without a room on screen there are no keys of the game to hold back.
    const controls = () => gameManager.tryGetCurrentGameScene()?.userInputManager;
    const over = () => {
        controls()?.restoreControls("store");
        // Remove the actor button from the DOM
        form?.close();
    };
    const feedbackIntegrationInstance = Sentry.feedbackIntegration({
        colorScheme: "system",
        showBranding: false,
        enableScreenshot: true,
        formTitle: words.formTitle(),
        emailLabel: words.emailLabel(),
        nameLabel: words.nameLabel(),
        messageLabel: words.descriptionLabel(),
        messagePlaceholder: words.descriptionPlaceholder(),
        submitButtonLabel: words.submitButtonLabel(),
        cancelButtonLabel: words.cancelButtonLabel(),
        confirmButtonLabel: words.confirmButtonLabel(),
        addScreenshotButtonLabel: words.addScreenshotButtonLabel(),
        removeScreenshotButtonLabel: words.removeScreenshotButtonLabel(),
        successMessageText: words.successMessageText(),
        removeHighlightText: words.removeHighlightText(),
        highlightToolText: words.highlightToolText(),
        hideToolText: words.hideToolText(),
        isRequiredLabel: "",
        onFormOpen: () => {
            controls()?.disableControls("store");
            onOpen?.();
        },
        onFormClose: over,
        onSubmitSuccess: over,
    });
    const form = await feedbackIntegrationInstance?.createForm();
    form?.appendToDom();
    form?.open();
}
