import type { PrivateCallAnswer, PrivateCallEvent, PrivateCallHistory } from "@workadventure/messages";
import { derived, get, writable } from "svelte/store";
import type { RoomConnection } from "../../Connection/RoomConnection";
import { localUserStore } from "../../Connection/LocalUserStore";
import { gameSceneStore } from "../../Stores/GameSceneStore";
import { blackListManager } from "../../WebRtc/BlackListManager";
import { friendsStore, FRIENDS_RETRY_DELAYS_MS } from "../Stores/FriendsStore";
import { RING_MS } from "../Stores/RingStore";
import { sendCallHistory } from "./SendCallHistory";

const phases = ["incoming", "ringing", "active", "elsewhere", "missed", "offline", "reconnecting"] as const;
type Phase = (typeof phases)[number];
export interface CallView extends Omit<PrivateCallEvent, "phase"> {
    phase: Phase;
    muted: boolean;
    place: string;
}
export interface CallSettings {
    callFrom: "friends" | "nobody";
    allowed: PrivateCallAnswer["grants"];
}

export const privateCall = writable<CallView | undefined>();
export const callSettings = writable<CallSettings | undefined>();
export const callReady = derived(callSettings, (value) => !!value);
export const callRevision = writable(0);
export const callProblem = writable<"unavailable" | "wait" | "history" | "denied" | undefined>();
let connection: RoomConnection | undefined;
let page = "";
let reconnect: ReturnType<typeof setTimeout> | undefined;
let recovery: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let readNumber = 0;
let pending = false;
const unsent = new Map<string, { owner: string; item: PrivateCallHistory }>();
/** Calls hung up here. The server may not have heard, and would bring them back, microphone and all. */
const hungUp = new Set<string>();

async function request(action: string, targetUuid = "", callId = "", callFrom = "") {
    const current = connection;
    if (!current) return;
    try {
        const reply = await current.queryPrivateCall({ action, targetUuid, callId, callFrom, pageId: page });
        if (current === connection) return reply;
    } catch {
        // A stale answer cannot change a new scene. The settings probe retries on the new connection.
    }
    return undefined;
}

function applySettings(reply?: PrivateCallAnswer) {
    if (reply?.result !== "ok" || (reply.callFrom !== "friends" && reply.callFrom !== "nobody")) return false;
    callSettings.set({ callFrom: reply.callFrom, allowed: reply.grants });
    callRevision.update((revision) => revision + 1);
    if (get(callProblem) === "unavailable") callProblem.set(undefined);
    return true;
}

function refresh(): Promise<void> {
    const read = ++readNumber;
    clearTimeout(recovery);
    return request("settings").then((reply) => {
        if (read !== readNumber || !connection) return;
        if (applySettings(reply)) {
            failures = 0;
            return;
        }
        callSettings.set(undefined);
        if (reply?.result !== "absent") callProblem.set("unavailable");
        const delay = FRIENDS_RETRY_DELAYS_MS[Math.min(failures++, FRIENDS_RETRY_DELAYS_MS.length - 1)];
        recovery = setTimeout(() => void refresh(), delay);
    });
}

export async function checkCall(targetUuid: string) {
    if (!targetUuid || !get(callReady) || blackListManager.isBlackListed(targetUuid)) return;
    const result = await request("check", targetUuid);
    if (result?.result === "ok") return result;
    if (result?.result === "absent") void refresh();
    return undefined;
}

export async function updateCalls(
    action: "set" | "allow" | "stop",
    targetUuid = "",
    callFrom: "friends" | "nobody" | "" = ""
) {
    const read = ++readNumber;
    const reply = await request(action, targetUuid, "", callFrom);
    if (read !== readNumber) return false;
    if (applySettings(reply)) return true;
    void refresh();
    return false;
}

async function act(action: string, callId = "", target = "") {
    const before = connection;
    const result = await request(action, target, callId);
    if (!before || connection !== before || result?.result === "ok") return;
    if (result?.result === "gone") return;
    if (result?.result === "absent") {
        void refresh();
        return;
    }
    callProblem.set(result?.result === "wait" ? "wait" : result?.result === "denied" ? "denied" : "unavailable");
}

export function startCall(targetUuid: string): void {
    const existing = get(privateCall);
    if (pending || !get(callReady) || !targetUuid || blackListManager.isBlackListed(targetUuid)) return;
    if (existing && existing.phase !== "offline" && existing.phase !== "missed") return;
    pending = true;
    privateCall.set(undefined);
    callProblem.set(undefined);
    void act("start", "", targetUuid).finally(() => {
        pending = false;
    });
}

export function respond(action: "answer" | "decline" | "move"): void {
    const call = get(privateCall);
    if (call) void act(action, call.callId);
}

