import { z } from "zod";
import { MapStore } from "@workadventure/store-utils";
import type { Participant, LocalParticipant, LocalTrackPublication } from "livekit-client";
import {
    VideoPresets,
    Room,
    RoomEvent,
    LocalVideoTrack,
    LocalAudioTrack,
    Track,
    ConnectionState,
    DisconnectReason,
} from "livekit-client";
import type { Readable, Unsubscriber } from "svelte/store";
import { derived, get } from "svelte/store";
import * as Sentry from "@sentry/svelte";
import type { LocalStreamStoreValue } from "../Stores/MediaStore";
import { localStreamStore, obtainedMediaConstraintStore, speakerSelectedStore } from "../Stores/MediaStore";
import { screenSharingLocalStreamStore as screenSharingLocalStream } from "../Stores/ScreenSharingStore";
import type { SpaceInterface } from "../Space/SpaceInterface";
import type { StreamableSubjects } from "../Space/SpacePeerManager/SpacePeerManager";
import { SCREEN_SHARE_STARTING_PRIORITY, VIDEO_STARTING_PRIORITY } from "../Stores/StreamableCollectionStore";
import { decrementLivekitRoomCount, incrementLivekitRoomCount } from "../Utils/E2EHooks";
import { triggerReorderStore } from "../Stores/OrderedStreamableCollectionStore";
import { routedScreen } from "../Chat/Calls/PrivateMediaRoutes";
import { streamToSend } from "../Space/StreamToSend";
import { LiveKitParticipant } from "./LivekitParticipant";
import type { LiveKitRoomInterface } from "./LiveKitRoomInterface";

const ParticipantMetadataSchema = z.object({
    userId: z.string(),
});

type ParticipantMetadata = z.infer<typeof ParticipantMetadataSchema>;

type LivekitRoomCounter = {
    increment: () => void;
    decrement: () => void;
};

export class LiveKitRoom implements LiveKitRoomInterface {
    private room: Room | undefined;
    private participants: MapStore<string, LiveKitParticipant> = new MapStore<string, LiveKitParticipant>();
    private localParticipant: LocalParticipant | undefined;
    private localScreenSharingVideoTrack: LocalVideoTrack | undefined;
    private localScreenSharingAudioTrack: LocalAudioTrack | undefined;
    private localCameraTrack: LocalVideoTrack | undefined;
    private localMicrophoneTrack: LocalAudioTrack | undefined;
    /**
     * What the room is handed is always a copy of the device's track, and only one copy is live. Stopping it is immediate
     * and final: a publication or a switch of microphone that livekit-client finishes later attaches a track that sends
     * nothing, so a call starting meanwhile never leaves the microphone on to the people nearby. The device's own track,
     * which the call uses, is never touched.
     */
    private microphoneCopy: { sourceId: string; track: MediaStreamTrack } | undefined;
    /** The last microphone track we published, which livekit-client publishes again itself after a full reconnect. */
    private ownMicrophoneTrack: LocalAudioTrack | undefined;
    /** The microphone publication still on its way: no track can be replaced on it yet. */
    private publishingMicrophone: LocalAudioTrack | undefined;
    private unsubscribers: Unsubscriber[] = [];
    // The camera and microphone stream the media tracks were last made from: published again if the media server
    // only lets us send after the track was first offered (see handleParticipantPermissionsChanged).
    private lastLocalStream: LocalStreamStoreValue | undefined;
    private destroyed = false;
    /**
     * Called when the media server connection is lost for good (livekit-client gave up reconnecting): this room is
     * already torn down, and a new one is needed.
     */
    public onConnectionLost: (() => void) | undefined;

    // Bound once, so that destroy() removes the very listeners that were added
    private readonly boundHandleParticipantConnected = this.handleParticipantConnected.bind(this);
    private readonly boundHandleParticipantDisconnected = this.handleParticipantDisconnected.bind(this);
    private readonly boundHandleActiveSpeakersChanged = this.handleActiveSpeakersChanged.bind(this);

