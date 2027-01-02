import type { Readable, Writable } from "svelte/store";
import { derived, get, readable, writable } from "svelte/store";
import deepEqual from "fast-deep-equal";
import { AvailabilityStatus } from "@workadventure/messages";
import * as Sentry from "@sentry/svelte";
import { AbortError } from "@workadventure/shared-utils/src/Abort/AbortError";
import { localUserStore } from "../Connection/LocalUserStore";
import { isAndroid, isIOS, isSafari } from "../WebRtc/DeviceUtils";
import type { ObtainedMediaStreamConstraints } from "../WebRtc/P2PMessages/ConstraintMessage";
import { SoundMeter } from "../Phaser/Components/SoundMeter";
import { findNewMediaDevices, listLacksNamesFor, rememberMediaDevices } from "../Utils/NewMediaDevices";
import type { RequestedStatus } from "../Rules/StatusRules/statusRules";
import { statusChanger } from "../Components/ActionBar/AvailabilityStatus/statusChanger";
import {
    BackgroundProcessingUnsupportedError,
    createBackgroundTransformer,
    type BackgroundTransformer,
    type BackgroundConfig,
    type BackgroundMode,
} from "../WebRtc/BackgroundProcessor/createBackgroundTransformer";
import { waitForFirstVideoFrame } from "../WebRtc/BackgroundProcessor/waitForFirstVideoFrame";
import { NoiseSuppressionTransformer } from "../WebRtc/NoiseSuppression/NoiseSuppressionTransformer";
import { retryPlanFor } from "../WebRtc/CameraHelp";
import { LL } from "../../i18n/i18n-svelte";
import { callHasMicrophone, onCallLettingGoOfMicrophone } from "../Space/CallMicGate";
import { MediaStreamConstraintsError } from "./Errors/MediaStreamConstraintsError";
import { BrowserTooOldError } from "./Errors/BrowserTooOldError";
import { errorStore, warningMessageStore } from "./ErrorStore";
import { WebviewOnOldIOS } from "./Errors/WebviewOnOldIOS";

import { createSilentStore } from "./SilentStore";
import { privacyShutdownStore } from "./PrivacyShutdownStore";
import { inExternalServiceStore, myCameraStore, myMicrophoneStore, proximityMeetingStore } from "./MyMediaStore";
import { userMovingStore } from "./GameStore";
import { hideHelpCameraSettings } from "./HelpSettingsStore";
import {
    cameraWasRefused,
    clearCameraRefused,
    clearMicrophoneRefused,
    markCameraRefused,
    markMicrophoneRefused,
    microphoneWasRefused,
    setCameraRetryHandler,
} from "./CameraRetryStore";
import { isLiveStreamingStore } from "./IsStreamingStore";
import { videoStreamElementsStore } from "./PeerStore";
import { bubbleMatesStore } from "./CurrentPlayerGroupStore";
import { phoneMicrophoneCanRest } from "./PhoneMicrophoneRest";

import {
    backgroundConfigStore,
    backgroundEffectStartingStore,
    backgroundProcessingEnabledStore,
} from "./BackgroundTransformStore";
import {
    noiseFilterStore,
    strongNoiseEngineStore,
    strongNoiseFilterStateStore,
    strongNoiseFilterSupported,
    voiceIsolationSupportedStore,
} from "./NoiseFilterStore";

/**
 * Remembers a choice for next time. A storage that refuses the write (full, or blocked by the browser) costs only that:
 * it must not break off what the choice was made for, such as a device request half answered.
 */
function remember(save: () => void): void {
    try {
        save();
    } catch (e) {
        console.warn("Could not save the camera or microphone choice", e);
    }
}

/**
 * A store that contains the camera state requested by the user (on or off).
 */
function createRequestedCameraState() {
    const { subscribe, set } = writable(localUserStore.getRequestedCameraState());

    return {
        subscribe,
        enableWebcam: () => {
            set(true);
            remember(() => localUserStore.setRequestedCameraState(true));
        },
        disableWebcam: () => {
            set(false);
            remember(() => localUserStore.setRequestedCameraState(false));
        },
        /** For asking the browser anew: nothing is saved, as the player's choice has not changed. */
        setForNewRequest: (on: boolean) => set(on),
    };
}

/**
 * A store that contains the microphone state requested by the user (on or off).
 */
function createRequestedMicrophoneState() {
    const { subscribe, set } = writable(localUserStore.getRequestedMicrophoneState());

    return {
        subscribe,
        enableMicrophone: () => {
            clearMicrophoneRefused();
            set(true);
            remember(() => localUserStore.setRequestedMicrophoneState(true));
        },
        disableMicrophone: () => {
            clearMicrophoneRefused();
            set(false);
            remember(() => localUserStore.setRequestedMicrophoneState(false));
        },
        /**
         * Off and on again, to have the browser asked anew. Nothing is saved: what the player chose has not changed.
         */
        askForMicrophoneAgain: () => {
            set(false);
            set(true);
        },
        setForNewRequest: (on: boolean) => set(on),
    };
}

/**
 * A store that contains whether the EnableCameraScene is shown or not.
 */
function createEnableCameraSceneVisibilityStore() {
    const { subscribe, set } = writable(false);

    return {
        subscribe,
        showEnableCameraScene: () => set(true),
        hideEnableCameraScene: () => set(false),
    };
}

export const requestedCameraState = createRequestedCameraState();
export const requestedMicrophoneState = createRequestedMicrophoneState();
export const enableCameraSceneVisibilityStore = createEnableCameraSceneVisibilityStore();

/**
 * A store that is true when the megaphone screen is displayed.
 */
export const displayedMegaphoneScreenStore = writable<boolean>(false);

/**
 * GetUserMedia is impacted by a number of stores (proximityMeetingStore, myCameraStore, myMicrophoneStore, inExternalServiceStore, privacyShutdownStore...).
 * Each time a change is done to one of these store, we will make a new GetUserMedia call.
 * If we plan to do many changes at once, we want to call GetUserMedia only once.
 *
 * To do this, you can use this store.
 * Use startBatch() to start a batch of changes (this will disable changes to GetUserMedia), and commitChanges() after the final change to call GetUserMedia.
 */
function createBatchGetUserMediaStore() {
    const { subscribe, set } = writable(false);

    return {
        subscribe,
        startBatch: () => set(true),
        commitChanges: () => set(false),
    };
}

export const batchGetUserMediaStore = createBatchGetUserMediaStore();

// "Try again" on the camera access card: ask the browser again. A refused camera is switched off and on. When only the
// microphone was refused, the camera stays as the player left it and the microphone is switched off and on instead.
// Not in a batch: the constraints are only recomputed when they differ, so the off and on must each be seen, the first
// releasing the device and the second asking for it.
setCameraRetryHandler(() => {
    const plan = retryPlanFor({
        cameraRefused: cameraWasRefused(),
        microphoneRequested: get(requestedMicrophoneState),
        microphoneRefused: microphoneWasRefused(),
    });
    if (plan.camera && plan.microphone) {
        // Both were switched off by one refusal: back on in one change, so that the browser asks one question
        requestedCameraState.disableWebcam();
        batchGetUserMediaStore.startBatch();
        try {
            requestedCameraState.enableWebcam();
            requestedMicrophoneState.enableMicrophone();
        } finally {
            batchGetUserMediaStore.commitChanges();
        }
        return;
    }
    if (plan.camera) {
        requestedCameraState.disableWebcam();
        requestedCameraState.enableWebcam();
    }
    if (plan.microphone) {
        requestedMicrophoneState.disableMicrophone();
        requestedMicrophoneState.enableMicrophone();
    }
});

/**
 * A store containing whether the webcam was enabled in the last 10 seconds
 */
const enabledWebCam10secondsAgoStore = readable(false, function start(set) {
    let timeout: NodeJS.Timeout | null = null;

    const unsubscribe = requestedCameraState.subscribe((enabled) => {
        if (enabled === true) {
            if (timeout) {
                clearTimeout(timeout);
            }
            timeout = setTimeout(() => {
                set(false);
            }, 10000);
            set(true);
        } else {
            set(false);
        }
    });

    return function stop() {
        if (timeout) {
            clearTimeout(timeout);
        }
        unsubscribe();
    };
});

/**
 * A store containing whether the webcam was enabled in the last 5 seconds
 */
