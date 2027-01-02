import { z } from "zod";
import { PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH, PEER_VIDEO_RECOMMENDED_BANDWIDTH } from "../Enum/EnvironmentVariable";
import type { Emoji } from "../Stores/Utils/emojiSchema";
import { arrayEmoji } from "../Stores/Utils/emojiSchema";
import type { QuickPhrase } from "../Stores/Utils/quickPhraseSchema";
import { arrayQuickPhrase } from "../Stores/Utils/quickPhraseSchema";
import type { RequestedStatus } from "../Rules/StatusRules/statusRules";
import { requestedStatusFactory } from "../Rules/StatusRules/StatusFactory/RequestedStatusFactory";
import { INITIAL_SIDEBAR_WIDTH } from "../Stores/ChatStore";
import { isAndroid, isIOS } from "../WebRtc/DeviceUtils";
import type { InstallCardRecord } from "../Install/InstallApp";
import type { VoiceChoice } from "../Chat/Bots/VoiceMode";
import { DEFAULT_VOICE_CHOICE, VOICE_CHOICES } from "../Chat/Bots/VoiceMode";
import type { LocalUser } from "./LocalUser";
import { areCharacterTexturesValid, isUserNameValid } from "./LocalUserUtils";

const playerNameKey = "playerName";
const selectedPlayerKey = "selectedPlayer";
const customCursorPositionKey = "customCursorPosition";
const requestedCameraStateKey = "requestedCameraStateKey";
const requestedMicrophoneStateKey = "requestedMicrophoneStateKey";
const characterTexturesKey = "characterTextures";
const guestCharacterTexturesKey = "guestCharacterTextures";
// Only names a guest typed are kept here. A new key, so no name an earlier build backed up can come back (#1271).
const guestNameKey = "guestTypedPlayerNameBackup";
// The name a guest typed last: the only name backupGuestName keeps aside (#1271).
const guestTypedNameKey = "guestTypedPlayerName";
const playerNameIsAccountsKey = "playerNameIsAccounts";
const companionKey = "companion";
const guestCompanionKey = "guestCompanion";
const audioPlayerVolumeKey = "audioVolume";
const audioPlayerMuteKey = "audioMute";
const helpCameraSettingsShown = "helpCameraSettingsShown";
const fullscreenKey = "fullscreen";
const blockAudio = "blockAudio";
const forceCowebsiteTriggerKey = "forceCowebsiteTrigger";
const ignoreFollowRequests = "ignoreFollowRequests";
const decreaseAudioPlayerVolumeWhileTalking = "decreaseAudioPlayerVolumeWhileTalking";
const disableAnimations = "disableAnimations";
const lastRoomUrl = "lastRoomUrl";
const authToken = "authToken";
const guestTokenAsideKey = "guestTokenAside";
/** How long a guest's token kept aside for sign-in stays good: long enough to sign in, not for the next person on a shared device. */
export const GUEST_TOKEN_ASIDE_MS = 30 * 60 * 1000;
/** Where a guest's chat with the Brick is kept, on this device only (#1997). */
const guestBrickChatKey = "guestBrickChat";
const guestBrickChatTakenKey = "guestBrickChatTaken";
const notification = "notificationPermission";
const allowPictureInPicture = "allowPictureInPicture";
const chatSounds = "chatSounds";
const preferredVideoInputDevice = "preferredVideoInputDevice";
const preferredAudioInputDevice = "preferredAudioInputDevice";
const cacheAPIIndex = "workavdenture-cache";
const userProperties = "user-properties";
const cameraPrivacySettings = "cameraPrivacySettings";
const microphonePrivacySettings = "microphonePrivacySettings";
// Phones keep their own "Keep microphone active in away mode" setting, off unless the person turns it on. Leaving the
// browser on a phone usually means using the camera or taking a call, which a live microphone blocks. The shared key
// above was saved as "on" automatically the first time the game read it, so phones start fresh rather than reuse it.
const phoneMicrophonePrivacySettings = "phoneMicrophonePrivacySettings";
const emojiFavorite = "emojiFavorite";
const quickPhrases = "quickPhrases";
const speakerDeviceId = "speakerDeviceId";
const matrixUserId = "matrixUserId";
const matrixAccessToken = "matrixAccessToken";
const matrixAccessTokenExpireDate = "matrixAccessTokenExpireDate";
const matrixRefreshToken = "matrixRefreshToken";
const matrixDeviceId = "matrixDeviceId";
const matrixLoginToken = "matrixLoginToken";
const requestedStatus = "RequestedStatus";
const matrixGuest = "matrixGuest";
const volumeProximityDiscussion = "volumeProximityDiscussion";
const foldersOpened = "foldersOpened";
const cameraContainerHeightKey = "cameraContainerHeight";
const chatSideBarWidthKey = "chatSideBarWidth";
const mapEditorSideBarWidthKey = "mapEditorSideBarWidthKey";
const lookAroundHintSeenKey = "lookAroundHintSeen";
const editHintSeenKey = "editHintSeen";
const recentEditObjectsKey = "recentEditObjects";
const bubbleSound = "bubbleSound";
const voiceChoiceKey = "voiceChoice";
const knownMediaDevices = "knownMediaDevices";
// The old flag "the card was shown once": only read to move it to the record (installCard).
const installCardSeenKey = "installCardSeen";
const installCardKey = "installCard";
const installReportedKey = "installReported";
const ignoredNewMediaDevices = "ignoredNewMediaDevices";

const isInstallCardRecord = z.object({
    lastShownAt: z.number().finite(),
    closeStreak: z.number().int().min(0),
    lastClosed: z.boolean(),
}) satisfies z.ZodType<InstallCardRecord>;