    constructor(
        private serverUrl: string,
        private token: string,
        private space: SpaceInterface,
        private _streamableSubjects: StreamableSubjects,
        private _blockedUsersStore: Readable<Set<string>>,
        private abortSignal: AbortSignal,
        private screenSharingLocalStreamStore: Readable<LocalStreamStoreValue> = routedScreen(
            space.getName(),
            screenSharingLocalStream
        ),
        private speakerDeviceIdStore: Readable<string | undefined> = speakerSelectedStore,
        private _livekitRoomCounter: LivekitRoomCounter = {
            increment: incrementLivekitRoomCount,
            decrement: decrementLivekitRoomCount,
        },
        private _localStreamStore: Readable<LocalStreamStoreValue> = localStreamStore,
        private _obtainedDevicesStore: Readable<{ audio: boolean }> = obtainedMediaConstraintStore
    ) {
        this._livekitRoomCounter.increment();
    }

    public async prepareConnection(): Promise<Room> {
        this.room = new Room({
            adaptiveStream: {
                pauseVideoInBackground: true,
            },
            dynacast: true,
            publishDefaults: {
                videoSimulcastLayers: [VideoPresets.h360, VideoPresets.h90],
                videoCodec: "vp8",
            },
            videoCaptureDefaults: {
                resolution: VideoPresets.h720,
            },
            stopLocalTrackOnUnpublish: false,
        });

        this.localParticipant = this.room.localParticipant;

        await this.room.prepareConnection(this.serverUrl, this.token);

        return this.room;
    }

    private joinRoomCalled = false;

    public async joinRoom() {
        if (this.joinRoomCalled) {
            return;
        }
        if (this.abortSignal.aborted) {
            return;
        }
        this.joinRoomCalled = true;

        const room = this.room ?? (await this.prepareConnection());

        this.handleRoomEvents();
        await room.connect(this.serverUrl, this.token, {
            autoSubscribe: true,
        });
        if (this.abortSignal.aborted) {
            await room.disconnect();
            return;
        }

        this.synchronizeMediaState();

        Array.from(room.remoteParticipants.values()).map((participant) => {
            const id = this.getParticipantId(participant);
            if (!participant.permissions?.canPublish) {
                console.info("participant has no publish permission", id);
                return;
            }

            const spaceUser = this.space.getSpaceUserBySpaceUserId(id);
            if (!spaceUser) {
                console.error("spaceUser not found for participant", id);
                return;
            }

            if (spaceUser.spaceUserId === this.space.mySpaceUserId) {
                return;
            }

            this.participants.set(
                participant.sid,
                new LiveKitParticipant(
                    participant,
                    this.space,
                    spaceUser,
                    this._streamableSubjects,
                    this._blockedUsersStore,
                    this.abortSignal
                )
            );
        });
    }

    private handleCameraTrack(localStream: LocalStreamStoreValue | undefined): void {
        if (localStream === undefined || localStream.type !== "success" || !localStream.stream) {
            this.unpublishCameraTrack().catch((err) => {
                console.error("An error occurred while unpublishing camera track", err);
                Sentry.captureException(err);
            });
            return;
        }

        const videoTrack = localStream.stream.getVideoTracks()[0];

        if (!videoTrack) {
            this.unpublishCameraTrack().catch((err) => {
                console.error("An error occurred while unpublishing camera track", err);
                Sentry.captureException(err);
            });
            return;
        }

        // Are we trying to publish the same track again?
        // Note: in practice, we never reach this point with the same track, because we get a new track
        // each time we stop and restart the camera.
        if (this.localCameraTrack && this.localCameraTrack.mediaStreamTrack.id === videoTrack.id) {
            if (this.localCameraTrack.isUpstreamPaused) {
                this.localCameraTrack.resumeUpstream().catch((err) => {
                    console.error("An error occurred while unmuting camera track", err);
                    Sentry.captureException(err);
                });
            }
            return;
        }

        if (!this.localParticipant) {
            throw new Error("Local participant not found");
        }

        if (!this.localCameraTrack) {
            if (!this.isRoomConnected()) {
                // Skipped on purpose: see isRoomConnected(). handleReconnected() publishes it.
                return;
            }
            const cameraTrack = new LocalVideoTrack(videoTrack);
            this.localCameraTrack = cameraTrack;
            this.localParticipant
                .publishTrack(cameraTrack, {
                    source: Track.Source.Camera,
                    videoCodec: "vp8",
                    simulcast: true,
                    videoSimulcastLayers: [VideoPresets.h1080, VideoPresets.h360, VideoPresets.h90],
                })
                .catch((err) => {
                    // Not published: the next camera update must publish again, not replace a track that was
                    // never published ("unable to replace an unpublished track").
                    if (this.localCameraTrack === cameraTrack) {
                        this.localCameraTrack = undefined;
                    }
                    // Not allowed to send yet: the permission arrives a moment after we start streaming, and
                    // publishing is tried again then. Any other failure is reported.
                    if (this.mayNotPublishYet()) {
                        return;
                    }
                    console.error("An error occurred while publishing camera track", err);
                    Sentry.captureException(err);
                });
        } else {
            this.localCameraTrack
                .replaceTrack(videoTrack, {
                    userProvidedTrack: true,
                })
                .catch((err) => {
                    console.error("An error occurred while replacing camera track", err);
                    Sentry.captureException(err);
                });
        }
    }