const userMoved5SecondsAgoStore = readable(false, function start(set) {
    let timeout: NodeJS.Timeout | null = null;

    const unsubscribe = userMovingStore.subscribe((moving) => {
        if (moving === true) {
            if (timeout) {
                clearTimeout(timeout);
            }
            set(true);
        } else {
            timeout = setTimeout(() => {
                set(false);
            }, 5000);
        }
    });

    return function stop() {
        unsubscribe();
    };
});

/**
 * A store awaiting the loading of devices information.
 */
const devicesNotLoaded = writable(true);

const deviceChanged10SecondsAgoStore = readable(false, function start(set) {
    let timeout: NodeJS.Timeout | null = null;

    const unsubscribeCamera = videoConstraintStore.subscribe((constraints) => {
        if (timeout) {
            clearTimeout(timeout);
        }
        set(true);
        timeout = setTimeout(() => {
            set(false);
        }, 10000);
    });

    const unsubscribeAudio = audioConstraintStore.subscribe((constraints) => {
        if (timeout) {
            clearTimeout(timeout);
        }
        set(true);
        timeout = setTimeout(() => {
            set(false);
        }, 10000);
    });

    return function stop() {
        unsubscribeCamera();
        unsubscribeAudio();
    };
});

/**
 * A store containing if the mouse is over the camera button
 */
export const mouseIsHoveringCameraButton = writable(false);

export const cameraNoEnergySavingStore = writable<boolean>(false);

export const streamingMegaphoneStore = writable<boolean>(false);

export const requestedCameraDeviceIdStore: Writable<string | undefined> = writable(
    localUserStore.getPreferredVideoInputDevice() ? localUserStore.getPreferredVideoInputDevice() : undefined
);

export const frameRateStore: Writable<number | undefined> = writable();
export const requestedMicrophoneDeviceIdStore: Writable<string | undefined> = writable(
    localUserStore.getPreferredAudioInputDevice() ? localUserStore.getPreferredAudioInputDevice() : undefined
);

export const usedCameraDeviceIdStore: Writable<string | undefined> = writable();
export const usedMicrophoneDeviceIdStore: Writable<string | undefined> = writable();

export const inOpenWebsite = writable(false);

/**
 * A store that contains video constraints.
 */
export const videoConstraintStore = derived(
    [requestedCameraDeviceIdStore, frameRateStore],
    ([$cameraDeviceIdStore, $frameRateStore]) => {
        const constraints = {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
            facingMode: "user",
            resizeMode: "crop-and-scale",
            aspectRatio: 1.777777778,

            // Uncomment the lines below to simulate a mobile device
            //height: { min: 640, ideal: 1280, max: 1920 },
            //width: { min: 400, ideal: 720, max: 1080 },
            //resizeMode: "none",
        } as MediaTrackConstraints;

        if ($cameraDeviceIdStore !== undefined) {
            constraints.deviceId = {
                exact: $cameraDeviceIdStore,
            };
        }
        if ($frameRateStore !== undefined) {
            constraints.frameRate = { ideal: $frameRateStore };
        }

        return constraints;
    }
);

/**
 * A store that contains video constraints.
 */
export const audioConstraintStore = derived(
    [requestedMicrophoneDeviceIdStore, noiseFilterStore, strongNoiseFilterStateStore],
    ([$microphoneDeviceIdStore, $noiseFilterStore, $strongNoiseFilterStateStore]) => {
        let constraints = {
            autoGainControl: true,
            echoCancellation: true,
            // The Strong filter replaces the browser's once it runs. Until then the browser's filter stays on.
            noiseSuppression: !($noiseFilterStore === "strong" && $strongNoiseFilterStateStore === "on"),
        } as boolean | MediaTrackConstraints;

        if (typeof constraints === "boolean") {
            constraints = {};
        }
        if (
            $microphoneDeviceIdStore !== undefined &&
            navigator.mediaDevices &&
            navigator.mediaDevices.getSupportedConstraints().deviceId === true
        ) {
            constraints.deviceId = { exact: $microphoneDeviceIdStore };
        }
        if ($noiseFilterStore === "voiceOnly") {
            // Browsers that don't know this constraint ignore it.
            constraints.voiceIsolation = true;
        }
        return constraints;
    }
);

/**
 * A store that contains "true" if the webcam should be stopped for energy efficiency reason - i.e. we are not moving and not in a conversation.
 */
/**
 * We stand in the Audience of a Stage that sees the audience's cameras (#1623): the speakers may be watching our
 * camera, so it does not go to sleep while we stand still, as during a live.
 */
export const stageSeesOurCameraStore = writable(false);

export const cameraEnergySavingStore = derived(
    [
        deviceChanged10SecondsAgoStore,
        userMoved5SecondsAgoStore,
        enabledWebCam10secondsAgoStore,
        mouseIsHoveringCameraButton,
        cameraNoEnergySavingStore,
        devicesNotLoaded,
        isLiveStreamingStore,
        displayedMegaphoneScreenStore,
        stageSeesOurCameraStore,
    ],
    ([
        $deviceChanged10SecondsAgoStore,
        $userMoved5SecondsAgoStore,
        $enabledWebCam10secondsAgoStore,
        $mouseInBottomRight,
        $cameraNoEnergySavingStore,
        $devicesNotLoaded,
        $isLiveStreamingStore,
        $displayedMegaphoneScreenStore,
        $stageSeesOurCamera,
    ]) => {
        return (
            !$mouseInBottomRight &&
            !$userMoved5SecondsAgoStore &&
            !$deviceChanged10SecondsAgoStore &&
            !$enabledWebCam10secondsAgoStore &&
            !$cameraNoEnergySavingStore &&
            !$devicesNotLoaded &&
            !$isLiveStreamingStore &&
            !$displayedMegaphoneScreenStore &&
            !$stageSeesOurCamera
        );
    }
);

export const inJitsiStore = writable(false);
export const inBbbStore = writable(false);
export const isSpeakerStore = writable(false);
export const inLivekitStore = writable(false);
export const isListenerStore = writable(false);
/** The Audience we stand in lets people next to each other talk in a bubble (#1624). */
export const audienceCanTalkStore = writable(false);
/** Audiences we stand in that let people talk; walking from one into the next, we are briefly in both. */
const talkingAudiences = new Set<string>();
export function setAudienceTalking(propertyId: string, allowTalking: boolean): void {
    if (allowTalking) {
        talkingAudiences.add(propertyId);
    } else {
        talkingAudiences.delete(propertyId);
    }
    audienceCanTalkStore.set(talkingAudiences.size > 0);
}
/** The scene closes without the area-leave handlers running: no Audience of the old room lets people talk any more. */
export function clearAudienceTalking(): void {
    talkingAudiences.clear();
    audienceCanTalkStore.set(false);
}
/**
 * We only listen to a Stage: in an Audience, and not talking in a bubble there. Our camera is not shown and our
 * microphone reaches no one. In an Audience that lets people talk, a bubble makes us a normal bubble member again.
 */
export const listensOnlyStore = derived(
    [isListenerStore, audienceCanTalkStore, bubbleMatesStore],
    ([$isListener, $audienceCanTalk, $bubbleMates]) => $isListener && !($audienceCanTalk && $bubbleMates.length > 0)
);
export const listenerWaitingMediaStore = writable<string | undefined>(undefined);

export const requestedStatusStore: Writable<RequestedStatus | null> = writable(localUserStore.getRequestedStatus());

export const inCowebsiteZone = derived(
    [inJitsiStore, inBbbStore, inOpenWebsite],
    ([$inJitsiStore, $inBbbStore, $inOpenWebsite]) => {
        return $inJitsiStore || $inBbbStore || $inOpenWebsite;
    },
    false
);

export const silentStore = createSilentStore();

