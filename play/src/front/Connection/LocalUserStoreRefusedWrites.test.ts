import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as LocalUserStoreModule from "./LocalUserStore";

// A fresh store for each test: what the page keeps for itself must not carry over
let localUserStore: typeof LocalUserStoreModule.localUserStore;

vi.hoisted(() => {
    // The game reads its settings from window.env when it is loaded.
    (window as unknown as { env: Record<string, unknown> }).env = {
        PUSHER_URL: "http://pusher.example.com",
        PUBLIC_MAP_STORAGE_URL: "http://map-storage.example.com",
        MAX_USERNAME_LENGTH: 25,
    };
});

beforeEach(async () => {
    vi.resetModules();
    ({ localUserStore } = await import("./LocalUserStore"));
}, 60_000);

const changes: [string, () => void][] = [
    ["the camera on or off", () => localUserStore.setRequestedCameraState(false)],
    ["the microphone on or off", () => localUserStore.setRequestedMicrophoneState(false)],
    ["the camera picked", () => localUserStore.setPreferredVideoInputDevice("")],
    ["the microphone picked", () => localUserStore.setPreferredAudioInputDevice("")],
    ["the speaker picked", () => localUserStore.setSpeakerDeviceId("speaker")],
    ["the devices seen", () => localUserStore.setKnownMediaDevices([])],
    ["camera privacy", () => localUserStore.setCameraPrivacySettings(true)],
    ["microphone privacy", () => localUserStore.setMicrophonePrivacySettings(true)],
    ["video quality", () => localUserStore.setVideoBandwidth("unlimited")],
    ["screen share quality", () => localUserStore.setScreenShareBandwidth("unlimited")],
    ["the noise filter", () => localUserStore.setNoiseFilter("on")],
    ["the background", () => localUserStore.setBackgroundMode("none")],
    ["the blur", () => localUserStore.setBackgroundBlurAmount(1)],
    ["the favourite emojis", () => localUserStore.setEmojiFavorite(new Map())],
    ["the quick phrases", () => localUserStore.setQuickPhrases([])],
    ["the chat width", () => localUserStore.setChatSideBarWidth(300)],
    ["the map editor width", () => localUserStore.setMapEditorSideBarWidth(300)],
];

describe("a browser storage that refuses to be written", () => {
    let write: { mock: { calls: unknown[] } };
    beforeEach(() => {
        localStorage.clear();
        write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("gives the privacy defaults without writing them", () => {
        expect(localUserStore.getCameraPrivacySettings()).toBe(false);
        // Not a phone here: the microphone stays on away from the window
        expect(localUserStore.getMicrophonePrivacySettings()).toBe(true);
        expect(write).not.toHaveBeenCalled();
    });

    it.each(changes)("does not break off changing %s", (_what, change) => {
        expect(change).not.toThrow();
    });

    it("keeps a choice it could not save for as long as the page is open", () => {
        localUserStore.setNotification(true);
        expect(localUserStore.getNotification()).toBe(true);
        expect(localUserStore.getNotificationChoice()).toBe(true);
        localUserStore.setRequestedMicrophoneState(false);
        expect(localUserStore.getRequestedMicrophoneState()).toBe(false);
        localUserStore.setMicrophonePrivacySettings(false);
        expect(localUserStore.getMicrophonePrivacySettings()).toBe(false);
        localUserStore.setPreferredAudioInputDevice("headset");
        expect(localUserStore.getPreferredAudioInputDevice()).toBe("headset");
        localUserStore.setPreferredAudioInputDevice(undefined);
        expect(localUserStore.getPreferredAudioInputDevice()).toBeFalsy();
    });

    it("goes back to what is saved once the storage takes it again", () => {
        localUserStore.setNotification(true);
        vi.restoreAllMocks();
        localUserStore.setNotification(false);
        expect(localStorage.getItem("notificationPermission")).toBe("false");
        expect(localUserStore.getNotification()).toBe(false);
    });
});

describe("a browser storage that refuses to remove", () => {
    beforeEach(() => {
        localStorage.clear();
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const denyRemoving = () =>
        vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
            throw new DOMException("The operation is insecure.", "SecurityError");
        });

    it.each([
        {
            what: "the camera picked",
            pick: (id?: string) => localUserStore.setPreferredVideoInputDevice(id),
            picked: () => localUserStore.getPreferredVideoInputDevice(),
        },
        {
            what: "the microphone picked",
            pick: (id?: string) => localUserStore.setPreferredAudioInputDevice(id),
            picked: () => localUserStore.getPreferredAudioInputDevice(),
        },
    ])("keeps $what cleared for the page, until another is picked", ({ pick, picked }) => {
        pick("old");
        denyRemoving();
        pick(undefined);
        expect(picked()).toBeUndefined();
        pick("new");
        expect(picked()).toBe("new");
        vi.restoreAllMocks();
        expect(picked()).toBe("new");
    });

    it("keeps a guest's chat dropped for the page, until another is kept", () => {
        localUserStore.setGuestBrickChat("old");
        denyRemoving();
        localUserStore.dropGuestBrickChat();
        expect(localUserStore.getGuestBrickChat()).toBeNull();
        expect(localUserStore.readGuestBrickChat()).toBeNull();
        localUserStore.setGuestBrickChat("new");
        expect(localUserStore.getGuestBrickChat()).toBe("new");
        expect(localUserStore.readGuestBrickChat()).toBe("new");
    });
});

const reads: [string, () => unknown, unknown][] = [
    ["the camera on or off", () => localUserStore.getRequestedCameraState(), false],
    ["the microphone on or off", () => localUserStore.getRequestedMicrophoneState(), false],
    ["the camera picked", () => localUserStore.getPreferredVideoInputDevice(), undefined],
    ["the microphone picked", () => localUserStore.getPreferredAudioInputDevice(), undefined],
    ["the speaker picked", () => localUserStore.getSpeakerDeviceId(), null],
    ["the devices seen", () => localUserStore.getKnownMediaDevices(), []],
    ["the devices not to offer", () => localUserStore.getIgnoredNewMediaDevices(), []],
    ["camera privacy", () => localUserStore.getCameraPrivacySettings(), false],
    ["microphone privacy", () => localUserStore.getMicrophonePrivacySettings(), false],
    ["the noise filter", () => localUserStore.getNoiseFilter(), null],
    ["the background", () => localUserStore.getBackgroundMode(), null],
    ["the volume nearby", () => localUserStore.getVolumeProximityDiscussion(), 1],
    ["who the guest is", () => localUserStore.guestId(), null],
    ["the guest's chat", () => localUserStore.getGuestBrickChat(), null],
    // Read inside stores on every player or stream change, so they must not throw either
    ["who is here", () => localUserStore.getLocalUser(), null],
    ["the chat id", () => localUserStore.getChatId(), null],
    ["the name", () => localUserStore.getName(), null],
];

describe("a browser storage that cannot be read", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
            throw new DOMException("The operation is insecure.", "SecurityError");
        });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    // Devices and privacy read as off: nothing comes on, and a hidden tab stops capturing
    it.each(reads)("reads %s without throwing, and devices and privacy as off", (_what, read, value) => {
        expect(read()).toEqual(value);
    });
});