    private handleMicrophoneTrack(localStream: LocalStreamStoreValue | undefined): void {
        const track = localStream?.type === "success" ? localStream.stream?.getAudioTracks()[0] : undefined;
        // A muted microphone may still be listed for a while, disabled or closed: the stream that drops it can be late
        const audioTrack = track?.enabled && track.readyState === "live" ? track : undefined;

        if (!audioTrack) {
            // Before anything asynchronous: silent from here on, whatever is still being done
            this.stopMicrophoneCopy();
            this.unpublishMicrophoneTrack().catch((err) => {
                console.error("An error occurred while unpublishing microphone track", err);
                Sentry.captureException(err);
            });
            return;
        }

        // Are we trying to publish the same track again?
        const published = this.localMicrophoneTrack;
        const copy = this.microphoneCopy;
        if (published && copy && copy.sourceId === audioTrack.id && copy.track.readyState === "live") {
            // Not while the copy is still on its way: resuming then would put the track before it back
            if (published.mediaStreamTrack === copy.track && published.isUpstreamPaused) {
                published.resumeUpstream().catch((err) => {
                    console.error("An error occurred while unmuting microphone track", err);
                    Sentry.captureException(err);
                });
            }
            return;
        }

        if (!this.localParticipant) {
            throw new Error("Local participant not found");
        }

        if (!published) {
            if (!this.isRoomConnected()) {
                // Skipped on purpose: see isRoomConnected(). handleReconnected() publishes it.
                return;
            }
            const microphoneTrack = new LocalAudioTrack(this.copyMicrophone(audioTrack));
            this.localMicrophoneTrack = microphoneTrack;
            this.ownMicrophoneTrack = microphoneTrack;
            this.publishingMicrophone = microphoneTrack;

            this.localParticipant
                .publishTrack(microphoneTrack, {
                    source: Track.Source.Microphone,
                })
                .then(() => {
                    if (this.publishingMicrophone !== microphoneTrack) return;
                    this.publishingMicrophone = undefined;
                    // A mute, a call, a hang-up or another microphone while it was on its way
                    if (!this.destroyed) this.handleMicrophoneTrack(this.lastLocalStream);
                })
                .catch((err) => {
                    // Not published: the next update must publish again (see handleCameraTrack)
                    if (this.localMicrophoneTrack === microphoneTrack) {
                        this.localMicrophoneTrack = undefined;
                        this.stopMicrophoneCopy();
                    }
                    if (this.publishingMicrophone === microphoneTrack) {
                        this.publishingMicrophone = undefined;
                    }
                    if (this.mayNotPublishYet()) {
                        return;
                    }
                    console.error("An error occurred while publishing microphone track", err);
                    Sentry.captureException(err);
                });
        } else if (this.publishingMicrophone !== published) {
            const copied = this.copyMicrophone(audioTrack);
            // livekit-client mutes a publication whose device was unplugged, and would send every later track disabled
            if (published.isMuted) {
                published.unmute().catch((err) => {
                    console.error("An error occurred while unmuting microphone track", err);
                    Sentry.captureException(err);
                });
            }
            published
                .replaceTrack(copied, {
                    userProvidedTrack: true,
                })
                .catch((err) => {
                    // Not sent: the next update hands over a new copy
                    if (this.microphoneCopy?.track === copied) {
                        this.stopMicrophoneCopy();
                    }
                    console.error("An error occurred while replacing microphone track", err);
                    Sentry.captureException(err);
                });
        }
    }

    private copyMicrophone(source: MediaStreamTrack): MediaStreamTrack {
        this.stopMicrophoneCopy();
        const track = source.clone();
        this.microphoneCopy = { sourceId: source.id, track };
        return track;
    }

    private stopMicrophoneCopy(): void {
        this.microphoneCopy?.track.stop();
        this.microphoneCopy = undefined;
    }

