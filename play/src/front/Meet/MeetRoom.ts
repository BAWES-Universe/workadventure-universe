import type * as Livekit from "livekit-client";
import type { Readable } from "svelte/store";
import { writable } from "svelte/store";
import type { MeetParticipantInfo, MeetPass, MeetReaction } from "@workadventure/shared-utils/src/Meet/meet";
import { isMeetReaction, parseMeetParticipantInfo } from "@workadventure/shared-utils/src/Meet/meet";

export interface MeetTile {
    identity: string;
    isLocal: boolean;
    name: string;
    /** What the server wrote in this person's pass. */
    info: MeetParticipantInfo | undefined;
    micOn: boolean;
    videoTrack: Livekit.LocalTrack | Livekit.RemoteTrack | undefined;
}

export interface MeetShownReaction {
    key: number;
    identity: string;
    emoji: MeetReaction;
}

export const REACTION_SHOWN_MS = 3000;
/** One person's reactions on screen at once: more are dropped, so nobody can bury the call under them. */
const REACTIONS_PER_PERSON = 4;

export interface MeetRoomOptions {
    microphone: boolean;
    camera: boolean;
    /** Called when the media room is gone or refused us: the next state poll brings a new pass. */
    onDisconnected?: () => void;
    loadLivekit?: () => Promise<typeof Livekit>;
}

/**
 * This browser's end of a call joined from a link: the media room the server's pass opens, and nothing else. A new pass
 * with a new epoch (the call moved to a new room after someone was removed) reconnects there with the same microphone
 * and camera choices.
 */
export class MeetRoom {
    private readonly tilesWritable = writable<MeetTile[]>([]);
    private readonly reactionsWritable = writable<MeetShownReaction[]>([]);
    private readonly micWritable = writable(false);
    private readonly cameraWritable = writable(false);
    private readonly blockedWritable = writable<"microphone" | "camera" | undefined>(undefined);
    private readonly audioBlockedWritable = writable(false);
    private readonly elsewhereWritable = writable(false);

    readonly tiles: Readable<MeetTile[]> = this.tilesWritable;
    readonly reactions: Readable<MeetShownReaction[]> = this.reactionsWritable;
    readonly microphone: Readable<boolean> = this.micWritable;
    readonly camera: Readable<boolean> = this.cameraWritable;
    /** The device the browser refused when we last tried to turn it on. */
    readonly blocked: Readable<"microphone" | "camera" | undefined> = this.blockedWritable;
    /** The browser will not play sound until the person taps (iPhones, mostly). */
    readonly audioBlocked: Readable<boolean> = this.audioBlockedWritable;
    /** This same seat was opened in another tab: this one stays out rather than take it back. */
    readonly elsewhere: Readable<boolean> = this.elsewhereWritable;

    private room: Livekit.Room | undefined;
    private epochNow: number | undefined;
    private connecting = false;
    private closed = false;
    private wantMicrophone: boolean;
    private wantCamera: boolean;
    private reactionKey = 0;
    private readonly sounds = new Map<Livekit.RemoteTrack, HTMLMediaElement>();

    constructor(private readonly options: MeetRoomOptions) {
        this.wantMicrophone = options.microphone;
        this.wantCamera = options.camera;
    }

    /** The room we are connected to, or connecting to. The server sends a new pass when its own differs. */
    get epoch(): number | undefined {
        return this.epochNow;
    }

    async use(pass: MeetPass): Promise<void> {
        if (this.closed || this.connecting || pass.epoch === this.epochNow) return;
        this.connecting = true;
        try {
            const livekit = await (this.options.loadLivekit ?? (() => import("livekit-client")))();
            this.leaveRoom();
            if (this.closed) return;
            const room = new livekit.Room({ adaptiveStream: true, dynacast: true });
            this.room = room;
            this.epochNow = pass.epoch;
            const refresh = () => {
                if (room === this.room) this.refresh(room, livekit);
            };
            const E = livekit.RoomEvent;
            for (const event of [
                E.ParticipantConnected,
                E.ParticipantDisconnected,
                E.TrackMuted,
                E.TrackUnmuted,
                E.LocalTrackPublished,
                E.LocalTrackUnpublished,
                E.TrackUnpublished,
                E.Reconnected,
            ]) {
                room.on(event, refresh);
            }
            room.on(E.TrackSubscribed, (track: Livekit.RemoteTrack) => {
                if (track.kind === livekit.Track.Kind.Audio) this.play(track);
                refresh();
            });
            room.on(E.TrackUnsubscribed, (track: Livekit.RemoteTrack) => {
                this.stopPlaying(track);
                refresh();
            });
            room.on(E.AudioPlaybackStatusChanged, () => {
                if (room === this.room) this.audioBlockedWritable.set(!room.canPlaybackAudio);
            });
            room.on(E.DataReceived, (payload: Uint8Array, participant) => {
                if (room === this.room && participant) this.receive(participant.identity, payload);
            });
            room.on(E.Disconnected, (reason) => {
                if (room !== this.room) return;
                this.leaveRoom();
                if (reason === livekit.DisconnectReason.DUPLICATE_IDENTITY) {
                    this.elsewhereWritable.set(true);
                    this.closed = true;
                    return;
                }
                this.options.onDisconnected?.();
            });
            await room.connect(pass.url, pass.token);
            if (room !== this.room) {
                await room.disconnect();
                return;
            }
            refresh();
            this.audioBlockedWritable.set(!room.canPlaybackAudio);
            await this.applyDevices();
        } catch (error) {
            console.warn("Could not connect to the call", error);
            // Asked again, with a fresh pass, at the next state poll
            this.leaveRoom();
        } finally {
            this.connecting = false;
        }
    }

