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
  /** When the shared room is full, an upload that has been arriving for longer than this gives its room back. */
  slowMs: 30_000,
};

export function uploadMemory() {
  let held = 0;
  const heldBy = new Map<string, number>();
  /** Players' uploads still arriving, oldest first. */
  const arriving = new Set<{ player: string; since: number; bytes: () => number; cut: () => void }>();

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
    const upload = {
      player: player ?? "",
      since: Date.now(),
      bytes: () => own,
      cut: () => {
        const socket = request.socket;
        refuse(503, { message: "busy" });
        release();
        // One step later: Node holds the answer back until then, and closing now would throw it away.
        setImmediate(() => socket.destroy());
      },
    };
    if (player !== undefined) arriving.add(upload);
    const release = () => {
      clearTimeout(idle);
      arriving.delete(upload);
      count(-own);
    };
    /**
     * Takes room back from uploads that have been arriving too long, from whoever holds most first. Nothing is cut
     * unless that frees enough for all of this upload, as it declares itself.
     */
    const makeRoom = () => {
      const toCome = Math.max(0, Math.min(Number(request.headers["content-length"]) || 0, most) - own);
      const over = held + toCome - 2 * most;
      const old = [...arriving]
        .filter((other) => other !== upload && Date.now() - other.since >= uploadTiming.slowMs)
        .sort((a, b) => (heldBy.get(b.player) ?? 0) - (heldBy.get(a.player) ?? 0));
      if (old.reduce((bytes, other) => bytes + other.bytes(), 0) < over) return false;
      const wanted = held - over;
      for (const other of old) {
        if (held <= wanted) break;
        other.cut();
      }
      return true;
    };

    const refuse = (status: number, body: Record<string, unknown>) => {
      clearTimeout(idle);
      arriving.delete(upload);
      refused = true;
      request.unpipe();
      // The connection is not used again (on Node 22 the next request on it could hang). The answer goes now, and the
      // connection is closed once the sender's request is over, so the answer is not lost under bytes still arriving.
      const answer = JSON.stringify(body);
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(answer),
        Connection: "close",
      });
      response.write(answer);
      request.resume();
      // The bytes go when the sender's request is over: cut it if it does not end by itself.
      const socket = request.socket;
      const cut = setTimeout(() => socket.destroy(), uploadTiming.refusalMs);
      const letGo = () => {
        clearTimeout(cut);
        socket.off("close", letGo);
        release();
        response.end();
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
      else if (player !== undefined && ((heldBy.get(player) ?? 0) > most || (held > 2 * most && !makeRoom())))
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
        arriving.delete(upload);
        clearTimeout(idle);
      },
      release,
    };
  };
}