    private synchronizeMediaState() {
        this.unsubscribers.push(
            // Everything while we stream, our camera alone while we show it to the speakers (#1623)
            streamToSend(this._localStreamStore, this.space).subscribe((localStream) => {
                this.lastLocalStream = localStream;
                this.handleCameraTrack(localStream);
                this.handleMicrophoneTrack(localStream);
            })
        );

        // A mute is said here at once. With a background effect the stream that drops the microphone comes later, and the
        // copy must not go on sending until then.
        let hadMicrophone = false;
        this.unsubscribers.push(
            this._obtainedDevicesStore.subscribe(({ audio }) => {
                if (hadMicrophone && !audio) {
                    this.stopMicrophoneCopy();
                }
                hadMicrophone = audio;
            })
        );

        this.unsubscribers.push(
            this.screenSharingLocalStreamStore.subscribe((stream) => this.handleScreenShareStream(stream))
        );

        this.unsubscribers.push(this.restrictCameraToStreamers());

        this.unsubscribers.push(
            this.speakerDeviceIdStore.subscribe((deviceId) => {
                if (!deviceId) return;

                this.room?.switchActiveDevice("audiooutput", deviceId).catch((err) => {
                    console.error("An error occurred while switching active device", err);
                    Sentry.captureException(err);
                });
            })
        );
    }

    /**
     * An attendee's camera, shown to the speakers of a Stage that sees the audience (#1623), reaches the people
     * streaming only: the media server refuses it to the rest of the audience. While we stream, everybody may receive
     * what we send, as before.
     */
    private restrictCameraToStreamers(): Unsubscriber {
        // Everybody may receive what we send until we restrict it.
        let lastRule = "everybody";
        return derived(
            [this.space.isStreamingStore, this.space.showsCameraToStreamersStore, this.space.usersStore],
            ([$isStreaming, $showsCamera, $users]) =>
                !$isStreaming && $showsCamera
                    ? Array.from($users.keys())
                          .filter((id) => id !== this.space.mySpaceUserId)
                          .sort()
                    : undefined
        ).subscribe((streamers) => {
            const rule = streamers === undefined ? "everybody" : streamers.join(",");
            if (rule === lastRule || !this.localParticipant) {
                return;
            }
            lastRule = rule;
            if (streamers === undefined) {
                this.localParticipant.setTrackSubscriptionPermissions(true);
                return;
            }
            this.localParticipant.setTrackSubscriptionPermissions(
                false,
                streamers.map((participantIdentity) => ({ participantIdentity, allowAll: true }))
            );
        });
    }