const INITIAL_MAP_EDITOR_SIDEBAR_WIDTH = 448;

const JwtAuthToken = z
    .object({
        accessToken: z.string().optional().nullable(),
    })
    .partial();

type JwtAuthToken = z.infer<typeof JwtAuthToken>;

const FoldersOpenedSchema = z.union([z.null(), z.array(z.string()).transform((arr) => new Set(arr))]);
const KnownMediaDevicesSchema = z.array(z.string());

interface PlayerVariable {
    value: undefined;
    isPublic: boolean;
}

/**
 * What the storage refused to take, so that the choice still holds for as long as the page is open.
 * Null is a removal it refused.
 */
const unsaved = new Map<string, string | null>();
/** What could not be read just now: nothing built on it is saved, as it would take the place of what is there. */
const unread = new Set<string>();

/**
 * Saves a setting for next time. A storage that refuses the write (full, or blocked by the browser) costs only that:
 * it must not break off what the setting was changed for, such as turning a device off.
 */
function remember(key: string, value: string): void {
    try {
        localStorage.setItem(key, value);
        unsaved.delete(key);
    } catch (e) {
        unsaved.set(key, value);
        console.warn("Could not save a setting", key, e);
    }
}

/**
 * Reads a saved setting. A storage that throws on reading (blocked by the browser while the game runs) reads as never
 * set: these reads happen while the camera and microphone are worked out, and an error there stalls every store, so a
 * later "off" would never reach the device.
 */
function recall(key: string): string | null {
    const kept = unsaved.get(key);
    if (kept !== undefined) return kept;
    try {
        const value = localStorage.getItem(key);
        unread.delete(key);
        return value;
    } catch (e) {
        unread.add(key);
        console.warn("Could not read a setting", key, e);
        return null;
    }
}

/** A camera or microphone choice: on when never saved, off when it cannot be read. */
function requested(key: string): boolean {
    try {
        const value = unsaved.has(key) ? unsaved.get(key) : localStorage.getItem(key);
        return JSON.parse(value || "true");
    } catch (e) {
        console.warn("Could not read a setting", key, e);
        return false;
    }
}

function forget(key: string): void {
    try {
        localStorage.removeItem(key);
        unsaved.delete(key);
    } catch (e) {
        unsaved.set(key, null);
        console.warn("Could not remove a setting", key, e);
    }
}

class LocalUserStore {
    private jwt: JwtAuthToken | undefined;
    private name: string | undefined;
    /** The saved name may be another account's, and that could not be checked. */
    private nameSetAside = false;

    saveUser(localUser: LocalUser) {
        localStorage.setItem("localUser", JSON.stringify(localUser));
    }

    getLocalUser(): LocalUser | null {
        const data = recall("localUser");
        return data ? JSON.parse(data) : null;
    }

    /**
     * fromAccount: the account's name (from Orbit, or a rename while signed in), not one a guest typed. It is kept
     * against the signed-in user, so another account on this device doesn't take it.
     */
    setName(name: string, fromAccount = false): void {
        this.name = name;
        localStorage.setItem(playerNameKey, name);
        if (fromAccount) {
            localStorage.setItem(playerNameIsAccountsKey, this.getLocalUser()?.uuid ?? "true");
        } else {
            localStorage.removeItem(playerNameIsAccountsKey);
            localStorage.setItem(guestTypedNameKey, name);
        }
    }

    /** The name this device last got as this account's own (see setName), if it holds one. */
    getAccountName(userUuid: string): string | null {
        return recall(playerNameIsAccountsKey) === userUuid ? this.getName() : null;
    }

    /**
     * Keeps a guest's name aside before signing in. The device keeps the account's name while signed in (#1192), and
     * signing out gives the guest's own back (restoreGuestName), as with the woka.
     */
    backupGuestName(): void {
        // Only a guest's: never the account's name the device kept, also once its sign-in was refused and the device
        // carried on as a guest.
        if (this.isLogged() || recall(playerNameIsAccountsKey) !== null) return;
        // And only one a guest typed: a name an older version stored may be an account's, and nothing tells them apart.
        const name = this.getName();
        if (name !== null && recall(guestTypedNameKey) === name) localStorage.setItem(guestNameKey, name);
    }

    /**
     * On signing out: the device goes back to the guest's own name, or to none, never the account's.
     * wasSignedIn: this device held an account's sign-in. Then a name nothing marks (stored by an older version, and not
     * one a guest typed) may be the account's too, and goes. Without it such a name stays: it is most likely a guest's.
     */
    restoreGuestName(wasSignedIn = false): void {
        // A guest's own name stays: it is only the account's name the device kept that goes (a guest can get here too,
        // when their token is refused).
        if (recall(playerNameIsAccountsKey) === null) {
            const name = this.getName();
            if (!wasSignedIn || name === null || recall(guestTypedNameKey) === name) return;
        }
        const backup = recall(guestNameKey);
        if (backup && isUserNameValid(backup)) {
            this.setName(backup);
            return;
        }
        this.name = undefined;
        localStorage.removeItem(playerNameKey);
        localStorage.removeItem(playerNameIsAccountsKey);
        localStorage.removeItem(guestTypedNameKey);
    }

    /**
     * Another account's name on this device, when this account is the one signed in now: the device goes back to the
     * guest's own name, or none. True when it did, so the game can be told.
     */
    dropOtherAccountsName(userUuid: string): boolean {
        const owner = recall(playerNameIsAccountsKey);
        // Whose the name held is cannot be told, so it is not used this time; nothing is written over
        this.nameSetAside = unread.has(playerNameIsAccountsKey);
        if (this.nameSetAside) {
            this.name = undefined;
            return true;
        }
        // "true" is a name marked when no user was saved yet: nothing says whose it is.
        if (owner === null || owner === "true" || owner === userUuid) return false;
        this.restoreGuestName();
        return true;
    }

