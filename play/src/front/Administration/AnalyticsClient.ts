import type { PostHog } from "posthog-js";
import { POSTHOG_API_KEY, POSTHOG_URL, RELEASE_VERSION } from "../Enum/EnvironmentVariable";
import type { Emoji } from "../Stores/Utils/emojiSchema";
import { NavigationLoad } from "./NavigationLoad";
import {
    isEmailIdentity,
    isSafeAnalyticsId,
    KEEP_OUT_OF_RECORDINGS,
    keepPrivate,
    loadProperties,
    READY_EVENT,
    maskedNetworkRequest,
    maskedReplayAddress,
    withoutQueryOrHash,
} from "./AnalyticsPrivacy";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare let window: any;

/** Where a say, think or emote was triggered from. */
export type ExpressionSource = "keyboard" | "emoji_menu" | "express_tray";

/** What caused the chat panel to open. Anything that sets the visibility store directly is "unknown". */
export type ChatOpenSource = "button" | "bubble" | "area" | "notification" | "script" | "person" | "unknown";

class AnalyticsClient {
    private readonly navigation = new NavigationLoad();
    private posthogPromise: Promise<PostHog> | undefined;

    constructor() {
        const postHogApiKey = POSTHOG_API_KEY;
        if (postHogApiKey && POSTHOG_URL) {
            this.posthogPromise = import("posthog-js").then(({ default: posthog }) => {
                posthog.init(postHogApiKey, {
                    api_host: POSTHOG_URL,
                    // Only people who were identified (by Orbit's id) get a profile.
                    person_profiles: "identified_only",
                    // Clicks carry no text: what people read or type is never in an event.
                    mask_all_text: true,
                    // The last check on every event before it leaves the browser (see keepPrivate).
                    before_send: (event) => keepPrivate(event, postHogApiKey),
                    // Console lines may hold anything: they are never recorded, whatever the project says.
                    enable_recording_console_log: false,
                    // A browser an earlier version identified by email starts again as an anonymous one: PostHog keeps
                    // that id in the browser, and every event would carry it. This runs before PostHog's first request
                    // (the feature flags one reads the saved id and skips before_send). Past events stay as they are.
                    loaded: (loadedPosthog) => {
                        if (isEmailIdentity(loadedPosthog.get_distinct_id())) loadedPosthog.reset();
                    },
                    session_recording: {
                        // Replays show every input and every piece of text as asterisks, and no request bodies.
                        maskAllInputs: true,
                        maskTextSelector: "*",
                        // What sits under this class is not recorded at all (the computer screen of a Brick), whatever the project's settings say
                        blockClass: KEEP_OUT_OF_RECORDINGS,
                        maskCapturedNetworkRequestFn: (request) => maskedNetworkRequest(request),
                        // The page address in a replay (it carries chat room ids in its hash)
                        maskNetworkRequestFn: (request) => maskedReplayAddress(request),
                    },
                });
                //the posthog toolbar need a reference in window to be able to work
                window.posthog = posthog;
                return posthog;
            });
        }
    }

    /**
     * Tells PostHog who this is: Orbit's id for the person (their page in Orbit is /admin/users/<id>), and nothing
     * else about them. Never the email, which is also the game's `uuid` for somebody who signed in. Without an id
     * the person stays anonymous.
     */
    identifyUser(orbitUserId: string | null | undefined): void {
        if (!isSafeAnalyticsId(orbitUserId)) {
            // No id from Orbit now: whoever this browser was identified as before is not this person
            this.posthogPromise
                ?.then((posthog) => {
                    if (posthog.get_property("$user_state") === "identified") posthog.reset();
                })
                .catch((e) => console.error(e));
            return;
        }
        this.posthogPromise
            ?.then((posthog) => {
                // The same person on the same browser is already known by this id.
                if (posthog.get_distinct_id() === orbitUserId) return;
                posthog.identify(orbitUserId, { wa: true });
            })
            .catch((e) => console.error(e));
    }