    private handleScreenShareStream(stream: LocalStreamStoreValue): void {
        const streamResult = stream.type === "success" ? stream.stream : undefined;

        if (!this.localParticipant) {
            console.error("Local participant not found");
            Sentry.captureException(new Error("Local participant not found"));
            return;
        }
        // The same screen share again (the media server just let us send): it only needs to be sent again, not
        // replaced. Replacing a track by itself does nothing, so pausing it first would leave it paused.
        if (streamResult && this.isScreenShareAlreadyPublished(streamResult)) {
            this.localScreenSharingVideoTrack?.resumeUpstream().catch((err) => {
                console.error("An error occurred while resuming screen share video track", err);
                Sentry.captureException(err);
            });
            this.localScreenSharingAudioTrack?.resumeUpstream().catch((err) => {
                console.error("An error occurred while resuming screen share audio track", err);
                Sentry.captureException(err);
            });
            return;
        }
        if (this.localScreenSharingVideoTrack || this.localScreenSharingAudioTrack) {
            this.unpublishAllScreenShareTrack().catch((err) => {
                console.error("An error occurred while unpublishing all screen share track", err);
                Sentry.captureException(err);
            });
        }

        if (streamResult) {
            // Create a new video track instance
            const screenShareVideoTrack = streamResult.getVideoTracks()[0];
            const screenShareAudioTrack = streamResult.getAudioTracks()[0];

            if (!screenShareVideoTrack) {
                return;
            }

            if (!this.localScreenSharingVideoTrack) {
                if (!this.isRoomConnected()) {
                    // Skipped on purpose: see isRoomConnected(). handleReconnected() publishes it.
                    return;
                }
                const screenShareVideoLocalTrack = new LocalVideoTrack(screenShareVideoTrack);
                this.localScreenSharingVideoTrack = screenShareVideoLocalTrack;

                // Publish video track
                this.localParticipant
                    .publishTrack(screenShareVideoLocalTrack, {
                        source: Track.Source.ScreenShare,
                        videoCodec: "vp8",
                        simulcast: true,
                        videoSimulcastLayers: [VideoPresets.h1080, VideoPresets.h360, VideoPresets.h90],
                    })
                    .catch((err) => {
                        // Not published: the next update must publish again (see handleCameraTrack)
                        if (this.localScreenSharingVideoTrack === screenShareVideoLocalTrack) {
                            this.localScreenSharingVideoTrack = undefined;
                        }
                        if (this.mayNotPublishYet()) {
                            return;
                        }
                        console.error("An error occurred while publishing screen share video track", err);
                        Sentry.captureException(err);
                    });
            } else {
                // Replace existing video track
                this.localScreenSharingVideoTrack
                    .replaceTrack(screenShareVideoTrack, {
                        userProvidedTrack: true,
                    })
                    .catch((err) => {
                        console.error("An error occurred while replacing screen share video track", err);
                        Sentry.captureException(err);
                    });
            }

            // Publish audio track if available
            if (screenShareAudioTrack) {
                if (!this.localScreenSharingAudioTrack) {
                    const screenShareAudioLocalTrack = new LocalAudioTrack(screenShareAudioTrack);
                    this.localScreenSharingAudioTrack = screenShareAudioLocalTrack;

                    this.localParticipant
                        .publishTrack(screenShareAudioLocalTrack, {
                            source: Track.Source.ScreenShareAudio,
                        })
                        .catch((err) => {
                            // Not published: the next update must publish again (see handleCameraTrack)
                            if (this.localScreenSharingAudioTrack === screenShareAudioLocalTrack) {
                                this.localScreenSharingAudioTrack = undefined;
                            }
                            if (this.mayNotPublishYet()) {
                                return;
                            }
                            console.error("An error occurred while publishing screen share audio track", err);
                            Sentry.captureException(err);
                        });
                } else {
                    this.localScreenSharingAudioTrack
                        .replaceTrack(screenShareAudioTrack, {
                            userProvidedTrack: true,
                        })
                        .catch((err) => {
                            console.error("An error occurred while replacing screen share audio track", err);
                            Sentry.captureException(err);
                        });
                }
            } else {
                // If there is no audio track in the new stream, unpublish the existing one
                if (this.localScreenSharingAudioTrack) {
                    this.localScreenSharingAudioTrack.pauseUpstream().catch((err) => {
                        console.error("An error occurred while unpublishing screen share audio track", err);
                        Sentry.captureException(err);
                    });
                }
            }
        }
    }

    /** True when this stream carries the very tracks that are already published as our screen share. */
    private isScreenShareAlreadyPublished(stream: MediaStream): boolean {
        const videoTrack = stream.getVideoTracks()[0];
        const audioTrack = stream.getAudioTracks()[0];
        if (!videoTrack || this.localScreenSharingVideoTrack?.mediaStreamTrack.id !== videoTrack.id) {
            return false;
        }
        return audioTrack?.id === this.localScreenSharingAudioTrack?.mediaStreamTrack.id;
    }

    /**
     * True when the media server has not (yet) let us send. A token made while we only listened carries no permission
     * to send; the server grants it once we start streaming, and publishing is then tried again.
     */
    private mayNotPublishYet(): boolean {
        return this.localParticipant?.permissions?.canPublish !== true;
    }

    /**
     * publishTrack() on a room whose signal connection is down waits 15 seconds for it to come back, then fails,
     * and the camera / microphone stays unpublished. New publications are therefore skipped while the room is not
     * connected, and made by handleReconnected() once it is back.
     */
    private isRoomConnected(): boolean {
        return this.room?.state === ConnectionState.Connected;
    }

    private readonly handleReconnected = (): void => {
        if (this.destroyed) {
            return;
        }
        // Tracks already published are left as they are: only what was skipped meanwhile is published.
        this.takeBackRepublishedMicrophone();
        this.publishLocalTracksAgain();
    };

    /**
     * After a full reconnect livekit-client tells us our tracks are unpublished, then publishes the same ones again.
     * Without taking ours back, a second microphone would be published beside a first one that no longer sends anything.
     */
    private takeBackRepublishedMicrophone(): void {
        const track = this.ownMicrophoneTrack;
        if (this.localMicrophoneTrack || !track) {
            return;
        }
        const publications = Array.from(this.localParticipant?.trackPublications.values() ?? []);
        if (publications.some((publication) => publication.track === track)) {
            this.localMicrophoneTrack = track;
        }
    }