export const availabilityStatusStore = derived(
    [
        inJitsiStore,
        inBbbStore,
        silentStore,
        privacyShutdownStore,
        proximityMeetingStore,
        isSpeakerStore,
        requestedStatusStore,
        inLivekitStore,
        isListenerStore,
        audienceCanTalkStore,
    ],
    ([
        $inJitsiStore,
        $inBbbStore,
        $silentStore,
        $privacyShutdownStore,
        $proximityMeetingStore,
        $isSpeakerStore,
        $requestedStatusStore,
        $inLivekitStore,
        $isListenerStore,
        $audienceCanTalkStore,
    ]) => {
        // Important: Statuses that should not switch to BUSY
        // must be checked BEFORE privacyShutdownStore to prevent switching to BUSY when privacy is enabled.
        if ($inJitsiStore) return AvailabilityStatus.JITSI;
        if ($inBbbStore) return AvailabilityStatus.BBB;
        if (!$proximityMeetingStore) return AvailabilityStatus.DENY_PROXIMITY_MEETING;
        if ($isSpeakerStore) return AvailabilityStatus.SPEAKER;
        if ($silentStore) return AvailabilityStatus.SILENT;
        if ($inLivekitStore) return AvailabilityStatus.LIVEKIT;
        // An Audience that lets people talk keeps us open to bubbles (#1624)
        if ($isListenerStore && !$audienceCanTalkStore) return AvailabilityStatus.LISTENER;
        if ($requestedStatusStore) return $requestedStatusStore;
        if ($privacyShutdownStore) return AvailabilityStatus.AWAY;

        return AvailabilityStatus.ONLINE;
    },
    AvailabilityStatus.ONLINE
);

// This is a singleton so we can safely not ever unsubscribe from it.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
availabilityStatusStore.subscribe((newStatus: AvailabilityStatus) => {
    try {
        statusChanger.changeStatusTo(newStatus);
    } catch (e) {
        console.error("Error while changing status", e);
        Sentry.captureException(e);
    }
});

let previousComputedVideoConstraint: boolean | MediaTrackConstraints = false;
let previousComputedAudioConstraint: boolean | MediaTrackConstraints = false;
let previousComputedKeepAudioWarm: false | MediaTrackConstraints = false;

export interface MediaStreamConstraintsValue {
    video: false | MediaTrackConstraints;
    audio: false | MediaTrackConstraints;
    /**
     * Set when the microphone is off only because the user muted it during a conversation: the audio track
     * is then kept open (disabled) so that unmuting does not have to reopen the device.
     * It holds the microphone constraints the kept track must still match (picking another microphone or
     * noise filter while muted releases it).
     */
    keepAudioWarm: false | MediaTrackConstraints;
}

/**
 * A store containing the media constraints we want to apply.
 */
export const mediaStreamConstraintsStore = derived(
    [
        requestedCameraState,
        requestedMicrophoneState,
        myCameraStore,
        myMicrophoneStore,
        inExternalServiceStore,
        enableCameraSceneVisibilityStore,
        videoConstraintStore,
        audioConstraintStore,
        privacyShutdownStore,
        cameraEnergySavingStore,
        availabilityStatusStore,
        batchGetUserMediaStore,
        videoStreamElementsStore,
        isLiveStreamingStore,
        isSpeakerStore,
        listensOnlyStore,
        inLivekitStore,
        streamingMegaphoneStore,
        displayedMegaphoneScreenStore,
    ],
    (
        [
            $requestedCameraState,
            $requestedMicrophoneState,
            $myCameraStore,
            $myMicrophoneStore,
            $inExternalServiceStore,
            $enableCameraSceneVisibilityStore,
            $videoConstraintStore,
            $audioConstraintStore,
            $privacyShutdownStore,
            $cameraEnergySavingStore,
            $availabilityStatusStore,
            $batchGetUserMediaStore,
            $videoStreamElementsStore,
            $isLiveStreamingStore,
            $isSpeakerStore,
            $listensOnlyStore,
            $inLivekitStore,
            $streamingMegaphoneStore,
            $displayedMegaphoneScreenStore,
        ],
        set
    ) => {
        // If a batch is in process, don't do anything.
        if ($batchGetUserMediaStore) {
            return;
        }

        let currentVideoConstraint: boolean | MediaTrackConstraints = $videoConstraintStore;
        let currentAudioConstraint: boolean | MediaTrackConstraints = $audioConstraintStore;
        // Set when something other than a mute by the user cuts the microphone.
        let audioReleased = false;

        // Disable webcam if the user requested so
        if ($requestedCameraState === false) {
            currentVideoConstraint = false;
        }

        // Disable microphone if the user requested so
        if ($requestedMicrophoneState === false) {
            currentAudioConstraint = false;
        }

        // Disable webcam when in a Jitsi
        if ($myCameraStore === false) {
            currentVideoConstraint = false;
        }

        // Disable microphone when in a Jitsi
        if ($myMicrophoneStore === false) {
            currentAudioConstraint = false;
            audioReleased = true;
        }

        if ($inExternalServiceStore === true) {
            currentVideoConstraint = false;
            currentAudioConstraint = false;
            audioReleased = true;
        }

        // Disable webcam for privacy reasons (the game is not visible and we were talking to no one)
        if ($privacyShutdownStore === true) {
            const userMicrophonePrivacySetting = localUserStore.getMicrophonePrivacySettings();
            const userCameraPrivacySetting = localUserStore.getCameraPrivacySettings();
            if (!userMicrophonePrivacySetting) {
                currentAudioConstraint = false;
                audioReleased = true;
            }
            if (!userCameraPrivacySetting) {
                currentVideoConstraint = false;
            }
        }

        // On a phone the microphone stays closed while nobody can hear it, so that leaving the app and coming back
        // (or any other pause) does not close and open it, which makes iOS play its microphone sounds.
        if (
            (isIOS() || isAndroid()) &&
            phoneMicrophoneCanRest({
                peers: $videoStreamElementsStore.length,
                live: $isLiveStreamingStore,
                speaker: $isSpeakerStore,
                listener: $listensOnlyStore,
                inLivekit: $inLivekitStore,
                megaphone: $streamingMegaphoneStore || $displayedMegaphoneScreenStore,
                setupScreen: $enableCameraSceneVisibilityStore,
            })
        ) {
            currentAudioConstraint = false;
            audioReleased = true;
        }

        // Disable webcam for energy reasons (the user is not moving and we are talking to no one)
        if ($cameraEnergySavingStore === true && $enableCameraSceneVisibilityStore === false) {
            currentVideoConstraint = false;
            currentAudioConstraint = false;
            audioReleased = true;
        }

        if (
            $availabilityStatusStore === AvailabilityStatus.DENY_PROXIMITY_MEETING ||
            $availabilityStatusStore === AvailabilityStatus.SILENT ||
            //$availabilityStatusStore === AvailabilityStatus.SPEAKER ||
            $availabilityStatusStore === AvailabilityStatus.DO_NOT_DISTURB ||
            $availabilityStatusStore === AvailabilityStatus.BACK_IN_A_MOMENT ||
            $availabilityStatusStore === AvailabilityStatus.BUSY
        ) {
            currentVideoConstraint = false;
            currentAudioConstraint = false;
            audioReleased = true;
        }

        // Unmuting must be instant during a conversation: reopening the microphone with getUserMedia takes
        // 1 to 3 seconds (much more with Bluetooth headsets switching to their call profile).
        // Only a mute by the user keeps the track open; every other reason really releases the device.
        const isInConversation = $isLiveStreamingStore || $inLivekitStore;
        const keepAudioWarm: false | MediaTrackConstraints =
            isInConversation && $requestedMicrophoneState === false && !audioReleased
                ? { ...$audioConstraintStore }
                : false;

        // Let's make the changes only if the new value is different from the old one.
        if (
            !deepEqual(previousComputedVideoConstraint, currentVideoConstraint) ||
            !deepEqual(previousComputedAudioConstraint, currentAudioConstraint) ||
            !deepEqual(previousComputedKeepAudioWarm, keepAudioWarm)
        ) {
            previousComputedVideoConstraint = currentVideoConstraint;
            previousComputedAudioConstraint = currentAudioConstraint;
            previousComputedKeepAudioWarm = keepAudioWarm;
            // Let's copy the objects.
            if (typeof previousComputedVideoConstraint !== "boolean") {
                previousComputedVideoConstraint = { ...previousComputedVideoConstraint };
            }
            if (typeof previousComputedAudioConstraint !== "boolean") {
                previousComputedAudioConstraint = { ...previousComputedAudioConstraint };
            }

            set({
                video: currentVideoConstraint,
                audio: currentAudioConstraint,
                keepAudioWarm,
            });
        }
    },
    {
        video: false,
        audio: false,
        keepAudioWarm: false,
    } as MediaStreamConstraintsValue
);

export type LocalStreamStoreValue = StreamSuccessValue | StreamErrorValue;

interface StreamSuccessValue {
    type: "success";
    stream: MediaStream | undefined;
}

interface StreamErrorValue {
    type: "error";
    error: Error;
}

