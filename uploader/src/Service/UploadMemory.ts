/**
 * Uploaded files are held in memory until they are stored. One player has at most this much on the way, and all
 * players together twice that, so nobody can take the room everyone else needs. Neither follows the owner's files
 * per send.
 */
import type { Request, Response } from "express";

/** What a form adds around its files (names, boundaries). */
const FORM_ROOM = 1024 * 1024;
/** The game sends this many of a message's files at once. */
const AT_ONCE = 3;

export const uploadTiming = {
  /** A sender that goes quiet for this long is cut off (nginx's `client_body_timeout` default). */
  idleMs: 60_000,
  /** How long a refusal has to reach its sender before the connection, and what it holds, is let go. */
  refusalMs: 2_000,
};

export function uploadMemory() {
  let held = 0;
  const heldBy = new Map<string, number>();

  /**
   * Counts a request's bytes as they arrive and refuses it when they are too many. `player` is left out for our own
   * services, which the shared bound never refuses. `deployedMax` is ten files at the deployment's own limit.
   */
  return function hold(
    request: Request,
    response: Response,
    { player, deployedMax, fileMax }: { player: string | undefined; deployedMax: number; fileMax: number }
  ) {
    const most = Math.max(deployedMax, AT_ONCE * fileMax) + FORM_ROOM;
    let own = 0;
    let storing = false;
    let refused = false;

    const count = (bytes: number) => {
      held += bytes;
      own += bytes;
      if (player === undefined) return;
      const total = (heldBy.get(player) ?? 0) + bytes;
      if (total > 0) heldBy.set(player, total);
      else heldBy.delete(player);
    };
    const release = () => {
      clearTimeout(idle);
      count(-own);
    };

    const refuse = (status: number, body: Record<string, unknown>) => {
      clearTimeout(idle);
      refused = true;
      request.unpipe();
      response.status(status).json(body);
      request.resume();
      // The bytes go when the sender's request is over: cut it if it does not end by itself.
      const socket = request.socket;
      const cut = setTimeout(() => socket.destroy(), uploadTiming.refusalMs);
      const letGo = () => {
        clearTimeout(cut);
        socket.off("close", letGo);
        release();
      };
      request.once("end", letGo);
      socket.once("close", letGo);
    };

    const quiet = () => {
      if (!response.headersSent) refuse(408, { message: "upload-stalled" });
    };
    let idle = setTimeout(quiet, uploadTiming.idleMs);

    request.on("data", (chunk: Buffer) => {
      if (response.headersSent) return;
      clearTimeout(idle);
      idle = setTimeout(quiet, uploadTiming.idleMs);
      count(chunk.length);
      if (own > most) refuse(413, { message: "file-too-big", maxFileSize: fileMax });
      else if (player !== undefined && ((heldBy.get(player) ?? 0) > most || held > 2 * most))
        refuse(503, { message: "busy" });
    });
    request.once("end", () => clearTimeout(idle));
    // A refusal lets go by itself, and files being stored are held until that ends, whether or not the sender stays.
    response.once("close", () => {
      if (!storing && !refused) release();
    });

    return {
      /** The whole request is here and about to be stored. */
      storing: () => {
        storing = true;
        clearTimeout(idle);
      },
      release,
    };
  };
}