    getName(): string | null {
        if (this.name) {
            return this.name;
        }
        if (this.nameSetAside) return null;
        const value = recall(playerNameKey) || "";
        return isUserNameValid(value) ? value : null;
    }

    setPlayerCharacterIndex(playerCharacterIndex: number): void {
        localStorage.setItem(selectedPlayerKey, "" + playerCharacterIndex);
    }

    getPlayerCharacterIndex(): number {
        return parseInt(recall(selectedPlayerKey) || "");
    }

    setCustomCursorPosition(activeRow: number, selectedLayers: number[]): void {
        localStorage.setItem(customCursorPositionKey, JSON.stringify({ activeRow, selectedLayers }));
    }

    getCustomCursorPosition(): { activeRow: number; selectedLayers: number[] } | null {
        return JSON.parse(recall(customCursorPositionKey) || "null");
    }

    getRequestedCameraState(): boolean {
        return requested(requestedCameraStateKey);
    }

    setRequestedCameraState(value: boolean): void {
        remember(requestedCameraStateKey, JSON.stringify(value));
    }

    getRequestedMicrophoneState(): boolean {
        return requested(requestedMicrophoneStateKey);
    }

    setRequestedMicrophoneState(value: boolean): void {
        remember(requestedMicrophoneStateKey, JSON.stringify(value));
    }

    setCharacterTextures(textureIds: string[]): void {
        localStorage.setItem(characterTexturesKey, JSON.stringify(textureIds));
    }

    getCharacterTextures(): string[] | null {
        const value = JSON.parse(recall(characterTexturesKey) || "null");
        return areCharacterTexturesValid(value) ? value : null;
    }

    /** Keeps a guest's companion aside before signing in, to give it back at sign-out (as with the name and avatar). */
    backupGuestCompanion(): void {
        if (this.isLogged() || this.storedTokenIsAccounts()) return;
        localStorage.setItem(guestCompanionKey, JSON.stringify(this.getCompanionTextureId()));
    }

    /**
     * On signing out: the device goes back to the guest's own companion, or to none. The account keeps its own, and the
     * next person here does not walk off with it.
     */
    restoreGuestCompanion(): void {
        const backup: unknown = JSON.parse(localStorage.getItem(guestCompanionKey) || "null");
        this.setCompanionTextureId(typeof backup === "string" ? backup : null);
        localStorage.removeItem(guestCompanionKey);
    }

    /**
     * Keeps the guest's woka aside before login clears it, so a guest who logs in and then logs out
     * (or abandons the login) comes back with the same woka instead of the woka picker.
     */
    backupGuestCharacterTextures(): void {
        const current = this.getCharacterTextures();
        if (current !== null) {
            localStorage.setItem(guestCharacterTexturesKey, JSON.stringify(current));
        }
    }

    /**
     * Restores the guest woka kept by backupGuestCharacterTextures(), only when no valid woka is stored.
     * A woka saved during the logged-in session (e.g. the account's own) always wins.
     */
    restoreGuestCharacterTextures(): boolean {
        if (this.getCharacterTextures() !== null || unread.has(characterTexturesKey)) {
            return false;
        }
        let backup: unknown;
        try {
            backup = JSON.parse(recall(guestCharacterTexturesKey) || "null");
        } catch {
            return false;
        }
        if (!Array.isArray(backup) || !backup.every((id) => typeof id === "string")) {
            return false;
        }
        if (!areCharacterTexturesValid(backup)) {
            return false;
        }
        this.setCharacterTextures(backup);
        return true;
    }

    setCompanionTextureId(textureId: string | null): void {
        return localStorage.setItem(companionKey, JSON.stringify(textureId));
    }

    getCompanionTextureId(): string | null {
        const companion = JSON.parse(recall(companionKey) || "null");

        if (typeof companion !== "string" || companion === "") {
            return null;
        }

        return companion;
    }

    wasCompanionSet(): boolean {
        return recall(companionKey) ? true : false;
    }

    setAudioPlayerVolume(value: number): void {
        remember(audioPlayerVolumeKey, "" + value);
    }

    getAudioPlayerVolume(): number {
        return parseFloat(recall(audioPlayerVolumeKey) || "1");
    }

    setAudioPlayerMuted(value: boolean): void {
        remember(audioPlayerMuteKey, value.toString());
    }

    getAudioPlayerMuted(): boolean {
        return recall(audioPlayerMuteKey) === "true";
    }

    setHelpCameraSettingsShown(): void {
        remember(helpCameraSettingsShown, "1");
    }

    getHelpCameraSettingsShown(): boolean {
        return recall(helpCameraSettingsShown) === "1";
    }

    setFullscreen(value: boolean): void {
        remember(fullscreenKey, value.toString());
    }

    getFullscreen(): boolean {
        return recall(fullscreenKey) === "true";
    }

    setBlockAudio(value: boolean): void {
        remember(blockAudio, value.toString());
    }
    getBlockAudio(): boolean {
        return recall(blockAudio) === "true";
    }

    setForceCowebsiteTrigger(value: boolean): void {
        remember(forceCowebsiteTriggerKey, value.toString());
    }

    getForceCowebsiteTrigger(): boolean {
        return recall(forceCowebsiteTriggerKey) === "true";
    }

    setIgnoreFollowRequests(value: boolean): void {
        remember(ignoreFollowRequests, value.toString());
    }