let currentStream: MediaStream | undefined = undefined;
/**
 * The microphone track muted during a conversation, kept open but disabled (see keepAudioWarm).
 * It is out of currentStream, so the rest of the application sees the microphone as off.
 */
let warmAudio: { track: MediaStreamTrack; constraints: MediaTrackConstraints } | undefined = undefined;
/**
 * The constraints each microphone track was opened with. oldConstraints already holds the next ones while
 * getUserMedia is still answering, so it cannot tell which microphone a kept track really uses.
 */
const audioTrackConstraints = new WeakMap<MediaStreamTrack, MediaTrackConstraints>();

function releaseWarmAudio(): void {
    warmAudio?.track.stop();
    warmAudio = undefined;
}

/**
 * Returns the warm microphone track if it can serve the requested audio constraints, re-enabled.
 */
function takeWarmAudio(audioConstraints: false | MediaTrackConstraints): MediaStreamTrack | undefined {
    if (
        warmAudio === undefined ||
        audioConstraints === false ||
        warmAudio.track.readyState !== "live" ||
        !deepEqual(warmAudio.constraints, audioConstraints)
    ) {
        return undefined;
    }
    const track = warmAudio.track;
    warmAudio = undefined;
    track.enabled = true;
    return track;
}

let oldConstraints: { video: MediaTrackConstraints | false; audio: MediaTrackConstraints | false } = {
    video: false,
    audio: false,
};
// Use the factory to create the appropriate transformer
let backgroundTransformer: BackgroundTransformer | undefined = undefined;
// Track the last background config to detect if we need to recreate or just update
let lastBackgroundConfig: BackgroundConfig | undefined = undefined;

/**
 * Update background processor configuration without recreating the transformer
 */
export function updateBackgroundProcessor(config: {
    blurAmount?: number;
    backgroundImage?: string;
    mode?: BackgroundMode;
}) {
    if (backgroundTransformer && backgroundTransformer.updateConfig) {
        try {
            backgroundTransformer
                .updateConfig({
                    mode: config.mode,
                    blurAmount: config.blurAmount,
                    backgroundImage: config.backgroundImage,
                })
                .catch((error) => {
                    console.warn("[MediaStore] Failed to update background transformer configuration:", error);
                });

            // Update the tracked config
            if (lastBackgroundConfig && config.mode) {
                lastBackgroundConfig.mode = config.mode;
            }
            if (lastBackgroundConfig && config.blurAmount !== undefined) {
                lastBackgroundConfig.blurAmount = config.blurAmount;
            }
            if (lastBackgroundConfig && config.backgroundImage !== undefined) {
                lastBackgroundConfig.backgroundImage = config.backgroundImage;
            }
        } catch (error) {
            console.warn("[MediaStore] Failed to update background transformer configuration:", error);
        }
    }
}

// This promise is important to queue the calls to "getUserMedia"
// Otherwise, this can happen:
// User requests a start then a stop of the camera quickly
// The promise to start the cam starts. Before the promise is fulfilled, the camera is stopped.
// Then, the MediaStream of the camera start resolves (resulting in the LED being turned on instead of off)
let currentGetUserMediaPromise: Promise<MediaStream | undefined> = Promise.resolve(undefined);
/** The latest request that asks for the microphone, while the browser has not answered it. */
let pendingMicrophoneRequest: Promise<unknown> | undefined = undefined;
/**
 * Why the microphone could not be had, until it is had again. The devices' state alone does not say: a camera that
 * answers later takes the error's place.
 */
let microphoneFailure: unknown = undefined;
/** How many times the microphone has been asked for anew, not counting what we ask again ourselves after a failure. */
let microphoneRequests = 0;
let fallingBack = false;
/** Every request for the microphone and for the camera, our own fallbacks included. */
let microphoneAttempts = 0;
let cameraAttempts = 0;

/** What the browser says the player decided about a device, if it says. */
async function permissionFor(device: "camera" | "microphone"): Promise<string | undefined> {
    try {
        return (await navigator.permissions.query({ name: device as PermissionName })).state;
    } catch {
        // This browser does not say
        return undefined;
    }
}

/**
 * After camera and microphone were refused together: whether asking for the microphone alone does not put the same
 * question again. It does not when the microphone is already allowed, nor when the camera alone is blocked, as the
 * browser then turns down both without having asked about the microphone.
 */
async function mayAskForMicrophoneAlone(): Promise<boolean> {
    const [camera, microphone] = await Promise.all([permissionFor("camera"), permissionFor("microphone")]);
    return microphone === "granted" || (camera === "denied" && microphone === "prompt");
}

/** Runs what makes us ask again after a failure: that is the same attempt, not a newer request. */
function asFallback(askAgain: () => void): void {
    fallingBack = true;
    try {
        askAgain();
    } finally {
        fallingBack = false;
    }
}

/**
 * A store containing the MediaStream object (or undefined if nothing requested, or Error if an error occurred)
 * This stream includes background transformations when enabled
 *
 * NOTE: We depend on forceTransformerRecreationStore to detect when mode changes require recreation.
 * Parameter changes (blurAmount, etc.) are handled by a separate subscriber to avoid recreating
 * the transformer on every change (which causes WebGL context leaks).
 */

