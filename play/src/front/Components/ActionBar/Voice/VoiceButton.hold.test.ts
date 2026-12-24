/**
 * Hold to talk on the Voice button: what is captured while holding goes to the Brick alone, in one private message when the
 * finger lifts, and never to the bubble, a meeting or a broadcast; sliding away sends nothing. The recorder here is the real
 * one over a stand-in microphone, so what happens to the captured stream is what happens in a browser.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable, writable } from "svelte/store";
import { Subject } from "rxjs";

vi.mock("../../../Enum/EnvironmentVariable.ts", () => ({
    PEER_SCREEN_SHARE_RECOMMENDED_BANDWIDTH: 0,
    PEER_VIDEO_RECOMMENDED_BANDWIDTH: 0,
    MAX_USERNAME_LENGTH: 10,
}));
vi.mock("../../../WebRtc/BlackListManager", () => {
    const noEvents = { subscribe: () => ({ unsubscribe: () => undefined }) };
    return { blackListManager: { isBlackListed: () => false, onBlockStream: noEvents, onUnBlockStream: noEvents } };
});
const { microphone, enableMicrophone } = vi.hoisted(() => {
    let on = false;
    const listeners = new Set<(value: boolean) => void>();
    return {
        enableMicrophone: vi.fn(),
        microphone: {
            subscribe(run: (value: boolean) => void) {
                listeners.add(run);
                run(on);
                return () => listeners.delete(run);
            },
            set(value: boolean) {
                on = value;
                listeners.forEach((run) => run(on));
            },
        },
    };
});
vi.mock("../../../Chat/Bots/VoiceCues", () => ({ playVoiceCue: () => undefined }));
vi.mock("../../../WebRtc/AudioContextManager", () => ({
    audioContextManager: { resumeAll: () => Promise.resolve() },
}));
vi.mock("../../../Stores/MediaStore", () => ({
    requestedMicrophoneState: {
        subscribe: (run: (value: boolean) => void) => microphone.subscribe(run),
        enableMicrophone,
    },
}));
vi.mock("../../../../i18n/i18n-svelte", async () => {
    const { default: say } = await import("../../../../i18n/en-US/say");
    const walk = (path: string[]): unknown =>
        new Proxy(() => undefined, {
            get: (_target, key: string) => walk([...path, key]),
            apply: (_target, _this, [args]: [Record<string, unknown> | undefined]) => {
                const text = path.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], {
                    say,
                }) as string;
                return text.replace(/\{(\w+)(?::\w+)?\}/g, (_all, key: string) => String(args?.[key]));
            },
        });
    return { default: readable(walk([])), locale: readable("en-US") };
});

import { AREA_SPACE_PREFIX } from "../../../../../../libs/shared-utils/src/Space/areaSpaceName";
import type { SpaceInterface, SpaceUserExtended } from "../../../Space/SpaceInterface";
import { trackVoiceSpace, voiceChoiceStore } from "../../../Chat/Bots/VoiceBots";
import VoiceButton from "./VoiceButton.svelte";

const user = (spaceUserId: string, extra: object = {}) =>
    ({
        spaceUserId,
        uuid: `uuid-${spaceUserId}`,
        tags: [],
        name: spaceUserId,
        pictureStore: readable("woka.png"),
        ...extra,
    } as unknown as SpaceUserExtended);
const nora = user("b1", { uuid: "bot-1", tags: ["bot", "voice-bot"], name: "Nora" });
const friend = user("friend");

function fakeSpace(name = "bubble-1") {
    const users = writable(new Map<string, SpaceUserExtended>([["me", user("me")]]));
    const statuses = new Subject<unknown>();
    const sends = {
        emitPrivateMessage: vi.fn(),
        emitPublicMessage: vi.fn(),
        startStreaming: vi.fn(),
        stopStreaming: vi.fn(),
    };
    const space = {
        getName: () => name,
        mySpaceUserId: "me",
        destroyed: false,
        usersStore: users,
        observePrivateEvent: () => statuses,
        observePublicEvent: () => new Subject<unknown>(),
        ...sends,
    } as unknown as SpaceInterface;
    return {
        space,
        sends,
        join: () => users.set(new Map([user("me"), nora, friend].map((u) => [u.spaceUserId, u]))),
        say: (state: string) =>
            statuses.next({
                $case: "botVoiceStatus",
                sender: nora,
                botVoiceStatus: { botId: "1", botName: "Nora", state, followUpSeconds: 0 },
            }),
    };
}

describe("hold to talk", () => {
    let component: VoiceButton | undefined;
    let target: HTMLElement;
    let stop: (() => void) | undefined;
    let t: ReturnType<typeof fakeSpace>;
    let trackStop: ReturnType<typeof vi.fn>;
    let getUserMedia: ReturnType<typeof vi.fn>;
    let peerConnections: number;
    const button = () => target.querySelector<HTMLButtonElement>("[data-testid=voice-button]")!;
    const bar = () => target.querySelector("[data-testid=voice-bar]");
    const barWords = () => bar()?.textContent?.replace(/\s+/g, " ").trim();
    const menu = () => button().getAttribute("aria-expanded") === "true";
    const sentHeld = () => t.sends.emitPrivateMessage.mock.calls.filter(([message]) => message.$case === "voiceHeld");

    const settle = async (ms = 0) => {
        await vi.advanceTimersByTimeAsync(ms);
        await tick();
    };

    const pointer = (type: string, x = 0, y = 0) => {
        const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
        Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
        button().dispatchEvent(event);
        return event;
    };
    const click = () => button().dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));

    beforeEach(async () => {
        vi.useFakeTimers();
        localStorage.clear();
        voiceChoiceStore.choose("talk");
        microphone.set(false);
        peerConnections = 0;
        trackStop = vi.fn();
        getUserMedia = vi.fn(() => Promise.resolve({ getTracks: () => [{ stop: trackStop }] }));
        Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
        vi.stubGlobal(
            "RTCPeerConnection",
            class {
                constructor() {
                    peerConnections++;
                }
            }
        );
        vi.stubGlobal(
            "MediaRecorder",
            class {
                static isTypeSupported = () => true;
                state = "inactive";
                ondataavailable: ((event: { data: Blob }) => void) | null = null;
                onstop: (() => void) | null = null;
                start() {
                    this.state = "recording";
                }
                stop() {
                    this.state = "inactive";
                    this.ondataavailable?.({ data: new Blob([new Uint8Array(10)]) });
                    this.onstop?.();
                }
            }
        );
        vi.stubGlobal(
            "AudioContext",
            class {
                state = "running";
                createAnalyser() {
                    return { fftSize: 0, getFloatTimeDomainData: () => undefined };
                }
                createMediaStreamSource() {
                    return { connect: () => undefined };
                }
                close = () => Promise.resolve();
                resume = () => Promise.resolve();
            }
        );
        vi.stubGlobal(
            "OfflineAudioContext",
            class {
                decodeAudioData() {
                    return Promise.resolve({
                        length: 4,
                        numberOfChannels: 1,
                        getChannelData: () => new Float32Array([0, 1, -1, 0]),
                    });
                }
            }
        );
        // jsdom's files can't be read back
        if (!File.prototype.arrayBuffer) File.prototype.arrayBuffer = () => Promise.resolve(new ArrayBuffer(10));
        target = document.createElement("div");
        document.body.appendChild(target);
        t = fakeSpace();
        stop = trackVoiceSpace(t.space);
        component = new VoiceButton({ target });
        t.join();
        t.say("on");
        await settle();
        t.sends.emitPrivateMessage.mockClear();
    });
    afterEach(() => {
        component?.$destroy();
        stop?.();
        document.body.innerHTML = "";
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("is not offered in a meeting room, where the Brick never answers", async () => {
        component?.$destroy();
        stop?.();
        document.body.innerHTML = "";
        t = fakeSpace(`${AREA_SPACE_PREFIX}meeting`);
        target = document.createElement("div");
        document.body.appendChild(target);
        stop = trackVoiceSpace(t.space);
        component = new VoiceButton({ target });
        t.join();
        t.say("on");
        await settle();
        t.sends.emitPrivateMessage.mockClear();

        expect(bar()?.textContent ?? "").not.toContain("Hold to talk");
        pointer("pointerdown");
        await settle(250);
        pointer("pointerup");
        await settle(10);

        expect(getUserMedia).not.toHaveBeenCalled();
        expect(sentHeld()).toEqual([]);
    });

    it("says how, then folds away like the other bars", async () => {
        expect(barWords()).toBe("Hold to talk to Nora Your mic stays off for everyone else");
        await settle(8000);
        expect(bar()).toBeNull();
    });

    it("sends what was held to the Brick alone, once, when the finger lifts, and closes the microphone", async () => {
        pointer("pointerdown");
        await settle(250);
        expect(barWords()).toBe("Listening to you Let go to send");
        expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
        // Nothing leaves the device while the button is held
        await settle(5000);
        expect(t.sends.emitPrivateMessage).not.toHaveBeenCalled();

        pointer("pointerup");
        click();
        await settle(10);

        // First a small message with no audio, so a slow upload cannot make the clip look newer; then the clip
        expect(t.sends.emitPrivateMessage).toHaveBeenCalledTimes(2);
        const [[ahead, aheadTo], [message, to]] = t.sends.emitPrivateMessage.mock.calls;
        expect([aheadTo, to]).toEqual(["b1", "b1"]);
        expect(ahead.$case).toBe("voiceHeld");
        expect(message.$case).toBe("voiceHeld");
        expect([...ahead.voiceHeld.audio]).toEqual([]);
        expect([...message.voiceHeld.audio]).toEqual([0xff, 0x80, 0x00, 0xff]);
        // How long ago the recording began, on this device's own steady clock
        expect(ahead.voiceHeld.clipId).toBeTruthy();
        expect(message.voiceHeld.clipId).toBe(ahead.voiceHeld.clipId);
        expect(ahead.voiceHeld.startAgeMs).toBeGreaterThanOrEqual(5000);
        expect(message.voiceHeld.startAgeMs).toBeGreaterThanOrEqual(ahead.voiceHeld.startAgeMs);
        // Never the bubble, the meeting or a broadcast: no public message, no stream, no connection, the call mic untouched
        expect(t.sends.emitPublicMessage).not.toHaveBeenCalled();
        expect(t.sends.startStreaming).not.toHaveBeenCalled();
        expect(peerConnections).toBe(0);
        expect(enableMicrophone).not.toHaveBeenCalled();
        expect(trackStop).toHaveBeenCalled();
        // The hold was not also a tap
        expect(menu()).toBe(false);
    });

    it("sends nothing when the finger slides away", async () => {
        pointer("pointerdown");
        await settle(250);
        pointer("pointermove", -120, -40);
        await settle();
        expect(barWords()).toBe("Release to cancel");
        pointer("pointerup", -120, -40);
        click();
        await settle(10);
        expect(t.sends.emitPrivateMessage).not.toHaveBeenCalled();
        expect(t.sends.emitPublicMessage).not.toHaveBeenCalled();
        expect(trackStop).toHaveBeenCalled();
        expect(bar()).toBeNull();
        expect(menu()).toBe(false);
    });

    it("sends if the finger slides back before lifting", async () => {
        pointer("pointerdown");
        await settle(250);
        pointer("pointermove", -120, 0);
        pointer("pointermove", -10, 0);
        pointer("pointerup", -10, 0);
        await settle(10);
        expect(sentHeld()).toHaveLength(2);
    });

    it.each([
        ["the browser takes the pointer away", () => pointer("pointercancel")],
        ["the window loses focus", () => window.dispatchEvent(new Event("blur"))],
        ["their mic is turned on meanwhile", () => microphone.set(true)],
        ["the Brick's voice pauses", () => t.say("paused")],
    ])("sends nothing when %s", async (_what, interrupt) => {
        pointer("pointerdown");
        await settle(250);
        interrupt();
        await settle();
        pointer("pointerup");
        await settle(10);
        expect(sentHeld()).toHaveLength(0);
        expect(trackStop).toHaveBeenCalled();
    });

    it("sends nothing when the finger lifts before the microphone has opened", async () => {
        let open: (stream: unknown) => void = () => undefined;
        getUserMedia.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    open = resolve;
                })
        );
        pointer("pointerdown");
        await settle(250);
        pointer("pointerup");
        open({ getTracks: () => [{ stop: trackStop }] });
        await settle(10);
        expect(sentHeld()).toHaveLength(0);
        expect(trackStop).toHaveBeenCalled();
    });

    it("keeps a quick tap for the options, with no recording", async () => {
        pointer("pointerdown");
        await settle(50);
        pointer("pointerup");
        click();
        await settle(500);
        expect(getUserMedia).not.toHaveBeenCalled();
        expect(menu()).toBe(true);
    });

    it("changes nothing while their mic is on", async () => {
        microphone.set(true);
        await settle();
        expect(bar()).toBeNull();
        pointer("pointerdown");
        await settle(1000);
        pointer("pointerup");
        click();
        await settle(10);
        expect(getUserMedia).not.toHaveBeenCalled();
        expect(sentHeld()).toHaveLength(0);
        expect(menu()).toBe(true);
    });

    it("says why when the microphone is blocked, and sends nothing", async () => {
        getUserMedia.mockImplementationOnce(() => Promise.reject(new DOMException("no", "NotAllowedError")));
        pointer("pointerdown");
        await settle(250);
        expect(barWords()).toContain("Your microphone is blocked");
        pointer("pointerup");
        click();
        await settle(10);
        expect(sentHeld()).toHaveLength(0);
        expect(menu()).toBe(false);
    });
});