describe("a saved list that could not be read just now", () => {
    beforeEach(() => {
        localStorage.clear();
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const denyOneRead = () =>
        vi.spyOn(Storage.prototype, "getItem").mockImplementationOnce(() => {
            throw new DOMException("The operation is insecure.", "SecurityError");
        });

    it("tells the guest's room that the chat could not be read, not that there is none", () => {
        denyOneRead();
        expect(() => localUserStore.readGuestBrickChat()).toThrow();
    });

    it.each([
        {
            list: "the favourite emojis",
            key: "emojiFavorite",
            read: () => localUserStore.getEmojiFavorite(),
            save: () => localUserStore.setEmojiFavorite(new Map()),
        },
        {
            list: "the quick phrases",
            key: "quickPhrases",
            read: () => localUserStore.getQuickPhrases(),
            save: () => localUserStore.setQuickPhrases([]),
        },
        {
            list: "the objects placed lately",
            key: "recentEditObjects",
            read: () => localUserStore.getRecentEditObjects(),
            save: () => localUserStore.setRecentEditObjects(["c"]),
        },
    ])("does not save over $list", ({ key, read, save }) => {
        localStorage.setItem(key, "the person's own");
        denyOneRead();
        read();
        save();
        expect(localStorage.getItem(key)).toBe("the person's own");
    });

    it("does not bring back the guest's woka over one it could not read", () => {
        localStorage.setItem("guestCharacterTextures", JSON.stringify(["guest"]));
        localStorage.setItem("characterTextures", JSON.stringify(["own"]));
        denyOneRead();
        expect(localUserStore.restoreGuestCharacterTextures()).toBe(false);
        expect(localStorage.getItem("characterTextures")).toBe(JSON.stringify(["own"]));
    });

    it("does not write the install record anew over one it could not read", () => {
        localStorage.setItem("installCard", "the record");
        localStorage.setItem("installCardSeen", "true");
        denyOneRead();
        expect(localUserStore.readInstallCard()).toBeUndefined();
        localUserStore.writeInstallCard({ lastShownAt: 1, closeStreak: 0, lastClosed: false });
        expect(localStorage.getItem("installCard")).toBe("the record");
    });

    it("does not use a name when it cannot tell whose it is, and leaves it saved", () => {
        localStorage.setItem("playerName", "test");
        localStorage.setItem("playerNameIsAccounts", "one-account");
        denyOneRead();
        expect(localUserStore.dropOtherAccountsName("another-account")).toBe(true);
        expect(localUserStore.getName()).toBeNull();
        expect(localStorage.getItem("playerName")).toBe("test");
        expect(localUserStore.dropOtherAccountsName("one-account")).toBe(false);
        expect(localUserStore.getName()).toBe("test");
    });

    it("keeps the folders left open", () => {
        localUserStore.addFolderOpened("one");
        denyOneRead();
        localUserStore.addFolderOpened("two");
        expect(localUserStore.hasFolderOpened("one")).toBe(true);
    });

    it.each([
        {
            list: "the devices seen",
            add: (key: string) => localUserStore.setKnownMediaDevices([...localUserStore.getKnownMediaDevices(), key]),
            read: () => localUserStore.getKnownMediaDevices(),
        },
        {
            list: "the devices not to offer",
            add: (key: string) => localUserStore.addIgnoredNewMediaDevices([key]),
            read: () => localUserStore.getIgnoredNewMediaDevices(),
        },
    ])("keeps $list", ({ add, read }) => {
        add("one");
        denyOneRead();
        add("two");
        expect(read()).toContain("one");
        add("three");
        expect(read()).toEqual(["one", "three"]);
    });
});