export const rawLocalStreamStore = derived<[typeof mediaStreamConstraintsStore], LocalStreamStoreValue>(
    [mediaStreamConstraintsStore],
    ([$mediaStreamConstraintsStore], set) => {
        const constraints = { ...$mediaStreamConstraintsStore };

        function initStream(constraints: MediaStreamConstraints): Promise<MediaStream | undefined> {
            const attempt = constraints.audio ? ++microphoneAttempts : undefined;
            const cameraAttempt = constraints.video ? ++cameraAttempts : undefined;
            // For a fallback: whether a device asked for here is still wanted, and nothing has asked for it since
            const microphoneStillWaits = () => attempt === microphoneAttempts && get(requestedMicrophoneState);
            const cameraStillWaits = () => cameraAttempt === cameraAttempts && get(requestedCameraState);
            // Whether no camera or microphone has been asked for since this request
            const attemptsThen = `${microphoneAttempts} ${cameraAttempts}`;
            const stillLatest = () => `${microphoneAttempts} ${cameraAttempts}` === attemptsThen;
            currentGetUserMediaPromise = currentGetUserMediaPromise
                .then(async () => {
                    try {
                        const stream = await navigator.mediaDevices.getUserMedia(constraints);
                        if (typeof constraints.audio === "object") {
                            for (const track of stream.getAudioTracks()) {
                                audioTrackConstraints.set(track, constraints.audio);
                            }
                        }
                        // The wanted constraints can change while the browser is still asking (someone leaves the
                        // bubble a moment after joining). The stop that change asked for found nothing to stop,
                        // so a track nobody wants any more is closed here, or it would stay open.
                        for (const kind of ["audio", "video"] as const) {
                            if (oldConstraints[kind] !== false) continue;
                            const unwantedTracks = kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks();
                            for (const track of unwantedTracks) {
                                track.stop();
                                stream.removeTrack(track);
                            }
                        }
                        // If there is an old video track or audio track in the current stream, we need to reuse it in the new stream
                        if (currentStream) {
                            const oldStream = currentStream;
                            // Reuse old video track
                            if (oldStream.getVideoTracks().length > 0) {
                                if (stream.getVideoTracks().length > 0) {
                                    console.error(
                                        "[MediaStore] New stream already has a video track, cannot reuse old one"
                                    );
                                    oldStream.getVideoTracks().forEach((t) => {
                                        t.stop();
                                    });
                                } else {
                                    const oldVideoTracks = currentStream.getVideoTracks();
                                    oldVideoTracks.forEach((t) => {
                                        if (t.readyState !== "ended") {
                                            stream.addTrack(t);
                                        }
                                        currentStream?.removeTrack(t);
                                    });
                                }
                            }

                            // Reuse old audio track
                            if (oldStream.getAudioTracks().length > 0) {
                                if (stream.getAudioTracks().length > 0) {
                                    console.error(
                                        "[MediaStore] New stream already has an audio track, cannot reuse old one"
                                    );
                                    oldStream.getAudioTracks().forEach((t) => {
                                        t.stop();
                                    });
                                } else {
                                    const oldAudioTracks = currentStream.getAudioTracks();
                                    oldAudioTracks.forEach((t) => {
                                        if (t.readyState !== "ended") {
                                            stream.addTrack(t);
                                        }
                                        currentStream?.removeTrack(t);
                                    });
                                }
                            }
                        }

                        currentStream = stream;
                        set({
                            type: "success",
                            stream: currentStream,
                        });
                        batchGetUserMediaStore.startBatch();
                        // Closed whatever happens: an open batch holds back every later device change
                        try {
                            if (currentStream.getVideoTracks().length > 0) {
                                usedCameraDeviceIdStore.set(currentStream.getVideoTracks()[0]?.getSettings().deviceId);
                                obtainedMediaConstraintStore.update((c) => {
                                    c.video = true;
                                    return c;
                                });
                                // Also, let's switch the webcam back on if it was off (because some code or the user might have turned it off while we were waiting for getUserMedia,
                                // but we need to show the user that the webcam is on because we just got a stream)
                                requestedCameraState.enableWebcam();
                                clearCameraRefused();
                                // A camera that works ends that refusal: the player has carried on since
                                clearMicrophoneRefused();
                            }
                            if (currentStream.getAudioTracks().length > 0) {
                                const audioTrackSettings = currentStream.getAudioTracks()[0]?.getSettings();
                                usedMicrophoneDeviceIdStore.set(audioTrackSettings?.deviceId);
                                voiceIsolationSupportedStore.set(
                                    navigator.mediaDevices?.getSupportedConstraints().voiceIsolation === true &&
                                        audioTrackSettings?.voiceIsolation !== undefined
                                );
                                obtainedMediaConstraintStore.update((c) => {
                                    c.audio = true;
                                    return c;
                                });
                                // Also, let's switch the microphone back on if it was off (because some code or the user might have turned it off while we were waiting for getUserMedia,
                                // but we need to show the user that the microphone is on because we just got a stream)
                                requestedMicrophoneState.enableMicrophone();
                            }
                        } finally {
                            batchGetUserMediaStore.commitChanges();
                        }
                        if (constraints.audio) {
                            microphoneFailure = undefined;
                            clearMicrophoneRefused();
                        }
                        hideHelpCameraSettings();
                        return stream;
                    } catch (e) {
                        if (constraints.audio) microphoneFailure = e;
                        if (isOverConstrainedError(e) && e.constraint === "deviceId") {
                            console.info(
                                "Could not access the requested microphone or webcam. Falling back to default microphone and webcam",
                                constraints,
                                e
                            );
                            asFallback(() => {
                                // Asked for together with a stream already there, both go again in one request: clearing
                                // an id only asks for its own device, and the answer for one alone would hide that the
                                // other failed. With no stream yet, everything wanted is asked for anyway.
                                const together = Boolean(currentStream && constraints.audio && constraints.video);
                                const microphone = together && microphoneStillWaits();
                                const camera = together && cameraStillWaits();
                                if (microphone) requestedMicrophoneState.setForNewRequest(false);
                                if (camera) requestedCameraState.setForNewRequest(false);
                                batchGetUserMediaStore.startBatch();
                                try {
                                    requestedCameraDeviceIdStore.set(undefined);
                                    requestedMicrophoneDeviceIdStore.set(undefined);
                                    if (microphone) requestedMicrophoneState.setForNewRequest(true);
                                    if (camera) requestedCameraState.setForNewRequest(true);
                                } finally {
                                    batchGetUserMediaStore.commitChanges();
                                }
                            });
                        } else if (constraints.video !== false /* || constraints.audio !== false*/) {
                            console.info(
                                "Error. Unable to get microphone and/or camera access. Trying audio only.",
                                constraints,
                                e
                            );
                            markCameraRefused();
                            // TODO: does it make sense to pop this error when retrying?
                            set({
                                type: "error",
                                error: e instanceof Error ? e : new Error("An unknown error happened"),
                            });
                            // A refusal of both is the player's answer: do not put the prompt up again for the
                            // microphone, on the way in either
                            const refused = e instanceof Error && e.name === "NotAllowedError";
                            const mayAsk = !refused || (await mayAskForMicrophoneAlone());
                            // One that is working stays as it is when the browser does not say
                            const working = currentStream
                                ?.getAudioTracks()
                                .some((track) => track.readyState === "live");
                            // Let's try without video constraints
                            //if (constraints.video !== false) {
                            asFallback(() => {
                                // Not asked for, and none working: it shows as off, until the player turns it on.
                                // In one change with the camera, which going off alone would ask for it
                                batchGetUserMediaStore.startBatch();
                                try {
                                    if (!mayAsk && !working && microphoneStillWaits()) {
                                        requestedMicrophoneState.setForNewRequest(false);
                                        markMicrophoneRefused();
                                    }
                                    // Not over a camera choice made while the browser was being asked
                                    if (cameraStillWaits()) requestedCameraState.disableWebcam();
                                } finally {
                                    batchGetUserMediaStore.commitChanges();
                                }
                                // With a stream already there, the camera going off never asks for the microphone
                                if (mayAsk && microphoneStillWaits()) requestedMicrophoneState.askForMicrophoneAgain();
                            });
                            // With the camera switched off while this was waiting, nothing above makes the devices
                            // be worked out again: a microphone that still works must not be left behind the error
                            const microphoneGoesOn =
                                !get(requestedMicrophoneState) ||
                                currentStream?.getAudioTracks().some((track) => track.readyState === "live");
                            if (currentStream && stillLatest() && !get(requestedCameraState) && microphoneGoesOn) {
                                set({ type: "success", stream: currentStream });
                            }
                        } else if (!constraints.video && !constraints.audio) {
                            console.error("Error. getUserMedia called with no audio and no video.");
                            set({
                                type: "error",
                                error: new MediaStreamConstraintsError(),
                            });
                        } else {
                            console.info("Error. Unable to get microphone and/or camera access.", constraints, e);
                            set({
                                type: "error",
                                error: e instanceof Error ? e : new Error("An unknown error happened"),
                            });
                        }
                        return undefined;
                    }
                })
                .catch((e) => {
                    console.error("Error in getUserMedia promise chain", e);
                    set({
                        type: "error",
                        error: e instanceof Error ? e : new Error("An unknown error happened"),
                    });
                    return undefined;
                });
            if (constraints.audio) {
                const request = currentGetUserMediaPromise;
                pendingMicrophoneRequest = request;
                if (!fallingBack) microphoneRequests += 1;
                // Never rejects: the catch above answers every failure
                request
                    .finally(() => {
                        if (pendingMicrophoneRequest === request) pendingMicrophoneRequest = undefined;
                    })
                    .catch((e) => console.error("Error after a microphone request", e));
            }
            return currentGetUserMediaPromise;
        }

        if (navigator.mediaDevices === undefined) {
            if (window.location.protocol === "http:") {
                set({
                    type: "error",
                    error: new Error("Unable to access your camera or microphone. You need to use a HTTPS connection."),
                });
                return;
            } else if (isIOS()) {
                set({
                    type: "error",
                    error: new WebviewOnOldIOS(),
                });
                return;
            } else {
                set({
                    type: "error",
                    error: new BrowserTooOldError(),
                });
                return;
            }
        }

        if (currentStream === undefined) {
            // we need to assign a first value to the stream because getUserMedia is async
            set({
                type: "success",
                stream: undefined,
            });
        }

        let warmAudioTrack = takeWarmAudio(constraints.audio);
        // Keep the warm track only while the microphone stays muted in the conversation, with the same microphone
        // settings. Otherwise, release it before any getUserMedia call.
        if (
            constraints.audio !== false ||
            !constraints.keepAudioWarm ||
            (warmAudio && !deepEqual(warmAudio.constraints, constraints.keepAudioWarm))
        ) {
            releaseWarmAudio();
        }
        if (warmAudioTrack && !currentStream) {
            // Nothing to put it back into: open the microphone normally.
            warmAudioTrack.stop();
            warmAudioTrack = undefined;
        }

        // Let's see what has changed compared to old constraints
        const mustRequestNewVideo =
            (constraints.video && !deepEqual(oldConstraints.video, constraints.video)) ||
            (!currentStream && constraints.video);
        const mustRequestNewAudio =
            !warmAudioTrack &&
            ((constraints.audio && !deepEqual(oldConstraints.audio, constraints.audio)) ||
                (!currentStream && constraints.audio));

        if (currentStream) {
            const oldStream = currentStream;
            const mustStopVideo = oldConstraints.video !== false && constraints.video === false;
            const mustStopAudio = oldConstraints.audio !== false && constraints.audio === false;

            if (mustStopVideo) {
                oldStream.getVideoTracks().forEach((t) => {
                    t.stop();
                    oldStream.removeTrack(t);
                });
                obtainedMediaConstraintStore.update((c) => {
                    c.video = false;
                    return c;
                });
            }
            if (mustStopAudio) {
                oldStream.getAudioTracks().forEach((t) => {
                    oldStream.removeTrack(t);
                    const trackConstraints = audioTrackConstraints.get(t);
                    if (
                        constraints.keepAudioWarm &&
                        trackConstraints &&
                        deepEqual(trackConstraints, constraints.keepAudioWarm) &&
                        t.readyState === "live"
                    ) {
                        releaseWarmAudio();
                        t.enabled = false;
                        warmAudio = { track: t, constraints: trackConstraints };
                    } else {
                        t.stop();
                    }
                });
                obtainedMediaConstraintStore.update((c) => {
                    c.audio = false;
                    return c;
                });
            }
            if (mustStopVideo || mustStopAudio) {
                set({
                    type: "success",
                    stream: oldStream,
                });
            }
        }

        if (warmAudioTrack) {
            // Handed out in a new stream, as a getUserMedia answer would be.
            currentStream = new MediaStream([
                ...(currentStream?.getVideoTracks().filter((track) => track.readyState !== "ended") ?? []),
                warmAudioTrack,
            ]);
            obtainedMediaConstraintStore.update((c) => {
                c.audio = true;
                return c;
            });
            set({
                type: "success",
                stream: currentStream,
            });
        }

        if (mustRequestNewVideo || mustRequestNewAudio) {
            const newConstraints: MediaStreamConstraints = {};
            if (mustRequestNewVideo) {
                newConstraints.video = constraints.video;
            } else {
                newConstraints.video = false;
            }
            if (mustRequestNewAudio) {
                newConstraints.audio = constraints.audio;
            } else {
                newConstraints.audio = false;
            }
            initStream(newConstraints).catch((e) => {
                set({
                    type: "error",
                    error: e instanceof Error ? e : new Error("An unknown error happened"),
                });
            });
        }

        oldConstraints = {
            video: constraints.video ?? false,
            audio: constraints.audio ?? false,
        };
    }
);