    getIgnoreFollowRequests(): boolean {
        return recall(ignoreFollowRequests) === "true";
    }
    setDecreaseAudioPlayerVolumeWhileTalking(value: boolean): void {
        remember(decreaseAudioPlayerVolumeWhileTalking, value.toString());
    }
    getDecreaseAudioPlayerVolumeWhileTalking(): boolean {
        return recall(decreaseAudioPlayerVolumeWhileTalking) === "true";
    }

    setDisableAnimations(value: boolean): void {
        remember(disableAnimations, value.toString());
    }
    getDisableAnimations(): boolean {
        return recall(disableAnimations) === "true";
    }

    async setLastRoomUrl(roomUrl: string): Promise<void> {
        localStorage.setItem(lastRoomUrl, roomUrl.toString());
        if ("caches" in window) {
            try {
                const cache = await caches.open(cacheAPIIndex);
                const stringResponse = new Response(JSON.stringify({ roomUrl }));
                await cache.put(`/${lastRoomUrl}`, stringResponse);
            } catch (e) {
                console.error("Could not store last room url in Browser cache. Are you using private browser mode?", e);
            }
        }
    }

    // The install reads and writes never throw: a browser that blocks storage must still start the game.
    /** What the install card remembers: when it last showed and how it was closed. A malformed record counts as none. */
    readInstallCard(): InstallCardRecord | undefined {
        try {
            const record = this.parseInstallCard(recall(installCardKey));
            if (record !== undefined) return record;
            // Not read is not absent: what is there is not to be written over
            if (unread.has(installCardKey)) return undefined;
            // The card used to show once, ever (a flag): that last showing counts as now, so it waits the gap.
            if (recall(installCardSeenKey) !== "true") return undefined;
            const migrated: InstallCardRecord = { lastShownAt: Date.now(), closeStreak: 0, lastClosed: false };
            localStorage.setItem(installCardKey, JSON.stringify(migrated));
            localStorage.removeItem(installCardSeenKey);
            return migrated;
        } catch (e) {
            console.warn("Could not read the install state from the browser storage", e);
            return undefined;
        }
    }
    writeInstallCard(record: InstallCardRecord): void {
        if (unread.has(installCardKey)) return;
        try {
            localStorage.setItem(installCardKey, JSON.stringify(record));
        } catch (e) {
            console.warn("Could not save the install state in the browser storage", e);
        }
    }
    clearInstallCard(): void {
        try {
            localStorage.removeItem(installCardKey);
            localStorage.removeItem(installCardSeenKey);
        } catch (e) {
            console.warn("Could not save the install state in the browser storage", e);
        }
    }

    private parseInstallCard(raw: string | null): InstallCardRecord | undefined {
        if (raw === null) return undefined;
        try {
            const parsed = isInstallCardRecord.safeParse(JSON.parse(raw));
            return parsed.success ? parsed.data : undefined;
        } catch {
            return undefined;
        }
    }

    /** The install of the app was already counted on this device. */
    isInstallReported(): boolean {
        return this.readInstallFlag(installReportedKey);
    }
    markInstallReported(): void {
        this.writeInstallFlag(installReportedKey, true);
    }
    /** The browser offers the install again: the app was removed, so a new install counts again. */
    clearInstallReported(): void {
        this.writeInstallFlag(installReportedKey, false);
    }

    private readInstallFlag(key: string): boolean {
        try {
            return recall(key) === "true";
        } catch (e) {
            console.warn("Could not read the install state from the browser storage", e);
            return false;
        }
    }

    private writeInstallFlag(key: string, value: boolean): void {
        try {
            if (value) {
                localStorage.setItem(key, "true");
            } else {
                localStorage.removeItem(key);
            }
        } catch (e) {
            console.warn("Could not save the install state in the browser storage", e);
        }
    }

    /** Whether a last room was ever saved here (otherwise getLastRoomUrl gives the start page). */
    hasLastRoomUrl(): boolean {
        return recall(lastRoomUrl) !== null;
    }

    getLastRoomUrl(): string {
        return recall(lastRoomUrl) ?? window.location.protocol + "//" + window.location.host + "/";
    }

    getLastRoomUrlCacheApi(): Promise<string | undefined> {
        if (!("caches" in window)) {
            return Promise.resolve(undefined);
        }
        return caches.open(cacheAPIIndex).then((cache) => {
            return cache.match(`/${lastRoomUrl}`).then((res) => {
                return res?.json().then((data) => {
                    return data.roomUrl;
                });
            });
        });
    }

    setAuthToken(value: string | null) {
        if (value !== null) {
            localStorage.setItem(authToken, value);
            this.jwt = JwtAuthToken.parse(LocalUserStore.parseJwt(value));
        } else {
            localStorage.removeItem(authToken);
        }
    }

    getAuthToken(): string | null {
        return recall(authToken);
    }

    /**
     * Before signing in, keeps the guest's own token aside (never an account's) so that, once signed in, the game can
     * tell Orbit which guest id this device used and the guest's visits join the account. Gone after one use, after
     * 30 minutes, on logout and when the device gets a new guest.
     */
    keepGuestTokenAside(now = Date.now()): void {
        const token = recall(authToken);
        if (!token || this.storedTokenIsAccounts()) return;
        localStorage.setItem(guestTokenAsideKey, JSON.stringify({ token, at: now }));
    }

    /** The guest token kept aside, without removing it. Null when there is none or it is too old. */
    peekGuestTokenAside(now = Date.now()): string | null {
        const raw = recall(guestTokenAsideKey);
        if (!raw) return null;
        try {
            const kept = z.object({ token: z.string().min(1), at: z.number().finite() }).parse(JSON.parse(raw));
            return now - kept.at <= GUEST_TOKEN_ASIDE_MS ? kept.token : null;
        } catch {
            return null;
        }
    }