    /**
     * After a network outage, livekit-client tries to resume the connection for about 50 seconds, then emits
     * Disconnected (with no reason) and never reconnects that room. Left alone, the room stays subscribed to the
     * camera / microphone / screen share with a dead engine: nobody hears or sees us again until we leave the space.
     */
    private readonly handleDisconnected = (reason?: DisconnectReason): void => {
        if (
            this.destroyed ||
            this.abortSignal.aborted ||
            reason === DisconnectReason.CLIENT_INITIATED ||
            reason === DisconnectReason.ROOM_CLOSED ||
            reason === DisconnectReason.ROOM_DELETED
        ) {
            // We left, or the back closed the room: the disconnect / switch messages handle the cleanup.
            return;
        }

        const reasonLabel = reason === undefined ? "none" : DisconnectReason[reason] ?? String(reason);
        Sentry.captureMessage(`Livekit room disconnected without a valid reason: ${reasonLabel}`, {
            level: "warning",
            tags: { reason: reasonLabel },
        });

        // Tear it down right away so the media stores stop feeding a dead engine.
        this.destroy();

        if (reason === DisconnectReason.DUPLICATE_IDENTITY || reason === DisconnectReason.PARTICIPANT_REMOVED) {
            // Another connection took our place, or the back removed us on purpose: a new room would fight it.
            return;
        }

        this.onConnectionLost?.();
    };

    private publishLocalTracksAgain(): void {
        this.handleCameraTrack(this.lastLocalStream);
        this.handleMicrophoneTrack(this.lastLocalStream);
        this.handleScreenShareStream(get(this.screenSharingLocalStreamStore));
    }

    /**
     * The media server changes who may send while people are in the room (a listener invited on stage, a speaker
     * moved back to the audience).
     * - Us, now allowed: what we could not send before is sent.
     * - Somebody else, now allowed: they appear like anybody who was allowed when we joined.
     */
    private readonly handleParticipantPermissionsChanged = (
        _previous: Participant["permissions"],
        participant: Participant
    ): void => {
        if (this.abortSignal.aborted || participant.permissions?.canPublish !== true) {
            return;
        }
        if (participant === this.localParticipant) {
            this.publishLocalTracksAgain();
            return;
        }
        if (!this.participants.has(participant.sid)) {
            this.handleParticipantConnected(participant);
        }
    };

    /**
     * The media server took one of our tracks away (it does so when we may no longer send, for instance after being
     * moved back to the audience). Such a track cannot be sent again, so it is forgotten here: when we may send
     * again, the camera, microphone or screen share is published as a new track instead of reusing this one.
     */
    private readonly handleLocalTrackUnpublished = (publication: LocalTrackPublication): void => {
        switch (publication.source) {
            case Track.Source.Camera:
                this.localCameraTrack = undefined;
                break;
            case Track.Source.Microphone:
                this.localMicrophoneTrack = undefined;
                break;
            case Track.Source.ScreenShare:
                this.localScreenSharingVideoTrack = undefined;
                break;
            case Track.Source.ScreenShareAudio:
                this.localScreenSharingAudioTrack = undefined;
                break;
            default:
                break;
        }
    };

    private async unpublishAllScreenShareTrack() {
        if (!this.localParticipant) {
            console.error("Local participant not found");
            Sentry.captureException(new Error("Local participant not found"));
            return;
        }

        // Unpublish both video and audio screen share tracks
        await Promise.all(
            Array.from(this.localParticipant.trackPublications.values())
                .filter(
                    (publication) =>
                        publication.track &&
                        (publication.source === Track.Source.ScreenShare ||
                            publication.source === Track.Source.ScreenShareAudio)
                )
                .map(async (publication) => {
                    const track = publication.track;
                    if (track) {
                        // Note: for some reason, unpublishing / publishing a new track causes memory leaks.
                        // Instead, we just pause the upstream of the track when unpublishing, and "replaceTrack" when publishing a new one.
                        // await this.localParticipant?.unpublishTrack(track, false);
                        await track.pauseUpstream();
                    }
                })
        );

        // Note: we don't clear local track references because of the memory leak issue mentioned above.
        // We need to keep them to be able to replace the tracks when publishing a new screen share.
        //this.localScreenSharingVideoTrack = undefined;
        //this.localScreenSharingAudioTrack = undefined;
    }

