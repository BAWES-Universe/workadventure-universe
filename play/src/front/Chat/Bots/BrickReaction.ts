/**
 * What a Brick's tile does when a reply ends (Living Bricks). The tile is calm while the Brick works, when something
 * goes wrong and when a card waits for the person's OK, and playful only when the person jokes, teases, says goodbye
 * or celebrates. Everything here comes from signals the game already has: the person's mood on the reply (never how the
 * task went), and the states on the steps line.
 */

/** What the tile plays once for a reply that ended. */
export type BrickCue = "concern" | "upset" | "up" | "hop" | "confetti";

/** The names of the moods (MOOD_NAME in BotMood.ts). */
export type BrickMoodName =
    | "happy"
    | "content"
    | "cheeky"
    | "puzzled"
    | "worried"
    | "unimpressed"
    | "annoyed"
    | "waving";

export interface ReplyFacts {
    mood?: string;
    /** A step failed or is unknown, the steps stopped, or the reply ended in an error. */
    failed: boolean;
    /** A card waits for the person's OK. */
    waiting: boolean;
    /** The reply had at least one step. */
    hadWork: boolean;
    /** The steps are done, there was at least one, and none failed, is unknown or waits. */
    allOk: boolean;
}

const UPSET: readonly string[] = ["puzzled", "worried", "unimpressed", "annoyed"];
const PLAYFUL: readonly string[] = ["happy", "cheeky", "waving"];

/**
 * The cue for a reply that just ended, the first row that fits winning:
 * 1. something went wrong: concern, and nothing playful for this reply, whatever the mood;
 * 2. a card waits for the OK: nothing, the tile holds its waiting look until that changes;
 * 3. the person sounds upset: a small change of the eyes;
 * 4. the person is very happy and every step worked: a hop with confetti, but never on two replies in a row;
 * 5. there were steps otherwise (still running, or unclear which finished): calm;
 * 6. the person jokes, teases, says goodbye or is very happy on a reply with no steps: a hop;
 * 7. anything else: the Brick looks up at the person once.
 */
export function cueForReply(reply: ReplyFacts, previousWasConfetti: boolean): BrickCue | undefined {
    if (reply.failed) return "concern";
    if (reply.waiting) return undefined;
    const mood = reply.mood ?? "";
    if (UPSET.includes(mood)) return "upset";
    if (mood === "happy" && reply.allOk) return previousWasConfetti ? "hop" : "confetti";
    if (reply.hadWork) return "up";
    if (PLAYFUL.includes(mood)) return "hop";
    return "up";
}