// After this, the effect's stream is used even if it hasn't drawn yet (upstream's behaviour).
const FIRST_EFFECT_FRAME_TIMEOUT_MS = 20_000;

// Aborts the transform still loading for the previous stream, so a late result never replaces a newer stream.
let currentTransformAbortController: AbortController | undefined = undefined;

function dropBackgroundTransformer(transformer: BackgroundTransformer): void {
    transformer.close();
    if (backgroundTransformer === transformer) {
        backgroundTransformer = undefined;
        lastBackgroundConfig = undefined;
    }
}

const backgroundProcessedStreamStore = derived<
    [typeof rawLocalStreamStore, typeof backgroundProcessingEnabledStore],
    LocalStreamStoreValue
>(
    [rawLocalStreamStore, backgroundProcessingEnabledStore],
    ([$rawLocalStreamStore, $backgroundProcessingEnabled], set) => {
        currentTransformAbortController?.abort(new AbortError("Background transform cancelled: new stream update"));
        currentTransformAbortController = undefined;
        backgroundEffectStartingStore.set(false);

        if (
            $rawLocalStreamStore.type === "error" ||
            $rawLocalStreamStore.stream === undefined ||
            $rawLocalStreamStore.stream.getVideoTracks().length === 0 ||
            !$backgroundProcessingEnabled
        ) {
            if (backgroundTransformer) {
                backgroundTransformer.stop();
            }

            set($rawLocalStreamStore);
            return;
        }

        if (!backgroundTransformer) {
            const transformer = createBackgroundTransformer(get(backgroundConfigStore), (error) => {
                // The worker died after it started (lost WebGL context, crash...): fall back to the plain camera.
                if (backgroundTransformer !== transformer) {
                    return;
                }
                console.warn("[MediaStore] Background transformer stopped after a terminal failure:", error);
                Sentry.captureException(error);
                warningMessageStore.addWarningMessage(get(LL).warning.backgroundProcessing.failedToApply());
                dropBackgroundTransformer(transformer);
                backgroundConfigStore.reset();
            });
            backgroundTransformer = transformer;
        }

        const transformer = backgroundTransformer;
        const abortController = new AbortController();
        currentTransformAbortController = abortController;
        // The first effect downloads and starts the model; the device list shows "Starting…" meanwhile.
        backgroundEffectStartingStore.set(true);

        transformer
            .transform($rawLocalStreamStore.stream, abortController.signal)
            .then(async (finalStream) => {
                // Keep sending the previous camera image until the effect has drawn its first frame.
                await waitForFirstVideoFrame(finalStream, abortController.signal, FIRST_EFFECT_FRAME_TIMEOUT_MS);
                if (abortController.signal.aborted) {
                    return;
                }
                backgroundEffectStartingStore.set(false);
                // Store config for next comparison
                lastBackgroundConfig = { ...get(backgroundConfigStore) };
                set({
                    type: "success",
                    stream: finalStream,
                });
            })
            .catch((error) => {
                if (abortController.signal.aborted || error instanceof AbortError) {
                    return;
                }
                backgroundEffectStartingStore.set(false);
                if (error instanceof BackgroundProcessingUnsupportedError) {
                    console.warn("[MediaStore] Background processing is not supported on this browser:", error.message);
                    warningMessageStore.addWarningMessage(
                        get(LL).warning.backgroundProcessing.notSupportedOnThisBrowser()
                    );
                } else {
                    console.warn("[MediaStore] Failed to transform stream:", error);
                    Sentry.captureException(error);
                    warningMessageStore.addWarningMessage(get(LL).warning.backgroundProcessing.failedToApply());
                }
                dropBackgroundTransformer(transformer);
                backgroundConfigStore.reset();
            });
    }
);

let noiseSuppressionTransformer: NoiseSuppressionTransformer | undefined = undefined;
// Aborts the noise filter still starting for the previous microphone track.
let currentNoiseFilterAbortController: AbortController | undefined = undefined;

/**
 * Strong could not start or stopped working. DeepFilterNet3 gets one more chance as the lighter DTLN, unless the
 * device is simply too slow for it. Otherwise back to the browser's filter, and the device list says why.
 */
function failStrongNoiseFilter(error: unknown, options: { overloaded?: boolean } = {}): void {
    console.warn("[MediaStore] Strong noise filter failed:", error);
    if (!options.overloaded) {
        // A device that is too slow is expected, not a bug.
        Sentry.captureException(error);
    }
    const transformer = noiseSuppressionTransformer;
    noiseSuppressionTransformer = undefined;
    transformer?.closeAndDestroy().catch((closeError) => {
        console.warn("[MediaStore] Failed to close the noise filter:", closeError);
    });
    if (transformer?.engine === "deepfilternet" && !options.overloaded) {
        // Switching engine makes localStreamStore build a new transformer. "starting" puts the browser's filter back
        // on the microphone until the new one is ready.
        strongNoiseFilterStateStore.set("starting");
        // The output of the failed engine is dead: hand out the browser-filtered microphone again right away.
        rawStreamPublished = undefined;
        strongNoiseEngineStore.set("dtln");
        return;
    }
    strongNoiseFilterStateStore.set("failed");
    noiseFilterStore.set("standard");
    // After the choice is back to Standard, so no new transformer starts. Picking Strong again tries the full model.
    strongNoiseEngineStore.set("deepfilternet");
}

/** The stream last handed out without the Strong filter, so the same one is not handed out again while it loads. */
let rawStreamPublished: MediaStream | undefined = undefined;

/**
 * The stream everyone else gets: the camera after background effects, and the microphone after the Strong noise
 * filter when it is picked. The filter comes last so changing it never restarts a background effect.
 */
export const localStreamStore = derived<
    [typeof backgroundProcessedStreamStore, typeof noiseFilterStore, typeof strongNoiseEngineStore],
    LocalStreamStoreValue