    /**
     * A sign-in that has to be tried again (Orbit could not keep the guest's chat yet) keeps the guest token aside for 30 more minutes from now,
     * so it runs out 30 minutes after the last try, not after the first. A token that is already too old, or none, stays as it is.
     * Whether it was too old is judged when the request that came back was sent (`sentAt`): one sent just in time that comes back
     * just late was still valid when it went, and is renewed from now. Only the token that went with the request is renewed
     * (`sentToken`): another tab may have kept a different one aside meanwhile, and that one was never sent, so it is left as it is.
     */
    renewGuestTokenAside(now = Date.now(), sentAt = now, sentToken?: string): void {
        const token = this.peekGuestTokenAside(sentAt);
        if (token === null || (sentToken !== undefined && token !== sentToken)) return;
        localStorage.setItem(guestTokenAsideKey, JSON.stringify({ token, at: now }));
    }

    /** The guest token kept aside, once: asking removes it. */
    takeGuestTokenAside(now = Date.now()): string | null {
        const token = this.peekGuestTokenAside(now);
        this.dropGuestTokenAside();
        return token;
    }

    dropGuestTokenAside(): void {
        localStorage.removeItem(guestTokenAsideKey);
    }

    /** Who a token names: an email or an account id, or a guest's id. Null when it can't be read. */
    identifierOf(token: string): string | null {
        try {
            const identifier = (LocalUserStore.parseJwt(token) as { identifier?: unknown }).identifier;
            return typeof identifier === "string" && identifier ? identifier : null;
        } catch {
            return null;
        }
    }

    /**
     * The id the game gives this device as a guest: the one the bot server and Orbit know them by. Null for an account
     * (whose token names an email or an account) and when there is no token.
     */
    guestId(): string | null {
        const token = recall(authToken);
        if (!token || this.storedTokenIsAccounts()) return null;
        try {
            const identifier = (LocalUserStore.parseJwt(token) as { identifier?: unknown }).identifier;
            return typeof identifier === "string" && identifier ? identifier : null;
        } catch {
            return null;
        }
    }

    /** A guest's chat with the Brick as this device kept it (#1997), text as it was saved; never sent anywhere by itself. */
    getGuestBrickChat(): string | null {
        return recall(guestBrickChatKey);
    }

    /**
     * The same, for the room that writes it: a failed read is thrown, so that it is never taken for "nothing kept" and
     * written over.
     */
    readGuestBrickChat(): string | null {
        // One the storage would not remove is gone all the same
        return unsaved.has(guestBrickChatKey) ? null : localStorage.getItem(guestBrickChatKey);
    }

    setGuestBrickChat(value: string): void {
        try {
            localStorage.setItem(guestBrickChatKey, value);
            unsaved.delete(guestBrickChatKey);
        } catch {
            // No room to keep it: the chat lasts until the page reloads
        }
    }

    /**
     * Which guest's chat Orbit already handed over, and to which account, kept on its own: Orbit hands a chat over once, so this must survive
     * even when there is no room left to save the chat again with the mark.
     */
    getGuestBrickChatTaken(): string | null {
        return recall(guestBrickChatTakenKey);
    }

    setGuestBrickChatTaken(mark: string): void {
        try {
            localStorage.setItem(guestBrickChatTakenKey, mark);
            unsaved.delete(guestBrickChatTakenKey);
        } catch {
            // No room even for this: the mark is kept for this page only, by the caller
        }
    }

    dropGuestBrickChat(): void {
        forget(guestBrickChatKey);
        forget(guestBrickChatTakenKey);
    }

    isLogged(): boolean {
        return this.jwt?.accessToken !== undefined && this.jwt?.accessToken !== null;
    }

    /**
     * Whether the token kept on this device was an account's, not a guest's. The page has not taken a stored token in
     * until the pusher accepts it, so this reads the device.
     */
    storedTokenIsAccounts(): boolean {
        const token = recall(authToken);
        if (!token) return false;
        try {
            const accessToken = JwtAuthToken.parse(LocalUserStore.parseJwt(token)).accessToken;
            return accessToken !== undefined && accessToken !== null;
        } catch {
            return false;
        }
    }

    private static parseJwt(token: string) {
        const base64Url = token.split(".")[1];
        const base64 = base64Url.replace(/-/g, "+").replace(/_/g, "/");
        const jsonPayload = decodeURIComponent(
            window
                .atob(base64)
                .split("")
                .map(function (c) {
                    return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
                })
                .join("")
        );

        return JSON.parse(jsonPayload);
    }

    setNotification(value: boolean): void {
        remember(notification, value.toString());
    }

    getNotification(): boolean {
        return recall(notification) === "true";
    }

    /** This browser's id in Your devices once Orbit saved it (#863), so it is known even while switched off. */
    getPushDeviceId(): string | null {
        try {
            return recall("pushDeviceId");
        } catch (e) {
            console.warn("Could not read the saved device id", e);
            return null;
        }
    }

    setPushDeviceId(id: string | null): void {
        try {
            if (id === null) localStorage.removeItem("pushDeviceId");
            else localStorage.setItem("pushDeviceId", id);
        } catch (e) {
            console.warn("Could not save the device id", e);
        }
    }

    /** Whether notifications were switched on or off here; null when that was never set. */
    getNotificationChoice(): boolean | null {
        const value = recall(notification);
        return value === null ? null : value === "true";
    }

    setAllowPictureInPicture(value: boolean): void {
        remember(allowPictureInPicture, value.toString());
    }

    getAllowPictureInPicture(): boolean {
        return recall(allowPictureInPicture) !== "false";
    }

