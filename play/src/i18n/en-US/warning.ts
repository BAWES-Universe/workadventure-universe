import type { BaseTranslation } from "../i18n-types";

const warning: BaseTranslation = {
    title: "Warning!",
    content: `This world is close to its limit!. You can upgrade its capacity <a href="{upgradeLink}" target="_blank">here</a>`,
    limit: "This world is close to its limit!",
    accessDenied: {
        camera: "Camera access denied. Click here and check your browser permissions.",
        screenSharing: "Screen sharing denied. Click here and check your browser permissions.",
        teleport: "You have no right to teleport to this user.",
        room: "Room access denied. You are not allowed to enter this room.",
    },
    importantMessage: "Important message",
    connectionLost: "Connection lost. Reconnecting...",
    connectionLostTitle: "Connection lost",
    connectionLostSubtitle: "Reconnecting",
    reconnectingTitle: "Reconnecting",
    reconnectingDetails: "Getting you back in",
    offlineTitle: "You're offline",
    offlineDetails: "We'll reconnect as soon as you're back online",
    backIn: "Back in",
    reload: "Reload",
    newVersion: {
        title: "Universe just got an update",
        countdown: "Refreshing in {seconds:number}s to load the latest version",
        manual: "Refresh to load the latest version",
        refreshNow: "Refresh now",
    },
    membersOnly: {
        back: "Back to {room}",
        backToLastRoom: "Back to the last room",
        startRoom: "Go to the start room",
    },
    waitingConnectionTitle: "Waiting for connection",
    waitingConnectionSubtitle: "Connecting",
    megaphoneNeeds: "To use the megaphone, you must activate your camera or your microphone or share your screen.",
    mapEditorShortCut: "There was an error while trying to open the map editor.",
    mapEditorNotEnabled: "The map editor is not enabled on this world.",
    popupBlocked: {
        title: "Popup blocked",
        content: "Please allow popups for this website in your browser settings.",
        done: "Ok",
    },
    cameraStalled:
        "Your camera stopped sending images, so it was turned off. Another application may be using it. Turn it on again to retry.",
    backgroundProcessing: {
        failedToApply: "Failed to apply background effects",
        notSupportedOnThisBrowser: "Background effects can't run on this device",
    },
    browserNotSupported: {
        title: "😢 Browser Not Supported",
        message: "Your browser ({browserName}) is no longer supported by Universe.",
        description: "Your browser is too old to run Universe. Please update to the latest version to continue.",
        whatToDo: "What can you do?",
        option1: "Update {browserName} to the latest version",
        option2: "Leave Universe and use a different browser",
        updateBrowser: "Update Browser",
        leave: "Leave",
    },
};

export default warning;
