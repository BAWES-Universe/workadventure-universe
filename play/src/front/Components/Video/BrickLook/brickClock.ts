/**
 * One clock for every animated Brick tile (Living Bricks): about 15 frames a second, and it stops by itself when no tile
 * needs a frame, so a settled Brick costs nothing.
 */
const FRAME_MS = 1000 / 15;

type Tick = (now: number) => void;

const subscribers = new Set<Tick>();
let handle: number | undefined;
let last = -Infinity;

function loop(now: number): void {
    handle = undefined;
    if (!subscribers.size) return;
    if (now - last >= FRAME_MS - 2) {
        last = now;
        // A copy: a tick may leave the clock
        for (const tick of [...subscribers]) tick(now);
    }
    if (subscribers.size) handle = requestAnimationFrame(loop);
}

/** Ask for frames until the returned function is called. */
export function subscribeBrickClock(tick: Tick): () => void {
    subscribers.add(tick);
    if (handle === undefined) {
        // A clock that starts again draws its first frame at once
        last = -Infinity;
        handle = requestAnimationFrame(loop);
    }
    return () => {
        subscribers.delete(tick);
        if (!subscribers.size && handle !== undefined) {
            cancelAnimationFrame(handle);
            handle = undefined;
        }
    };
}
