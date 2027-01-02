import type { BotAPI } from './BotAPI';
import type { BotManager } from './BotManager';
import { noLongerThan } from './noLongerThan';

/** How long shutdown waits for direct messages being answered. */
const DM_SHUTDOWN_GRACE_MS = 8000;
/** How long a sending of usage reports is given when stopping. */
const REPORTS_SHUTDOWN_MS = 3000;
/** What all the limits of a stop add up to (see BotManager): nothing here waits past it. */
const STOP_MS = 29_000;

/** What takes time to stop. */
export interface ToStop {
    router?: { settle(graceMs: number): Promise<boolean> };
    bridge?: { stop(graceMs: number): Promise<boolean> };
    purges?: { stop(graceMs: number): unknown };
    /** Turns spoken on linked devices. */
    devices?: { shutDown(graceMs: number): Promise<boolean> };
    api?: Pick<BotAPI, 'stop'>;
    bots: Pick<BotManager, 'saveMemoryBeforeStopping' | 'shutdown'>;
    /** Usage reports Orbit has not confirmed. */
    reports?: { sendUnconfirmedUsage(): Promise<unknown> };
}

/** Stops them in order. All of it together stays under the container's stop time (docker-compose.bots.yaml). */
export async function stopInOrder({ router, bridge, purges, devices, api, bots, reports }: ToStop): Promise<void> {
    const began = Date.now();
    // Direct messages already taken in get their answer first; new ones go back to Synapse for the next bot server.
    // Waiting messages a drain took but hasn't started on go back in line (before the shared store closes), and the
    // ones being answered get the same time. Kept under the container's stop grace, so nothing is killed mid-way.
    // The Brick's chats being cleared wait in the same breath, never after it: no new Brick is started, and the one under way is asked for
    // again by the next bot server if it does not finish. All three share the one grace, which stays under the container's stop time.
    const waited = await noLongerThan(DM_SHUTDOWN_GRACE_MS + 1000, 'direct messages', Promise.all([
        router ? router.settle(DM_SHUTDOWN_GRACE_MS) : true,
        bridge ? bridge.stop(DM_SHUTDOWN_GRACE_MS) : true,
        purges?.stop(DM_SHUTDOWN_GRACE_MS),
        // What is waiting now goes in the same time, so only the last lines are left for shutdown() below
        bots.saveMemoryBeforeStopping(),
        // A spoken turn under way shares the same time: its answer reaches the chat, or what it bought is counted
        devices ? devices.shutDown(DM_SHUTDOWN_GRACE_MS) : true,
    ]));
    const [settled, drained, , , spoken] = waited ?? [false, false];
    if (spoken === false) console.warn('[BotServer] A spoken turn was still being worked on at shutdown');
    if (!settled || !drained) {
        console.warn('[BotServer] Some direct messages were still being answered at shutdown');
    }
    await api?.stop();

    // Once the messages, spoken turns and requests are over, so what they reported is among them. It runs beside the Bricks'
    // own stopping, which takes longer, so it adds nothing to the time the whole stop can take
    const sending = reports ? noLongerThan(REPORTS_SHUTDOWN_MS, 'usage reports', reports.sendUnconfirmedUsage()) : undefined;

    // Shutdown bot manager (disconnects all bots)
    await bots.shutdown();
    await sending;

    // A reply that ended while the Bricks were stopping reported after that sending began: what is unconfirmed goes once
    // more, in what is left of the stop's time
    const left = Math.min(REPORTS_SHUTDOWN_MS, STOP_MS - (Date.now() - began));
    if (reports && left > 0) await noLongerThan(left, 'usage reports', reports.sendUnconfirmedUsage());
}