export function leaveCall(): void {
    const call = get(privateCall);
    if (!call) return;
    privateCall.set(undefined);
    if (!["ringing", "active", "reconnecting"].includes(call.phase)) return;
    hungUp.add(call.callId);
    void act("leave", call.callId);
}

export function toggleCallMute(): void {
    privateCall.update((call) => call && { ...call, muted: !call.muted });
}

function receive(event: PrivateCallEvent) {
    const before = get(privateCall);
    if (event.phase === "ended") {
        hungUp.delete(event.callId);
        if (before?.callId === event.callId) privateCall.set(undefined);
        return;
    }
    if (hungUp.has(event.callId)) {
        void act("leave", event.callId);
        return;
    }
    if (!phases.some((phase) => phase === event.phase)) return;
    if (blackListManager.isBlackListed(event.peerUuid)) {
        void act(event.phase === "incoming" ? "decline" : "leave", event.callId);
        return;
    }
    const state = get(friendsStore);
    const friend =
        event.isFriend && state.status === "ready"
            ? state.list.friends.find((item) => item.uuid === event.peerUuid)
            : undefined;
    const place = friend?.presence?.sessions[0]?.roomName ?? "";
    const offline = event.phase === "missed" && friend?.presence?.online === false;
    clearTimeout(reconnect);
    privateCall.set({
        ...event,
        phase: offline ? "offline" : (event.phase as Phase),
        muted: before?.callId === event.callId && before.muted,
        place,
    });
}

async function writeHistory(item: PrivateCallHistory, owner: string) {
    if (!owner || owner !== localUserStore.getLocalUser()?.uuid) return;
    try {
        await sendCallHistory(item);
        unsent.delete(item.callId);
        if (!unsent.size && get(callProblem) === "history") callProblem.set(undefined);
    } catch {
        unsent.set(item.callId, { item, owner });
        callProblem.set("history");
    }
}

export function retryHistory() {
    for (const { item, owner } of unsent.values()) void writeHistory(item, owner);
}

function lost() {
    const call = get(privateCall);
    if (!call || call.phase === "missed" || call.phase === "offline") return;
    if (call.phase !== "active" && call.phase !== "reconnecting") {
        privateCall.set(undefined);
        return;
    }
    privateCall.set({ ...call, phase: "reconnecting", spaceName: "" });
    clearTimeout(reconnect);
    // Matches the Matrix disconnect window used by CallRings.
    // https://github.com/matrix-org/matrix-js-sdk/blob/develop/src/webrtc/call.ts
    reconnect = setTimeout(() => {
        if (get(privateCall)?.phase === "reconnecting") privateCall.set(undefined);
    }, RING_MS);
}

export function mountPrivateCalls() {
    page ||= crypto.randomUUID();
    let detach: (() => void) | undefined;
    const sceneOff = gameSceneStore.subscribe((scene) => {
        const next = scene?.connection;
        if (connection === next) return;
        detach?.();
        detach = undefined;
        if (!next || !localUserStore.isLogged()) return;
        connection = next;
        const owner = localUserStore.getLocalUser()?.uuid ?? "";
        const events = next.friendsUpdateMessageStream.subscribe(({ update }) => {
            if (next !== connection) return;
            if (update?.$case === "privateCallEvent") receive(update.privateCallEvent);
            else if (update?.$case === "privateCallHistory") void writeHistory(update.privateCallHistory, owner);
            else if (update?.$case === "privateCallsChanged") void refresh();
            else if (update?.$case === "listChanged") callRevision.update((n) => n + 1);
        });
        const disconnect = next.serverDisconnected.subscribe(lost);
        void refresh();
        void request("sync").then((reply) => {
            if (next === connection && reply?.result === "gone" && get(privateCall)?.phase === "reconnecting") {
                privateCall.set(undefined);
            }
        });
        detach = () => {
            events.unsubscribe();
            disconnect.unsubscribe();
            readNumber++;
            clearTimeout(recovery);
            connection = undefined;
            callSettings.set(undefined);
            lost();
        };
    });
    const block = blackListManager.onBlockStream.subscribe((uuid) => {
        const call = get(privateCall);
        if (call?.peerUuid !== uuid) return;
        if (call.phase === "incoming") respond("decline");
        leaveCall();
    });
    const pageHide = () => {
        const call = get(privateCall);
        if (call && ["active", "ringing", "reconnecting"].includes(call.phase)) leaveCall();
    };
    window.addEventListener("pagehide", pageHide, true);
    window.addEventListener("online", retryHistory);
    return () => {
        window.removeEventListener("pagehide", pageHide, true);
        window.removeEventListener("online", retryHistory);
        sceneOff();
        block.unsubscribe();
        detach?.();
    };
}