    loggedWithSso(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-logged-sso");
            })
            .catch((e) => console.error(e));
    }

    loggedWithToken(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-logged-token");
            })
            .catch((e) => console.error(e));
    }

    measureJoin(ready: Promise<void>, signedIn: boolean) {
        return this.navigation.join(ready, signedIn, RELEASE_VERSION, (properties) => {
            this.posthogPromise
                ?.then((posthog) => posthog.capture(READY_EVENT, loadProperties(properties)))
                .catch(() => undefined);
        });
    }

    enteredRoom(roomId: string, roomGroup: string | null): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("$pageView", { roomId, roomGroup });
                posthog.capture("enteredRoom");
            })
            .catch((e) => console.error(e));
    }

    openedMenu(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-opened-menu");
            })
            .catch((e) => console.error(e));
    }

    launchEmote(emote: Emoji, source: ExpressionSource): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-emote-launch", { ...emote, source });
            })
            .catch((e) => console.error(e));
    }

    editEmote(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-emote-edit");
            })
            .catch((e) => console.error(e));
    }

    clickOnCustomButton(id: string, label?: string, toolTip?: string, imageSrc?: string) {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-custom-button", { id, label, toolTip, imageSrc });
            })
            .catch((e) => console.error(e));
    }

    enteredMeetingRoom(roomName: string, roomId: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-entered-meeting-room", { roomName, roomId });
            })
            .catch((e) => console.error(e));
    }

    validationName(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-name-validation");
            })
            .catch((e) => console.error(e));
    }

    validationWoka(scene: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-woka-validation", { scene });
            })
            .catch((e) => console.error(e));
    }

    validationVideo(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-video-validation");
            })
            .catch((e) => console.error(e));
    }

    /** New feature analytics **/
    openedChat(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-opened-chat");
            })
            .catch((e) => console.error(e));
    }

    openInvite(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-opened-invite");
            })
            .catch((e) => console.error(e));
    }

    lockDiscussion(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_lockroom");
            })
            .catch((e) => console.error(e));
    }

    screenSharing(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-screensharing");
            })
            .catch((e) => console.error(e));
    }

    follow(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_follow");
            })
            .catch((e) => console.error(e));
    }

    camera(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_camera");
            })
            .catch((e) => console.error(e));
    }

    microphone(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_microphone");
            })
            .catch((e) => console.error(e));
    }

    openBackgroundSettings(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_open_background_settings");
            })
            .catch((e) => console.error(e));
    }

    selectCamera(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_select_camera");
            })
            .catch((e) => console.error(e));
    }

    selectMicrophone(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_select_microphone");
            })
            .catch((e) => console.error(e));
    }

    selectSpeaker(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_select_speaker");
            })
            .catch((e) => console.error(e));
    }

    settingMicrophone(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_microphone", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    settingBackground(background: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_background", {
                    backgroundType: background,
                });
            })
            .catch((e) => console.error(e));
    }

    settingCamera(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_camera", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    settingNotification(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_notification", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    settingPictureInPicture(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_picture_in_picture", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    settingFullscreen(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_fullscreen", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    settingAskWebsite(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_ask_website", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    settingRequestFollow(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_request_follow", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    settingDecreaseAudioVolume(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_decrease_audio_volume", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    login(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_login");
            })
            .catch((e) => console.error(e));
    }

    logout(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_logout");
            })
            .catch((e) => console.error(e));
    }

    /**
     * The next person on this browser starts anonymous: not linked to the one who was here. Called when somebody signs
     * out and when the game starts a new guest (a refused token, a first visit).
     */
    forgetPerson(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.reset();
            })
            .catch((e) => console.error(e));
    }

    openedWebsite(url: URL): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_opened_website", { url: withoutQueryOrHash(url.toString()) });
            })
            .catch((e) => console.error(e));
    }

    menuCredit(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_credit");
            })
            .catch((e) => console.error(e));
    }

    menuProfile(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_profile");
            })
            .catch((e) => console.error(e));
    }

    menuSetting() {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_setting");
            })
            .catch((e) => console.error(e));
    }

    menuInvite(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_invite");
            })
            .catch((e) => console.error(e));
    }

    menuChat(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_chat");
            })
            .catch((e) => console.error(e));
    }

    menuCustom(name: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_custom", { name });
            })
            .catch((e) => console.error(e));
    }

    menuShortcuts(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_shortcuts");
            })
            .catch((e) => console.error(e));
    }

    globalMessage(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_globalmessage");
            })
            .catch((e) => console.error(e));
    }

    sendGlocalTextMessage(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_globalmessage_send");
            })
            .catch((e) => console.error(e));
    }

    sendGlobalSoundMessage(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_globalmessage_sound");
            })
            .catch((e) => console.error(e));
    }

    reportIssue(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_report");
            })
            .catch((e) => console.error(e));
    }

    inviteCopyLink(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_invite_copylink");
            })
            .catch((e) => console.error(e));
    }

    inviteCopyLinkWalk(value: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_menu_invite_copylink_walk", {
                    checkbox: value,
                });
            })
            .catch((e) => console.error(e));
    }

    editCompanion(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_edit_companion");
            })
            .catch((e) => console.error(e));
    }

    editCamera(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_edit_camera");
            })
            .catch((e) => console.error(e));
    }

    editName(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_edit_name");
            })
            .catch((e) => console.error(e));
    }

    editWoka(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_edit_woka");
            })
            .catch((e) => console.error(e));
    }

    goToPersonalDesk(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_go_to_personal_desk");
            })
            .catch((e) => console.error(e));
    }

    unclaimPersonalDesk(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_unclaim_personal_desk");
            })
            .catch((e) => console.error(e));
    }

    selectWoka(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_wokascene_select");
            })
            .catch((e) => console.error(e));
    }

    selectCompanion(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_companionscene_select");
            })
            .catch((e) => console.error(e));
    }

    selectCustomWoka(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_wokascene_custom");
            })
            .catch((e) => console.error(e));
    }

    layoutPresentChange(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_layout_present");
            })
            .catch((e) => console.error(e));
    }

    addNewParticipant(): void {
        this.posthogPromise
            ?.then((posthog) => {
                // Nothing about the other person: their uuid is their email once they have signed in.
                posthog.capture("wa_spontaneous_discussion");
            })
            .catch((e) => console.error(e));
    }

    openMegaphone(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_action_megaphone");
            })
            .catch((e) => console.error(e));
    }

    startMegaphone(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_start_megaphone");
            })
            .catch((e) => console.error(e));
    }

    stopMegaphone(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_stop_megaphone");
            })
            .catch((e) => console.error(e));
    }

    toggleMapEditor(open: boolean): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_mapeditor_${open ? "open" : "close"}`);
            })
            .catch((e) => console.error(e));
    }

    addMapEditorProperty(type: string, propertyName: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                // 8 decembre 2023: this event is not used anymore
                // posthog.capture(`wa_map-editor_${type}_add_${propertyName}_property`);
                posthog.capture(`wa_map-editor_add_property`, {
                    name: propertyName,
                    type,
                });
            })
            .catch((e) => console.error(e));
    }

    removeMapEditorProperty(type: string, propertyName: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                // 8 decembre 2023: this event is not used anymore
                // posthog.capture(`wa_map-editor_${type}_remove_${propertyName}_property`);
                posthog.capture(`wa_map-editor_remove_property`, {
                    name: propertyName,
                    type,
                });
            })
            .catch((e) => console.error(e));
    }

    openMapEditorTool(toolName: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                // 8 decembre 2023: this event is not used anymore
                // posthog.capture(`wa_map-editor_open_${toolName}`);
                posthog.capture(`wa_map-editor_open_tool`, {
                    name: toolName,
                });
            })
            .catch((e) => console.error(e));
    }

    clickPropertyMapEditor(name: string, style?: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_map-editor_click_property`, {
                    name,
                    style,
                });
            })
            .catch((e) => console.error(e));
    }

    enterAreaMapEditor(id: string, name: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_map-editor_enter_area`, {
                    id,
                    name,
                });
            })
            .catch((e) => console.error(e));
    }

    leaveAreaMapEditor(id: string, name: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_map-editor_leaver_area`, {
                    id,
                    name,
                });
            })
            .catch((e) => console.error(e));
    }

    turnTestSuccess(protocol: string | null): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_turn_test_success`, { protocol });
            })
            .catch((e) => console.error(e));
    }

    turnTestFailure(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_turn_test_failure`);
            })
            .catch((e) => console.error(e));
    }
    turnTestTimeout(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_turn_test_timeout`);
            })
            .catch((e) => console.error(e));
    }

    noVideoStreamReceived(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_no_video_stream_received`);
            })
            .catch((e) => console.error(e));
    }

    moreActionMetting(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_more_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    pinMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_pin_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    muteMicrophoneMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_mute_microphone_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    muteMicrophoneEverybodyMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_mute_microphone_everybody_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    muteVideoMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_mute_video_meeting_action");
            })
            .catch((e) => console.error(e));
    }
    muteVideoEverybodyMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_mute_video_everybody_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    kickoffMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_kickoff_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    sendPrivateMessageMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_send_private_message_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    reportMeetingAction(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_report_meeting_action");
            })
            .catch((e) => console.error(e));
    }

    openExplorationMode(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_map-exploration-open`);
            })
            .catch((e) => console.error(e));
    }

    closeExplorationMode(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture(`wa_map-exploration-close`);
            })
            .catch((e) => console.error(e));
    }

    openedRoomList(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-opened-room-list");
            })
            .catch((e) => console.error(e));
    }

    openedPopup(targetRectangle: string, id: number): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_opened_popup", { targetRectangle, id });
            })
            .catch((e) => console.error(e));
    }

    openGlobalMessage(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_action_globalmessage");
            })
            .catch((e) => console.error(e));
    }

    openGlobalAudio(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_action_globalaudio");
            })
            .catch((e) => console.error(e));
    }

    openExternalModuleCalendar(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-opened-external-module-calendar");
            })
            .catch((e) => console.error(e));
    }

    openExternalModuleTodoList(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-opened-external-module-todolist");
            })
            .catch((e) => console.error(e));
    }

    openExternalModule(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa-opened-external-module");
            })
            .catch((e) => console.error(e));
    }

    settingAudioVolume(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_setting_audio_volume");
            })
            .catch((e) => console.error(e));
    }

    openPicker(applicationName: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_map-editor_open_picker", { applicationName });
            })
            .catch((e) => console.error(e));
    }

    openApplicationWithoutPicker(applicationName: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_map-editor_open_application", { applicationName });
            })
            .catch((e) => console.error(e));
    }

    openCowebsiteInNewTab(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_open_cowebsite_in_new_tab");
            })
            .catch((e) => console.error(e));
    }
    copyCowebsiteLink(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_copy_cowebsite_link");
            })
            .catch((e) => console.error(e));
    }
    closeCowebsite(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_close_cowebsite");
            })
            .catch((e) => console.error(e));
    }
    fullScreenCowebsite(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_fullscreen_cowebsite");
            })
            .catch((e) => console.error(e));
    }
    switchCowebsite(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_switch_cowebsite");
            })
            .catch((e) => console.error(e));
    }
    openProfileMenu(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_open_profile_menu");
            })
            .catch((e) => console.error(e));
    }
    filterInMapExplorer(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_filter_in_map_explorer");
            })
            .catch((e) => console.error(e));
    }
    resizeCameraLayout(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_resize_camera_layout");
            })
            .catch((e) => console.error(e));
    }
    openUserList(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_open_user_list");
            })
            .catch((e) => console.error(e));
    }
    openMessageList(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_open_message_list");
            })
            .catch((e) => console.error(e));
    }

    sendMessageFromUserList(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_send_message_from_user_list");
            })
            .catch((e) => console.error(e));
    }
    createMatrixRoom(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_create_matrix_room");
            })
            .catch((e) => console.error(e));
    }
    createMatrixFolder(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_create_matrix_folder");
            })
            .catch((e) => console.error(e));
    }
    startMatrixEncryptionConfiguration(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_start_matrix_encryption_configuration");
            })
            .catch((e) => console.error(e));
    }
    externalModuleChatBandClick(externalModuleName: string, action: string): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_external_module_chat_band_click", {
                    externalModuleName,
                    action,
                });
            })
            .catch((e) => console.error(e));
    }
    dragDropFile() {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_drag_drop_file");
            })
            .catch((e) => console.error(e));
    }
    openSayBubble(source: ExpressionSource): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_say_bubble_open", { source });
            })
            .catch((e) => console.error(e));
    }
    openThinkBubble(source: ExpressionSource): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_think_bubble_open", { source });
            })
            .catch((e) => console.error(e));
    }
    /** A say or think bubble was actually sent (not just the popup opened). Never carries the text. */
    saySent(type: "say" | "think", source: ExpressionSource): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_say_sent", { type, source });
            })
            .catch((e) => console.error(e));
    }
    /** A quick phrase was sent from the Express tray. Only its slot index, never its text. */
    quickPhraseSent(index: number): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_quick_phrase_sent", { index });
            })
            .catch((e) => console.error(e));
    }
    /** The Express tray was opened: "tap" to express, "edit" by long-press or right-click. */
    expressTrayOpened(mode: "tap" | "edit" | "keyboard"): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_express_tray_opened", { mode });
            })
            .catch((e) => console.error(e));
    }
    raiseHand(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_raise_hand");
            })
            .catch((e) => console.error(e));
    }
    /** Why the hand went down: lowered by its owner, after they spoke, or by a moderator. */
    lowerHand(reason: "self" | "spoke" | "moderator"): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_lower_hand", { reason });
            })
            .catch((e) => console.error(e));
    }
    /** "Keep it raised" after speaking with the hand up. */
    keepHandRaised(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_keep_hand_raised");
            })
            .catch((e) => console.error(e));
    }
    /** The chat panel went from closed to open. Tab switches inside an open panel don't count. */
    chatPanelOpened(source: ChatOpenSource): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_chat_panel_opened", { source });
            })
            .catch((e) => console.error(e));
    }
    /** The user submitted something from the chat composer. Never carries text, names or room ids. */
    chatMessageSent(kind: "proximity" | "matrix"): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_chat_message_sent", { kind });
            })
            .catch((e) => console.error(e));
    }
    chatUploadFailed(reason: string, status: number | undefined, count: number): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_chat_upload_failed", { reason, status, count });
            })
            .catch((e) => console.error(e));
    }
    clickTopOpenMapExplorer(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_click_top_open_map_explorer");
            })
            .catch((e) => console.error(e));
    }
    clickCenterToUser(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_click_center_to_user");
            })
            .catch((e) => console.error(e));
    }
    clickToZoomIn(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_click_to_zoom_in");
            })
            .catch((e) => console.error(e));
    }
    clickToZoomOut(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_click_to_zoom_out");
            })
            .catch((e) => console.error(e));
    }
    clickPictureInPicture(open: boolean): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_click_picture_in_picture", { open });
            })
            .catch((e) => console.error(e));
    }
    goToUser(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_go_to_user");
            })
            .catch((e) => console.error(e));
    }
    /** The "Get the Universe app" card was shown. */
    installCardShown(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_install_card_shown");
            })
            .catch((e) => console.error(e));
    }
    /** The ✕ of the install card: it comes back later. */
    installCardDismissed(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_install_card_dismissed");
            })
            .catch((e) => console.error(e));
    }
    /** Universe was installed as an app: from the card or the menu, from the browser's own menu, or seen running as one. */
    appInstalled(source: "card" | "menu" | "browser" | "app"): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_app_installed", { source });
            })
            .catch((e) => console.error(e));
    }
    /** The window size had changed without a `resize` (found when the page was shown again): the app was resized. */
    viewportResync(properties: {
        fromWidth: number;
        fromHeight: number;
        toWidth: number;
        toHeight: number;
        reason: string;
    }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_viewport_resync", properties);
            })
            .catch((e) => console.error(e));
    }
    /** The page was found zoomed in (the app enlarged, cut off at the edges) and was put back. */
    pageZoomReset(properties: { scale: number; reason: string }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_page_zoom_reset", properties);
            })
            .catch((e) => console.error(e));
    }
    pageShiftReset(properties: { x: number; y: number; reason: string }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_page_shift_reset", properties);
            })
            .catch((e) => console.error(e));
    }
    showBusinessCard(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_show_business_card");
            })
            .catch((e) => console.error(e));
    }
    reportUser(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_report_user");
            })
            .catch((e) => console.error(e));
    }
    openWokaMenu(): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_open_woka_menu");
            })
            .catch((e) => console.error(e));
    }
    /** The game connection dropped: why, and whether the page had just been in the background. */
    connectionLost(properties: {
        cause: "no_ping" | "socket_closed" | "background_leave";
        closeCode?: number;
        hiddenMs: number;
    }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_connection_lost", properties);
            })
            .catch((e) => console.error(e));
    }
    /** The page came back to the foreground (after switching apps or tabs), and whether the connection held. */
    connectionResumed(properties: { hiddenMs: number; socketOpen: boolean }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_connection_resumed", properties);
            })
            .catch((e) => console.error(e));
    }
    /** A connection attempt that neither joined nor failed was dropped (and retried): after the time limit, or on resume. */
    connectAttemptDropped(properties: { reason: "timeout" | "resume"; pendingMs: number }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_connect_attempt_dropped", properties);
            })
            .catch((e) => console.error(e));
    }

    /** Orbit opened, and what opened it (the button, a quest's Show me, the game asking for a page, on its own, or again after a reconnect). */
    orbitOpened(properties: { source: "button" | "quest" | "link" | "auto" | "resume" }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_orbit_opened", properties);
            })
            .catch((e) => console.error(e));
    }

    /** The interface had stopped updating (see StoreFreezeWatchdog), and whether the page was reloaded. */
    uiFrozen(properties: { reloaded: boolean }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_ui_frozen", properties);
            })
            .catch((e) => console.error(e));
    }

    /** The game was still not back long after a dropped connection: the page reloads itself (or would, if it just did). */
    reconnectStuck(properties: {
        stuckMs: number;
        screen: "reconnecting" | "none";
        sceneLoaded: boolean;
        reloaded: boolean;
    }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_reconnect_stuck", properties);
            })
            .catch((e) => console.error(e));
    }
    /** Back in the room after a dropped connection, and how long that took. */
    connectionRestored(properties: { downMs: number }): void {
        this.posthogPromise
            ?.then((posthog) => {
                posthog.capture("wa_connection_restored", properties);
            })
            .catch((e) => console.error(e));
    }
}
export const analyticsClient = new AnalyticsClient();