>(
    [backgroundProcessedStreamStore, noiseFilterStore, strongNoiseEngineStore],
    ([$backgroundProcessedStream, $noiseFilter, $strongNoiseEngine], set) => {
        currentNoiseFilterAbortController?.abort(new AbortError("Noise filter cancelled: new stream update"));
        currentNoiseFilterAbortController = undefined;

        const inputStream =
            $backgroundProcessedStream.type === "success" ? $backgroundProcessedStream.stream : undefined;
        const audioTrack = inputStream?.getAudioTracks()[0];
        if ($noiseFilter !== "strong" || !strongNoiseFilterSupported || !inputStream || !audioTrack) {
            noiseSuppressionTransformer?.stop();
            if ($noiseFilter !== "strong") {
                // Keep "failed" so the device list can still explain why Standard is back.
                strongNoiseFilterStateStore.update((state) => (state === "failed" ? state : "off"));
            }
            rawStreamPublished = inputStream;
            set($backgroundProcessedStream);
            return;
        }

        // Each engine owns its AudioContext (48 kHz for DeepFilterNet3, 16 kHz for DTLN).
        if (noiseSuppressionTransformer && noiseSuppressionTransformer.engine !== $strongNoiseEngine) {
            const previous = noiseSuppressionTransformer;
            noiseSuppressionTransformer = undefined;
            previous.closeAndDestroy().catch((closeError) => {
                console.warn("[MediaStore] Failed to close the noise filter:", closeError);
            });
        }

        if (!noiseSuppressionTransformer) {
            const transformer = new NoiseSuppressionTransformer({
                engine: $strongNoiseEngine,
                onStatusChange: (message) => {
                    if (noiseSuppressionTransformer !== transformer) {
                        return;
                    }
                    if (message.status === "ready") {
                        strongNoiseFilterStateStore.set("on");
                    } else if (message.status === "error") {
                        failStrongNoiseFilter(new Error(message.message ?? "The noise filter failed to start"), {
                            overloaded: message.overloaded,
                        });
                    }
                },
            });
            noiseSuppressionTransformer = transformer;
            strongNoiseFilterStateStore.set("starting");
        }

        const transformer = noiseSuppressionTransformer;
        const abortController = new AbortController();
        currentNoiseFilterAbortController = abortController;
        // The microphone is wired only once the model is loaded, which takes a download the first time. Until
        // then everyone keeps getting the browser-filtered microphone rather than nothing.
        if (get(strongNoiseFilterStateStore) !== "on" && rawStreamPublished !== inputStream) {
            rawStreamPublished = inputStream;
            set($backgroundProcessedStream);
        }
        transformer
            .transform(audioTrack, abortController.signal)
            .then((outputTrack) => {
                if (abortController.signal.aborted) {
                    return;
                }
                set({ type: "success", stream: new MediaStream([...inputStream.getVideoTracks(), outputTrack]) });
            })
            .catch((error) => {
                if (abortController.signal.aborted || error instanceof AbortError) {
                    return;
                }
                if (noiseSuppressionTransformer === transformer) {
                    failStrongNoiseFilter(error);
                }
            });
    }
);

/**
 * Firefox does not support the OverconstrainedError class.
 * Instead, it throw an error whose name is "OverconstrainedError"
 */
interface OverconstrainedErrorInterface {
    constraint: string;
}
function isOverConstrainedError(e: unknown): e is OverconstrainedErrorInterface {
    return e instanceof Error && e.name === "OverconstrainedError";
}

/**
 * A store containing the actual states of audio and video (activated or deactivated)
 */
export const obtainedMediaConstraintStore = writable<ObtainedMediaStreamConstraints>({
    audio: false,
    video: false,
});

// A device error while a call had the microphone leaves nothing to give the people around once it lets go, and nothing
// would ask the browser again by itself. So ask once more, if the microphone is still wanted. Off and on, as in "Try
// again": they hear nothing until the browser hands over a working microphone.
function askAgainForFailedMicrophone(): void {
    // A refusal is the player's answer, not a passing failure: asking again would only prompt them again
    if (!microphoneFailure || (microphoneFailure instanceof Error && microphoneFailure.name === "NotAllowedError")) {
        return;
    }
    // A microphone from before the failure may still be there and working: leave it be
    const devices = get(localStreamStore);
    if (devices.type === "success" && devices.stream?.getAudioTracks().some((track) => track.readyState === "live")) {
        return;
    }
    if (get(requestedMicrophoneState) && !callHasMicrophone()) {
        requestedMicrophoneState.askForMicrophoneAgain();
    }
}

// The browser may not have answered yet, and may still fail after the call is gone: follow the request until it has
function followMicrophoneRequest(asked: number): void {
    // A newer request (an unmute, another microphone) has taken its place and answers for itself
    if (asked !== microphoneRequests) return;
    const pending = pendingMicrophoneRequest;
    if (!pending) {
        askAgainForFailedMicrophone();
        return;
    }
    pending
        .then(() => followMicrophoneRequest(asked))
        .catch((e) => console.error("Could not ask for the microphone again", e));
}

onCallLettingGoOfMicrophone(() => followMicrophoneRequest(microphoneRequests));

export const localVolumeStore = derived<typeof localStreamStore, number[] | undefined>(
    localStreamStore,
    ($localStreamStoreValue, set) => {
        if ($localStreamStoreValue.type === "error") {
            set(undefined);
            return;
        }
        const mediaStream = $localStreamStoreValue.stream;

        if (mediaStream === undefined || mediaStream.getAudioTracks().length <= 0) {
            set(undefined);
            return;
        }

        const soundMeter = new SoundMeter(mediaStream);
        let error = false;

        const timeout = setInterval(() => {
            try {
                set(soundMeter.getVolume());
            } catch (err) {
                if (!error) {
                    console.error(err);
                    error = true;
                }
            }
        }, 100);

        return () => {
            clearInterval(timeout);
            soundMeter.stop();
        };
    },
    undefined
);

const talkIconVolumeThreshold = 10;

export const localVoiceIndicatorStore = derived<Readable<number[] | undefined>, boolean>(
    localVolumeStore,
    ($localVolumeStore) => {
        if ($localVolumeStore === undefined) {
            return false;
        }
        const volume = $localVolumeStore;
        if (volume === undefined) {
            return false;
        }
        const averageVolume = volume.reduce((a, b) => a + b, 0);
        return averageVolume > talkIconVolumeThreshold;
    },
    false
);

const DEVICE_CHANGE_SETTLE_DELAY_MS = 1000;

/**
 * Device list
 */
export const deviceListStore = readable<MediaDeviceInfo[] | undefined>(undefined, function start(set) {
    let deviceListCanBeQueried = false;
    // The devices seen so far, kept here too: when the browser's storage is full, they would otherwise be offered
    // again on every change.
    let knownMediaDeviceKeys: string[] | undefined;

    const queryDeviceList = () => {
        // Note: so far, we are ignoring any failures.
        navigator.mediaDevices
            .enumerateDevices()
            .then((mediaDeviceInfos) => {
                // check if the new list has the preferred device
                const preferredVideoInputDevice = localUserStore.getPreferredVideoInputDevice();
                const preferredAudioInputDevice = localUserStore.getPreferredAudioInputDevice();
                const preferredSpeakerDevice = localUserStore.getSpeakerDeviceId();

                if (
                    preferredVideoInputDevice &&
                    mediaDeviceInfos.find((device) => device.deviceId === preferredVideoInputDevice)
                ) {
                    requestedCameraDeviceIdStore.set(preferredVideoInputDevice);
                }
                if (
                    preferredAudioInputDevice &&
                    mediaDeviceInfos.find((device) => device.deviceId === preferredAudioInputDevice)
                ) {
                    requestedMicrophoneDeviceIdStore.set(preferredAudioInputDevice);
                }
                if (
                    preferredSpeakerDevice &&
                    mediaDeviceInfos.find((device) => device.deviceId === preferredSpeakerDevice)
                ) {
                    speakerSelectedStore.set(preferredSpeakerDevice);
                }

                // Only devices this browser has never seen count as new. Devices present on the first
                // listing are remembered silently.
                const knownMediaDevices = Array.from(
                    new Set([...localUserStore.getKnownMediaDevices(), ...(knownMediaDeviceKeys ?? [])])
                );
                const previousDevices = get(deviceListStore);
                const newDevices =
                    previousDevices === undefined
                        ? []
                        : findNewMediaDevices(mediaDeviceInfos, new Set(knownMediaDevices), previousDevices);
                knownMediaDeviceKeys = rememberMediaDevices(knownMediaDevices, mediaDeviceInfos);
                localUserStore.setKnownMediaDevices(knownMediaDeviceKeys);

                set(mediaDeviceInfos);
                devicesNotLoaded.set(false);
                if (newDevices.length > 0) {
                    lastNewMediaDeviceDetectedStore.set(newDevices);
                }
            })
            .catch((e) => {
                console.error(e);
                devicesNotLoaded.set(false);
                throw e;
            });
    };

    const unsubscribe = localStreamStore.subscribe((streamResult) => {
        if (streamResult.type === "success" && streamResult.stream !== undefined) {
            // Read again when the stream brings a kind of device the list has no names for yet: the camera allowed
            // after the microphone shows its names without a reload.
            const tracks = {
                video: streamResult.stream.getVideoTracks().length > 0,
                audio: streamResult.stream.getAudioTracks().length > 0,
            };
            if (deviceListCanBeQueried === false || listLacksNamesFor(tracks, get(deviceListStore))) {
                queryDeviceList();
                deviceListCanBeQueried = true;
            }
        }
    });

    // Devices often change in bursts (a virtual audio app registers several devices one by one),
    // so wait for the list to settle before querying it.
    let deviceChangeTimeout: ReturnType<typeof setTimeout> | undefined;
    const onDeviceChange = () => {
        clearTimeout(deviceChangeTimeout);
        deviceChangeTimeout = setTimeout(queryDeviceList, DEVICE_CHANGE_SETTLE_DELAY_MS);
    };

    if (navigator.mediaDevices) {
        navigator.mediaDevices.addEventListener("devicechange", onDeviceChange);
    }

    return function stop() {
        unsubscribe();
        clearTimeout(deviceChangeTimeout);
        if (navigator.mediaDevices) {
            navigator.mediaDevices.removeEventListener("devicechange", onDeviceChange);
        }
    };
});