    async setMicrophone(on: boolean): Promise<void> {
        this.wantMicrophone = on;
        await this.applyDevices();
    }

    async setCamera(on: boolean): Promise<void> {
        this.wantCamera = on;
        await this.applyDevices();
    }

    react(emoji: MeetReaction): void {
        const room = this.room;
        if (!room) return;
        room.localParticipant
            .publishData(new TextEncoder().encode(JSON.stringify({ reaction: emoji })), { reliable: true })
            .catch((error) => console.warn("Could not send the reaction", error));
        this.show(room.localParticipant.identity, emoji);
    }

    async startAudio(): Promise<void> {
        await this.room?.startAudio();
        this.audioBlockedWritable.set(this.room ? !this.room.canPlaybackAudio : false);
    }

    close(): void {
        this.closed = true;
        this.leaveRoom();
    }

    private leaveRoom(): void {
        const room = this.room;
        this.room = undefined;
        this.epochNow = undefined;
        for (const track of [...this.sounds.keys()]) this.stopPlaying(track);
        this.tilesWritable.set([]);
        room?.disconnect().catch((error) => console.warn("Could not leave the call", error));
    }

    private async applyDevices(): Promise<void> {
        const room = this.room;
        this.micWritable.set(this.wantMicrophone);
        this.cameraWritable.set(this.wantCamera);
        if (!room) return;
        const local = room.localParticipant;
        try {
            await local.setMicrophoneEnabled(this.wantMicrophone);
        } catch (error) {
            console.warn("Could not use the microphone", error);
            this.wantMicrophone = false;
            this.micWritable.set(false);
            this.blockedWritable.set("microphone");
        }
        try {
            await local.setCameraEnabled(this.wantCamera);
        } catch (error) {
            console.warn("Could not use the camera", error);
            this.wantCamera = false;
            this.cameraWritable.set(false);
            this.blockedWritable.set("camera");
        }
    }

    private refresh(room: Livekit.Room, livekit: typeof Livekit): void {
        const local = room.localParticipant;
        const tiles = [local, ...room.remoteParticipants.values()].map((participant): MeetTile => {
            const camera = participant.getTrackPublication(livekit.Track.Source.Camera);
            const mic = participant.getTrackPublication(livekit.Track.Source.Microphone);
            return {
                identity: participant.identity,
                isLocal: participant === local,
                name: participant.name ?? "",
                info: parseMeetParticipantInfo(participant.metadata),
                micOn: !!mic && !mic.isMuted,
                videoTrack:
                    camera && !camera.isMuted
                        ? (camera.track as Livekit.Track as Livekit.RemoteTrack | undefined)
                        : undefined,
            };
        });
        this.tilesWritable.set(tiles);
    }

    private play(track: Livekit.RemoteTrack): void {
        const element = track.attach();
        element.style.display = "none";
        document.body.appendChild(element);
        this.sounds.set(track, element);
    }

    private stopPlaying(track: Livekit.RemoteTrack): void {
        const element = this.sounds.get(track);
        if (!element) return;
        track.detach(element);
        element.remove();
        this.sounds.delete(track);
    }

    private receive(identity: string, payload: Uint8Array): void {
        if (payload.byteLength > 100) return;
        try {
            const value = JSON.parse(new TextDecoder().decode(payload)) as { reaction?: unknown };
            if (isMeetReaction(value.reaction)) this.show(identity, value.reaction);
        } catch {
            // Not a reaction: nothing else is passed on
        }
    }

    private show(identity: string, emoji: MeetReaction): void {
        const key = ++this.reactionKey;
        let shown = false;
        this.reactionsWritable.update((all) => {
            if (all.filter((reaction) => reaction.identity === identity).length >= REACTIONS_PER_PERSON) return all;
            shown = true;
            return [...all, { key, identity, emoji }];
        });
        if (shown) {
            setTimeout(
                () => this.reactionsWritable.update((all) => all.filter((reaction) => reaction.key !== key)),
                REACTION_SHOWN_MS
            );
        }
    }
}