    /**
     * Unpublishes the current microphone track
     */
    private async unpublishMicrophoneTrack(): Promise<void> {
        if (!this.localParticipant) {
            return;
        }

        if (this.localMicrophoneTrack) {
            await this.localMicrophoneTrack.pauseUpstream();
            // Note: for some reason, unpublishing / publishing a new track causes memory leaks.
            // Instead, we just pause the upstream of the track when unpublishing, and "replaceTrack" when publishing a new one.
            // await this.localParticipant.unpublishTrack(this.localMicrophoneTrack, false);
            // this.localMicrophoneTrack = undefined;
        }
    }

    /**
     * Unpublishes the current camera track
     */
    private async unpublishCameraTrack(): Promise<void> {
        if (!this.localParticipant) {
            return;
        }

        if (this.localCameraTrack) {
            await this.localCameraTrack.pauseUpstream();
            // Note: for some reason, unpublishing / publishing a new track causes memory leaks.
            // Instead, we just pause the upstream of the track when unpublishing, and "replaceTrack" when publishing a new one.
            // await this.localParticipant?.unpublishTrack(this.localCameraTrack, false);
            // this.localCameraTrack = undefined;
        }
    }

    private handleRoomEvents() {
        if (!this.room) {
            console.error("Room not found");
            Sentry.captureException(new Error("Room not found"));
            return;
        }

        this.room.on(RoomEvent.ParticipantConnected, this.boundHandleParticipantConnected);
        this.room.on(RoomEvent.ParticipantDisconnected, this.boundHandleParticipantDisconnected);
        this.room.on(RoomEvent.ActiveSpeakersChanged, this.boundHandleActiveSpeakersChanged);
        this.room.on(RoomEvent.ParticipantPermissionsChanged, this.handleParticipantPermissionsChanged);
        this.room.on(RoomEvent.LocalTrackUnpublished, this.handleLocalTrackUnpublished);
        this.room.on(RoomEvent.Reconnected, this.handleReconnected);
        this.room.on(RoomEvent.Disconnected, this.handleDisconnected);
    }

    private parseParticipantMetadata(participant: Participant): ParticipantMetadata {
        if (!participant.metadata) {
            throw new Error("Participant metadata is undefined");
        }
        try {
            const rawMetadata = JSON.parse(participant.metadata);
            return ParticipantMetadataSchema.parse(rawMetadata);
        } catch (error) {
            console.error("Failed to parse participant metadata:", error);
            Sentry.captureException(error);
            throw new Error("Invalid participant metadata", { cause: error });
        }
    }

    private getParticipantId(participant: Participant): string {
        const metadata = this.parseParticipantMetadata(participant);
        return metadata.userId;
    }

    public leaveRoom() {
        if (!this.room) {
            console.error("Room not found");
            Sentry.captureException(new Error("Room not found"));
            return;
        }

        this.room.disconnect(false).catch((err) => {
            console.error("An error occurred in leaveRoom", err);
            Sentry.captureException(err);
        });
    }

    public async dispatchStream(mediaStream: MediaStream): Promise<void> {
        if (!this.localParticipant) {
            console.error("Local participant not found");
            Sentry.captureException(new Error("Local participant not found"));
            return;
        }

        const audioTrack = mediaStream.getAudioTracks()[0];
        if (!audioTrack) {
            console.error("No audio track found in the media stream");
            Sentry.captureException(new Error("No audio track found in the media stream"));
            return;
        }

        await this.localParticipant.publishTrack(audioTrack, {
            source: Track.Source.Microphone,
        });
    }

    private handleParticipantConnected(participant: Participant) {
        if (this.abortSignal.aborted) {
            return;
        }
        const id = this.getParticipantId(participant);

        const spaceUser = this.space.getSpaceUserBySpaceUserId(id);

        if (!spaceUser) {
            console.info("spaceUser not found for participant", id);
            return;
        }

        if (spaceUser.spaceUserId === this.space.mySpaceUserId) {
            return;
        }
        this.participants.set(
            participant.sid,
            new LiveKitParticipant(
                participant,
                this.space,
                spaceUser,
                this._streamableSubjects,
                this._blockedUsersStore,
                this.abortSignal
            )
        );
    }