export const cameraListStore = derived(deviceListStore, ($deviceListStore) => {
    if ($deviceListStore === undefined) {
        return undefined;
    }

    return removeDuplicateDevices($deviceListStore.filter((device) => device.kind === "videoinput"));
});

export const microphoneListStore = derived(deviceListStore, ($deviceListStore) => {
    if ($deviceListStore === undefined) {
        return undefined;
    }

    return removeDuplicateDevices($deviceListStore.filter((device) => device.kind === "audioinput"));
});

export const speakerListStore = derived(deviceListStore, ($deviceListStore) => {
    if ($deviceListStore === undefined) {
        return undefined;
    }

    // Livekit does not support audio output device selection on Safari
    // Code: https://github.com/livekit/client-sdk-js/blob/dbaf7a9b784114728857a447734bc5d5453345b4/src/room/utils.ts#L144C1-L153C2
    // And it seems there is no plan to support it. Issue: https://github.com/livekit/components-js/issues/1216
    // Because the audio output selector should work in full-mesh WebRTC AND in Livekit, we have to support the same
    // features in both modes. So we disable audio output device selection on Safari here.
    if (isSafari() || isIOS()) {
        return;
    }

    return removeDuplicateDevices($deviceListStore.filter((device) => device.kind === "audiooutput"));
});

export const selectDefaultSpeaker = () => {
    const devices = get(speakerListStore);
    if (devices !== undefined && devices.length > 0) {
        speakerSelectedStore.set(devices[0].deviceId);
    } else {
        speakerSelectedStore.set("");
    }
};

// This is a singleton so no need to unsubscribe
//eslint-disable-next-line svelte/no-ignored-unsubscribe
speakerListStore.subscribe((devices) => {
    if (devices === undefined) {
        return;
    }
    // if the previous speaker used isn`t defined in the list, apply default speaker
    const previousSpeakerId = get(speakerSelectedStore);
    const previousAudioOutputDevice = devices.find((device) => device.deviceId === previousSpeakerId);
    if (previousAudioOutputDevice === undefined) {
        selectDefaultSpeaker();
    }
});

export const speakerSelectedStore = writable<string | undefined>(localUserStore.getSpeakerDeviceId() ?? undefined);

function removeDuplicateDevices(devices: MediaDeviceInfo[]) {
    const uniqueDevices = new Map<string, MediaDeviceInfo>();
    devices.forEach((device) => {
        uniqueDevices.set(device.deviceId, device);
    });
    return Array.from(uniqueDevices.values());
}

function isConstrainDOMStringParameters(param: ConstrainDOMString): param is ConstrainDOMStringParameters {
    return (
        typeof param === "object" &&
        ((param as ConstrainDOMStringParameters).ideal !== undefined ||
            (param as ConstrainDOMStringParameters).exact !== undefined)
    );
}

// TODO: detect the new webcam and automatically switch on it.
// It is ok to not unsubscribe to this store because it is a singleton.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
cameraListStore.subscribe((devices) => {
    // Store not initialized yet
    if (devices === undefined) {
        return;
    }
    // If the selected camera is unplugged, let's remove the constraint on deviceId
    const constraints = get(videoConstraintStore);
    const deviceId = constraints.deviceId;
    if (!deviceId) {
        return;
    }

    // If we cannot find the device ID, let's remove it.
    if (isConstrainDOMStringParameters(deviceId)) {
        if (!devices.find((device) => device.deviceId === deviceId.exact)) {
            requestedCameraDeviceIdStore.set(undefined);
        }
    }
});

// It is ok to not unsubscribe to this store because it is a singleton.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
microphoneListStore.subscribe((devices) => {
    // Store not initialized yet
    if (devices === undefined) {
        return;
    }

    // If the selected camera is unplugged, let's remove the constraint on deviceId
    const constraints = get(audioConstraintStore);
    if (typeof constraints === "boolean") {
        return;
    }
    const deviceId = constraints.deviceId;
    if (!deviceId) {
        return;
    }

    // If we cannot find the device ID, let's remove it.
    if (isConstrainDOMStringParameters(deviceId)) {
        if (!devices.find((device) => device.deviceId === deviceId.exact)) {
            requestedMicrophoneDeviceIdStore.set(undefined);
        }
    }
});

// It is ok to not unsubscribe to this store because it is a singleton.
// eslint-disable-next-line svelte/no-ignored-unsubscribe
localStreamStore.subscribe((streamResult) => {
    if (streamResult.type === "error") {
        if (streamResult.error.name === BrowserTooOldError.NAME || streamResult.error.name === WebviewOnOldIOS.NAME) {
            errorStore.addErrorMessage(streamResult.error);
        }
    }
});

// When the stream is initialized, the new sound constraint is recreated and the first speaker is set.
// If the user did not select the new speaker, the first new speaker cannot be selected automatically.
// It is ok to not unsubscribe to this store because it is a singleton.
// // eslint-disable-next-line svelte/no-ignored-unsubscribe
/*speakerSelectedStore.subscribe((speaker) => {
    const oldValue = localUserStore.getSpeakerDeviceId();
    const currentValue = speaker;
    const speakerList = get(speakerListStore);
    const oldDevice =
        oldValue && speakerList
            ? speakerList.find((mediaDeviceInfo) => mediaDeviceInfo.deviceId == oldValue)
            : undefined;
    if (
        oldDevice !== undefined &&
        speakerList !== undefined &&
        currentValue !== oldDevice.deviceId &&
        speakerList.find((value) => value.deviceId == oldValue)
    ) {
        console.warn("speakerSelectedStore.subscribe", oldValue, currentValue, oldDevice.deviceId);
        speakerSelectedStore.set(oldDevice.deviceId);
    }
});*/

function createVideoBandwidthStore() {
    const { subscribe, set } = writable<number | "unlimited">(localUserStore.getVideoBandwidth());

    return {
        subscribe,
        setBandwidth: (bandwidth: number | "unlimited") => {
            set(bandwidth);
            localUserStore.setVideoBandwidth(bandwidth);
        },
    };
}

export const videoBandwidthStore = createVideoBandwidthStore();

export const lastNewMediaDeviceDetectedStore = writable<MediaDeviceInfo[]>([]);

/**
 * Subscribe to background config changes to update the transformer
 * This avoids recreating the entire stream when only parameters change
 */
const backgroundConfigStoreSubscription = backgroundConfigStore.subscribe(($config) => {
    // Skip if no transformer exists yet. A transformer still starting gets the change too: it applies it once ready.
    if (!backgroundTransformer) {
        return;
    }

    updateBackgroundProcessor({
        mode: $config.mode,
        blurAmount: $config.blurAmount,
        backgroundImage: $config.backgroundImage,
    });
});
export const unsubscribeBackgroundConfigStoreSubscription = () => {
    backgroundConfigStoreSubscription();
};