    setChatSounds(value: boolean): void {
        remember(chatSounds, value.toString());
    }

    getChatSounds(): boolean {
        return recall(chatSounds) !== "false";
    }

    private getFoldersOpened(): Set<string> {
        const foldersStr = recall(foldersOpened);
        if (!foldersStr) {
            return new Set<string>();
        }
        try {
            const parsed = FoldersOpenedSchema.parse(JSON.parse(foldersStr));
            return parsed ?? new Set<string>();
        } catch (e) {
            console.warn("Error parsing folders opened from localStorage:", e);
            forget(foldersOpened);
            return new Set<string>();
        }
    }

    private setFoldersOpened(folders: Set<string>) {
        if (unread.has(foldersOpened)) return;
        remember(foldersOpened, JSON.stringify(Array.from(folders)));
    }

    hasFolderOpened(folderId: string): boolean {
        return this.getFoldersOpened().has(folderId);
    }

    addFolderOpened(folderId: string) {
        const folders = this.getFoldersOpened();
        folders.add(folderId);
        this.setFoldersOpened(folders);
    }

    removeFolderOpened(folderId: string) {
        const folders = this.getFoldersOpened();
        folders.delete(folderId);
        this.setFoldersOpened(folders);
    }

    /**
     * Media devices this browser has already seen, as "kind:label" keys (see NewMediaDevices.ts).
     */
    getKnownMediaDevices(): string[] {
        const stored = recall(knownMediaDevices);
        if (!stored) {
            return [];
        }
        try {
            return KnownMediaDevicesSchema.parse(JSON.parse(stored));
        } catch (e) {
            console.warn("Error parsing known media devices from localStorage:", e);
            forget(knownMediaDevices);
            return [];
        }
    }

    setKnownMediaDevices(keys: string[]) {
        if (unread.has(knownMediaDevices)) return;
        try {
            remember(knownMediaDevices, JSON.stringify(keys));
        } catch (e) {
            // A full or blocked storage must not stop the device list from updating.
            console.warn("Error saving known media devices to localStorage:", e);
        }
    }

    /**
     * Device names the player asked never to be offered again ("Don't ask for this device"), see NewMediaDevices.ts.
     */
    getIgnoredNewMediaDevices(): string[] {
        const stored = recall(ignoredNewMediaDevices);
        if (!stored) {
            return [];
        }
        try {
            return KnownMediaDevicesSchema.parse(JSON.parse(stored));
        } catch (e) {
            console.warn("Error parsing ignored media devices from localStorage:", e);
            forget(ignoredNewMediaDevices);
            return [];
        }
    }

    addIgnoredNewMediaDevices(keys: string[]) {
        // Most recent last, and bounded like the known devices.
        const kept = this.getIgnoredNewMediaDevices().filter((key) => !keys.includes(key));
        if (unread.has(ignoredNewMediaDevices)) return;
        try {
            remember(ignoredNewMediaDevices, JSON.stringify([...kept, ...keys].slice(-100)));
        } catch (e) {
            console.warn("Error saving ignored media devices to localStorage:", e);
        }
    }

    setPreferredVideoInputDevice(deviceId?: string) {
        if (deviceId === undefined) {
            forget(preferredVideoInputDevice);
            return;
        }

        remember(preferredVideoInputDevice, deviceId);
    }

    setPreferredAudioInputDevice(deviceId?: string) {
        if (deviceId === undefined) {
            forget(preferredAudioInputDevice);
            return;
        }

        remember(preferredAudioInputDevice, deviceId);
    }

    getPreferredVideoInputDevice(): string | undefined {
        const deviceId = recall(preferredVideoInputDevice);

        if (deviceId === null) {
            return undefined;
        }

        return deviceId;
    }

    getPreferredAudioInputDevice(): string | undefined {
        const deviceId = recall(preferredAudioInputDevice);

        if (deviceId === null) {
            return undefined;
        }

        return deviceId;
    }

    /** The "Drag to look around" hint has been seen: it goes after the first real drag. */
    setLookAroundHintSeen(value: boolean): void {
        localStorage.setItem(lookAroundHintSeenKey, value.toString());
    }

    getLookAroundHintSeen(): boolean {
        return recall(lookAroundHintSeenKey) === "true";
    }

    /** The "Pick a tool on the right" hint of the room editor has been seen (a tool was picked once). */
    setEditHintSeen(value: boolean): void {
        localStorage.setItem(editHintSeenKey, value.toString());
    }

    getEditHintSeen(): boolean {
        return recall(editHintSeenKey) === "true";
    }

    /** The objects placed most recently in the room editor, newest first, by prefab id. */
    setRecentEditObjects(ids: string[]): void {
        if (unread.has(recentEditObjectsKey)) return;
        localStorage.setItem(recentEditObjectsKey, JSON.stringify(ids));
    }

    getRecentEditObjects(): string[] {
        try {
            const parsed: unknown = JSON.parse(recall(recentEditObjectsKey) ?? "[]");
            return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
        } catch {
            return [];
        }
    }

    setCameraPrivacySettings(option: boolean) {
        remember(cameraPrivacySettings, option.toString());
    }

    // Read while the devices are worked out, so it writes nothing: a default needs no saving
    getCameraPrivacySettings() {
        return recall(cameraPrivacySettings) === "true";
    }

    private isPhone(): boolean {
        return isIOS() || isAndroid();
    }

    setMicrophonePrivacySettings(option: boolean) {
        remember(this.isPhone() ? phoneMicrophonePrivacySettings : microphonePrivacySettings, option.toString());
    }