    private handleParticipantDisconnected(participant: Participant) {
        const localParticipant = this.participants.get(participant.sid);

        if (localParticipant) {
            localParticipant.destroy();
        } else {
            console.warn("localParticipant not found for participant");
        }

        this.participants.delete(participant.sid);
    }

    /**
     * A set of previous participant SIDs who were speaking
     */
    private previousSpeakers: Set<string> = new Set();

    private handleActiveSpeakersChanged(speakers: Participant[]) {
        let priority = 0;
        const speakersSet = new Set(speakers.map((s) => s.sid));

        //TODO: review implementation - iterating over all participants each time
        this.participants.forEach((participant) => {
            if (speakersSet.has(participant.participant.sid)) {
                participant.setActiveSpeaker(true);
            } else {
                participant.setActiveSpeaker(false);

                if (this.previousSpeakers.has(participant.participant.sid)) {
                    // If the participant was previously speaking but is not speaking anymore, we set it as recently spoken
                    const previousSpeakerVideoBox = this.space.allVideoStreamStore.get(
                        participant.participant.identity
                    );
                    if (previousSpeakerVideoBox) {
                        previousSpeakerVideoBox.lastSpeakTimestamp = Date.now();
                    }
                }
            }
        });

        // Let's reset the priority of the participant
        for (const videoStream of this.space.allVideoStreamStore.values()) {
            // A live broadcast keeps its place at the front of the strip, speaking or not.
            if (videoStream.isMegaphoneSpace) {
                continue;
            }
            const lastSpeakTimestamp = videoStream.lastSpeakTimestamp;
            let bonusPriority = 0;
            if (lastSpeakTimestamp) {
                // If a participant has spoken but is not speaking anymore, we give a bonus priority based on the time since the last speak.
                const lastTimeSinceLastSpeak = Date.now() - lastSpeakTimestamp;
                // The bonus priority is calculated based on the time since the last speak and cannot be greater than 100.
                bonusPriority = 100 * Math.exp(-lastTimeSinceLastSpeak / 100000);
            }
            videoStream.priority = VIDEO_STARTING_PRIORITY + 9999 - bonusPriority;
        }

        for (const speaker of speakers) {
            // The current user is always displayed first, so we skip it
            if (this.space.mySpaceUserId === speaker.identity) {
                continue;
            }
            const extendedVideoStream = this.space.getVideoPeerVideoBox(speaker.identity);

            // If this is a video and not a screen share, we add 2000 to the priority
            if (!extendedVideoStream) {
                continue;
            }

            if (get(extendedVideoStream.streamable)?.displayMode === "cover") {
                extendedVideoStream.priority = priority + VIDEO_STARTING_PRIORITY;
            } else {
                extendedVideoStream.priority = priority + SCREEN_SHARE_STARTING_PRIORITY;
            }
            priority++;
        }

        // Let's trigger an update on the space's videoStreamStore to reorder the view
        // To do so, we just take the first element of the map and put it back in the store at the same key.
        if (get(triggerReorderStore) === 0) {
            triggerReorderStore.set(1);
        } else {
            triggerReorderStore.set(0);
        }

        this.previousSpeakers = speakersSet;
    }

    public destroy() {
        if (this.destroyed) {
            // Called both from handleDisconnected() and from LivekitConnection
            return;
        }
        this.destroyed = true;
        try {
            this.unsubscribers.forEach((unsubscriber) => unsubscriber());
            // Leaving the room keeps the tracks running (see leaveRoom): the copy is ours to stop
            this.stopMicrophoneCopy();
            this.participants.forEach((participant) => participant.destroy());
            this.room?.off(RoomEvent.ParticipantConnected, this.boundHandleParticipantConnected);
            this.room?.off(RoomEvent.ParticipantDisconnected, this.boundHandleParticipantDisconnected);
            this.room?.off(RoomEvent.ActiveSpeakersChanged, this.boundHandleActiveSpeakersChanged);
            this.room?.off(RoomEvent.ParticipantPermissionsChanged, this.handleParticipantPermissionsChanged);
            this.room?.off(RoomEvent.LocalTrackUnpublished, this.handleLocalTrackUnpublished);
            this.room?.off(RoomEvent.Reconnected, this.handleReconnected);
            this.room?.off(RoomEvent.Disconnected, this.handleDisconnected);

            this.leaveRoom();
        } finally {
            this._livekitRoomCounter.decrement();
        }
    }
}
