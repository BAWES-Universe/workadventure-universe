import { get, type Readable } from "svelte/store";
import { isPrivateSpace, privateGate, type PrivateGate } from "./PrivateMediaRoutes";

// Matrix voice calls use ICE_DISCONNECTED_TIMEOUT for a lost peer.
// https://github.com/matrix-org/matrix-js-sdk/blob/develop/src/webrtc/call.ts
export const MEDIA_RECOVERY_MS = 30_000;
// Initial retry interval and exponential backoff, RFC 6298 §§2.1, 5.5.
// https://www.rfc-editor.org/rfc/rfc6298#section-2
const FIRST_RETRY_MS = 1000;

type Device = Readable<boolean> & { set(on: boolean): void };
type View = { phase: string; callId: string; spaceName: string; muted: boolean };
export type Link = "connecting" | "connected" | "reconnecting" | "failed";

interface MediaDependencies<Registry, Space> {
    microphone: Device;
    camera: Device;
    screen: Device;
    endBrick(): void;
    endCall(): void;
    toggleMute(): void;
    join(registry: Registry, name: string, signal: AbortSignal): Promise<Space>;
    leave(registry: Registry, space: Space): Promise<void>;
    watch(space: Space, connected: (ready: boolean) => void, lost: () => void): () => void;
    status(link: Link): void;
}

/** One owner for the lifetime of a call, including room reconnects and device changes. */
export function createPrivateMedia<Registry, Space>(deps: MediaDependencies<Registry, Space>) {
    const parked: PrivateGate = { owner: "private", spaceName: "", muted: true, camera: false, screen: false };
    let owner: { id: string; mic: boolean; camera: boolean } | undefined;
    let attempt: { registry: Registry; name: string; abort: AbortController; cleanup?: () => void } | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY_MS;
    let connectedOnce = false;
    let muted = false;

    const route = (spaceName: string) => {
        if (!owner) return;
        privateGate.set({
            owner: "private",
            spaceName,
            muted: !get(deps.microphone),
            camera: get(deps.camera),
            screen: get(deps.screen),
        });
    };

    function detach() {
        privateGate.set(parked);
        clearTimeout(retry);
        retry = undefined;
        const old = attempt;
        attempt = undefined;
        old?.abort.abort();
        old?.cleanup?.();
    }

    function stop() {
        if (!owner) return;
        const previous = owner;
        owner = undefined;
        detach();
        clearTimeout(timeout);
        timeout = undefined;
        connectedOnce = false;
        delay = FIRST_RETRY_MS;
        deps.screen.set(false);
        deps.camera.set(previous.camera);
        deps.microphone.set(previous.mic);
        // Let device changes settle before reopening nearby routes. A new call wins over a late release.
        void Promise.resolve().then(() => {
            if (!owner && get(privateGate) === parked) privateGate.set(undefined);
        });
    }

    function end() {
        if (!owner) return;
        stop();
        deps.endCall();
    }

    function recovering() {
        deps.status(connectedOnce ? "reconnecting" : "connecting");
        if (timeout !== undefined) return;
        timeout = setTimeout(() => {
            deps.status("failed");
            end();
        }, MEDIA_RECOVERY_MS);
    }

    function connect(registry: Registry, name: string) {
        const current = { registry, name, abort: new AbortController() };
        attempt = current;
        const lost = () => {
            if (attempt !== current) return;
            detach();
            recovering();
            retry = setTimeout(() => {
                retry = undefined;
                if (owner) connect(registry, name);
            }, delay);
            delay *= 2;
        };

        void deps
            .join(registry, name, current.abort.signal)
            .then((space) => {
                const leave = () => {
                    void deps.leave(registry, space).catch(() => console.warn("Private call space already left"));
                };
                if (attempt !== current) {
                    leave();
                    return;
                }
                attempt.cleanup = leave;
                const unwatch = deps.watch(
                    space,
                    (ready) => {
                        if (attempt !== current) return;
                        if (ready) {
                            connectedOnce = true;
                            clearTimeout(timeout);
                            timeout = undefined;
                            delay = FIRST_RETRY_MS;
                            deps.status("connected");
                        } else recovering();
                    },
                    lost
                );
                if (attempt !== current) {
                    unwatch();
                    return;
                }
                attempt.cleanup = () => {
                    unwatch();
                    leave();
                };
                route(name);
            })
            .catch(lost);
    }

    function sync(call: View | undefined, registry: Registry | undefined) {
        if (!call || (call.phase !== "active" && call.phase !== "reconnecting")) {
            stop();
            return;
        }
        if (owner?.id !== call.callId) {
            stop();
            privateGate.set(parked);
            deps.endBrick();
            owner = { id: call.callId, mic: get(deps.microphone), camera: get(deps.camera) };
            muted = call.muted;
            deps.camera.set(false);
            deps.screen.set(false);
            deps.microphone.set(!muted);
            connectedOnce = call.phase === "reconnecting";
        }
        if (muted !== call.muted) {
            muted = call.muted;
            deps.microphone.set(!muted);
        }
        if (!registry || call.phase === "reconnecting" || !isPrivateSpace(call.spaceName)) {
            detach();
            recovering();
            return;
        }
        if (attempt?.registry === registry && attempt.name === call.spaceName) return;
        detach();
        recovering();
        connect(registry, call.spaceName);
    }

    function reroute() {
        const gate = get(privateGate);
        if (owner && gate?.spaceName) route(gate.spaceName);
    }

    // A toolbar or keyboard mute must also update the call bar. Ignore our own cleanup.
    const mic = deps.microphone.subscribe((on) => {
        reroute();
        if (owner && muted === on && get(deps.microphone) === on) deps.toggleMute();
    });
    const unsubscribe = [mic, deps.camera.subscribe(reroute), deps.screen.subscribe(reroute)];
    return {
        sync,
        brickStarted: end,
        destroy() {
            stop();
            unsubscribe.forEach((off) => off());
        },
    };
}