    getMicrophonePrivacySettings() {
        const key = this.isPhone() ? phoneMicrophonePrivacySettings : microphonePrivacySettings;
        let stored: string | null | undefined = unsaved.get(key);
        try {
            stored ??= localStorage.getItem(key);
        } catch (e) {
            // Unreadable, not absent: the desktop default would keep a hidden tab capturing, so stop it
            console.warn("Could not read a setting", key, e);
            return false;
        }
        return stored === null ? !this.isPhone() : stored === "true";
    }

    getAllUserProperties(context: string): Map<string, PlayerVariable> {
        const now = new Date().getTime();
        const result = new Map<string, PlayerVariable>();
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key) {
                if (key.startsWith(userProperties + "_" + context + "__|__")) {
                    const storedValue = recall(key);
                    if (storedValue) {
                        const userKey = key.substring((userProperties + "_" + context + "__|__").length);

                        const [expireStr, isPublicStr] = storedValue.split(":", 2);
                        const value = storedValue.split(":").slice(2).join(":");
                        if (isPublicStr === undefined || value === undefined) {
                            console.error(
                                'Invalid value stored in Redis. Expecting the value to be in the "ttl:0|1:value" format. Got: ',
                                storedValue
                            );
                            continue;
                        }
                        let isPublic: boolean;
                        if (isPublicStr === "0") {
                            isPublic = false;
                        } else if (isPublicStr === "1") {
                            isPublic = true;
                        } else {
                            console.error('Invalid value stored in Redis for isPublic. Expecting "0" or "1"');
                            continue;
                        }
                        let expire: number | undefined;
                        if (expireStr === "") {
                            expire = undefined;
                        } else {
                            expire = parseInt(expireStr);
                            if (isNaN(expire)) {
                                console.error("Invalid value stored in Redis. The TTL is not a number");
                                continue;
                            }

                            // Let's check the TTL. If it is less than current date, let's remove the key.
                            if (expire < now) {
                                localStorage.removeItem(key);
                                continue;
                            }
                        }

                        let valueReturned;
                        try {
                            valueReturned = JSON.parse(value);
                        } catch (err) {
                            console.info(
                                "getAllUserProperties => value cannot be parsed to JSON, undefined returned.",
                                err
                            );
                            valueReturned = undefined;
                        }
                        result.set(userKey, {
                            isPublic,
                            value: valueReturned,
                        });
                    }
                }
            }
        }
        return result;
    }

    setUserProperty(
        name: string,
        value: unknown,
        context: string,
        isPublic: boolean,
        expire: number | undefined
    ): void {
        const key = userProperties + "_" + context + "__|__" + name;

        if (value === undefined) {
            localStorage.removeItem(key);
            return;
        }

        const storedValue =
            (expire !== undefined ? expire : "") + ":" + (isPublic ? "1" : "0") + ":" + JSON.stringify(value);

        localStorage.setItem(key, storedValue);
    }

    setEmojiFavorite(value: Map<number, Emoji>) {
        const valueToSave: Array<Emoji> = new Array<Emoji>();
        for (const data of value.values()) {
            valueToSave.push(data);
        }
        // Read once as the page loads: after a failed read these are the defaults, which must not replace the person's own
        if (unread.has(emojiFavorite)) return;
        remember(emojiFavorite, JSON.stringify(valueToSave));
    }
    getEmojiFavorite(): Map<number, Emoji> | null {
        const value = recall(emojiFavorite);
        if (value == undefined) return null;
        try {
            const emojis: Emoji[] = JSON.parse(value);
            arrayEmoji.parse(emojis);
            const map = new Map<number, Emoji>();
            emojis.forEach((value, index) => {
                map.set(index + 1, value);
            });
            return map;
        } catch (e) {
            forget(emojiFavorite);
            console.error("The localStorage key 'emojiFavorite' format is incorrect:", e);
            return null;
        }
    }

    setQuickPhrases(value: QuickPhrase[]) {
        if (unread.has(quickPhrases)) return;
        remember(quickPhrases, JSON.stringify(value));
    }
    getQuickPhrases(): QuickPhrase[] | null {
        const value = recall(quickPhrases);
        if (value == undefined) return null;
        try {
            return arrayQuickPhrase.parse(JSON.parse(value));
        } catch (e) {
            forget(quickPhrases);
            console.error("The localStorage key 'quickPhrases' format is incorrect:", e);
            return null;
        }
    }

    setSpeakerDeviceId(value: string) {
        remember(speakerDeviceId, value);
    }

    getSpeakerDeviceId() {
        return recall(speakerDeviceId);
    }

    setVideoBandwidth(value: number | "unlimited") {
        remember("videoBandwidth", value.toString());
    }

    getVideoBandwidth(): number | "unlimited" {
        const value = recall("videoBandwidth");

        if (!value) {
            return PEER_VIDEO_RECOMMENDED_BANDWIDTH;
        }

        if (value === "unlimited") {
            return value;
        }

        return parseInt(value);
    }

    setScreenShareBandwidth(value: number | "unlimited") {
        remember("screenShareBandwidth", value.toString());
    }

    getScreenShareBandwidth(): number | "unlimited" {
        const value = recall("screenShareBandwidth");

        if (!value) {
            return PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH;
        }

        if (value === "unlimited") {
            return value;
        }

        return parseInt(value);
    }

    // Microphone noise filter: "standard" (browser), "strong" (on-device model) or "voiceOnly" (browser voice isolation)
    setNoiseFilter(value: string) {
        remember("noiseFilter", value);
    }

    getNoiseFilter(): string | null {
        return recall("noiseFilter");
    }

    // Background transformation settings
    setBackgroundMode(value: string) {
        remember("backgroundMode", value);
    }

    getBackgroundMode(): string | null {
        return recall("backgroundMode");
    }

    setBackgroundBlurAmount(value: number) {
        remember("backgroundBlurAmount", value.toString());
    }

    getBackgroundBlurAmount(): number | null {
        const value = recall("backgroundBlurAmount");
        return value ? parseInt(value) : null;
    }

    setBackgroundImage(value: string) {
        remember("backgroundImage", value);
    }

    getBackgroundImage(): string | null {
        return recall("backgroundImage");
    }

    getRequestedStatus(): RequestedStatus | null {
        return requestedStatusFactory.createRequestedStatus(recall(requestedStatus));
    }

    setRequestedStatus(newStatus: RequestedStatus | null) {
        remember(requestedStatus, String(newStatus));
    }

    getLastNotificationPermissionRequest(): string | null {
        return recall("lastNotificationPermissionRequest");
    }
    setLastNotificationPermissionRequest() {
        remember("lastNotificationPermissionRequest", new Date().toString());
    }

    setMatrixUserId(value: string | null) {
        if (value !== null) {
            localStorage.setItem(matrixUserId, value);
        } else {
            localStorage.removeItem(matrixUserId);
        }
    }

    getMatrixUserId(): string | null {
        return recall(matrixUserId);
    }

    setMatrixAccessToken(value: string | null) {
        if (value !== null) {
            localStorage.setItem(matrixAccessToken, value);
        } else {
            localStorage.removeItem(matrixAccessToken);
        }
    }

    getMatrixAccessToken(): string | null {
        return recall(matrixAccessToken);
    }

    setMatrixAccessTokenExpireDate(value: Date | null) {
        if (value !== null) {
            localStorage.setItem(matrixAccessTokenExpireDate, value.toString());
        } else {
            localStorage.removeItem(matrixAccessTokenExpireDate);
        }
    }

    getMatrixAccessTokenExpireDate(): Date | null {
        const value = recall(matrixAccessTokenExpireDate);
        if (value === null) {
            return null;
        }
        return new Date(value);
    }

    setMatrixRefreshToken(value: string | null) {
        if (value !== null) {
            localStorage.setItem(matrixRefreshToken, value);
        } else {
            localStorage.removeItem(matrixRefreshToken);
        }
    }

    getMatrixRefreshToken(): string | null {
        return recall(matrixRefreshToken);
    }

    setMatrixDeviceId(value: string | null, userUuid: string) {
        if (value !== null) {
            localStorage.setItem(matrixDeviceId + "_" + userUuid, value);
        } else {
            localStorage.removeItem(matrixDeviceId + "_" + userUuid);
        }
    }

    getMatrixDeviceId(userUuid: string): string | null {
        return recall(matrixDeviceId + "_" + userUuid) ?? "";
    }

    setMatrixLoginToken(value: string | null) {
        if (value !== null) {
            localStorage.setItem(matrixLoginToken, value);
        } else {
            localStorage.removeItem(matrixLoginToken);
        }
    }

    getMatrixLoginToken() {
        return recall(matrixLoginToken);
    }

    //TODO : Remove duplicate code (getMatrixUserId) and change matrix id to chatID in localStorage
    getChatId(): string | null {
        return recall(matrixUserId);
    }

    isGuest(): boolean {
        return recall(matrixGuest) === "true";
    }

    setGuest(isGuest: boolean): void {
        localStorage.setItem(matrixGuest, isGuest.toString());
    }

    getVolumeProximityDiscussion(): number {
        return parseFloat(recall(volumeProximityDiscussion) || "1");
    }

    setVolumeProximityDiscussion(value: number): void {
        remember(volumeProximityDiscussion, `${value}`);
    }

    setCameraContainerHeight(ratio: number): void {
        remember(cameraContainerHeightKey, ratio.toString());
    }

    getCameraContainerHeight(): number {
        const value = recall(cameraContainerHeightKey);
        if (!value) {
            return 0.2; // Default value of 20%
        }
        return parseFloat(value);
    }

    setChatSideBarWidth(width: number): void {
        remember(chatSideBarWidthKey, width.toString());
    }

    getChatSideBarWidth(): number {
        const value = recall(chatSideBarWidthKey);
        if (!value) {
            return INITIAL_SIDEBAR_WIDTH;
        }
        const floatValue = parseFloat(value);
        return isNaN(floatValue) ? INITIAL_SIDEBAR_WIDTH : floatValue;
    }

    setMapEditorSideBarWidth(width: number): void {
        remember(mapEditorSideBarWidthKey, width.toString());
    }

    getMapEditorSideBarWidth(): number {
        const value = recall(mapEditorSideBarWidthKey);
        if (!value) {
            return INITIAL_MAP_EDITOR_SIDEBAR_WIDTH;
        }
        const floatValue = parseFloat(value);
        return isNaN(floatValue) ? INITIAL_MAP_EDITOR_SIDEBAR_WIDTH : floatValue;
    }

    setBubbleSound(value: "ding" | "wobble"): void {
        remember(bubbleSound, value);
    }

    /**
     * How this person talks with voice bots (#1666): one choice for every voice bot. It is the voice worker's mode
     * for "off" and the three others by name; anything else saved is read as the default, talk and listen.
     */
    setVoiceChoice(value: VoiceChoice): void {
        remember(voiceChoiceKey, value);
    }

    getVoiceChoice(): VoiceChoice {
        const value = recall(voiceChoiceKey);
        return VOICE_CHOICES.find((choice) => choice === value) ?? DEFAULT_VOICE_CHOICE;
    }

    getBubbleSound(): "ding" | "wobble" {
        const value = recall(bubbleSound);
        if (value === "wobble") {
            return "wobble";
        }
        return "ding";
    }
}

export const localUserStore = new LocalUserStore();
