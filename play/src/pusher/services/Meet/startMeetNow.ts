import type { Application } from "express";
import { MeetController } from "../../controllers/MeetController";
import {
    LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET,
    LIVEKIT_HOST,
    MAX_USERNAME_LENGTH,
    MEET_HOST_AWAY_MINUTES,
    MEET_LINK_LIFETIME_MINUTES,
    MEET_MAX_DECLINES,
    MEET_MAX_PEOPLE,
    MEET_NOW_AVAILABLE,
} from "../../enums/EnvironmentVariable";
import { socketManager } from "../SocketManager";
import { livekitMeetMedia } from "./LivekitMeetMedia";
import { MeetCalls } from "./MeetCalls";

const SWEEP_EVERY_MS = 3_000;

/** "Meet now": the routes, and the sweep that ends stale links. Off when there is no media server to carry a call. */
export function startMeetNow(app: Application): void {
    let calls: MeetCalls | undefined;
    if (MEET_NOW_AVAILABLE && LIVEKIT_HOST && LIVEKIT_API_KEY && LIVEKIT_API_SECRET) {
        const running = new MeetCalls(livekitMeetMedia(LIVEKIT_HOST, LIVEKIT_API_KEY, LIVEKIT_API_SECRET), {
            lifetimeMs: MEET_LINK_LIFETIME_MINUTES * 60_000,
            maxPeople: MEET_MAX_PEOPLE,
            hostAwayMs: MEET_HOST_AWAY_MINUTES * 60_000,
            maxNameLength: MAX_USERNAME_LENGTH,
            maxDeclines: MEET_MAX_DECLINES,
        });
        calls = running;
        let sweeping = false;
        setInterval(() => {
            if (sweeping) return;
            sweeping = true;
            running
                .sweep()
                .catch((error) => console.error("Meet: sweep failed", error))
                .finally(() => (sweeping = false));
        }, SWEEP_EVERY_MS).unref();
    }
    new MeetController(app, {
        calls,
        playerNameOf: (identifier) => socketManager.playerNameOf(identifier),
    });
}
