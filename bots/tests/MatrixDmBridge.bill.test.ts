/**
 * The bill line (item 6): said once by the owner's own Brick in their direct chat, before the answer. Never with anyone else in the
 * chat, never a price the server did not send, and nothing about it ever holds the answer back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MatrixDmBridge } from "../matrix/MatrixDmBridge";
import type { MatrixEvent } from "../matrix/MatrixAppServiceRouter";
import { BILL_KEY, billContent, parseBillToSay } from "../matrix/BillLine";

const config = {
  homeserverUrl: "http://hs",
  domain: "matrix.test",
  asToken: "as-secret",
  hsToken: "hs-secret",
};
const BOT = "0b7c1d2e-1111-4222-8333-944455556666";
const BOT_USER = `@bot_${BOT}:matrix.test`;
const ALICE = "@alice:matrix.test";
const BOB = "@bob:matrix.test";
const ROOM = "!dm:matrix.test";

// Loosely typed so tests can reach the vi.fn helpers on each method.
function makeClient(): any {
  return {
    ensureRegistered: vi.fn(async () => undefined),
    setDisplayName: vi.fn(async () => undefined),
    getDisplayName: vi.fn(async (): Promise<string | null> => "Guide"),
    joinRoom: vi.fn(async () => undefined),
    leaveRoom: vi.fn(async () => undefined),
    sendText: vi.fn(async () => "$evt"),
    sendMessage: vi.fn(async () => "$evt"),
    sendEvent: vi.fn(async () => "$pictures"),
    setTyping: vi.fn(async () => undefined),
    getJoinedMembers: vi.fn(async () => [ALICE, BOT_USER]),
    getRecentMessages: vi.fn(async (): Promise<MatrixEvent[]> => []),
    getMessagesPage: vi.fn(
      async (): Promise<{ events: MatrixEvent[]; end?: string }> => ({
        events: [],
        end: undefined,
      })
    ),
    redactEvent: vi.fn(async () => undefined),
    forgetRoom: vi.fn(async () => undefined),
    uploadMedia: vi.fn(async () => "mxc://matrix.test/abc"),
    downloadMedia: vi.fn(async () => ({
      data: Buffer.from("hi"),
      contentType: "text/plain",
    })),
  };
}

function makeDeps(): any {
  const rooms = new Map<string, string>();
  return {
    getBotConfig: vi.fn(
      async () =>
        ({
          botId: BOT,
          name: "Guide",
          enabled: true,
          aiProviderRef: "p",
        } as never)
    ),
    checkAccess: vi.fn(async () => ({
      allowed: true,
      reason: null,
      user: { uuid: "uuid-alice", name: "Alice", isGuest: false },
    })),
    reply: vi.fn(
      async (): Promise<any> => ({ text: "Hello Alice!", media: [] })
    ),
    restingLine: vi.fn(
      async () => "The ship is in the harbour, come back later!"
    ),
    rooms: {
      rememberDmRoom: vi.fn(
        async (r: string, b: string) => void rooms.set(r, b)
      ),
      getDmRoomBot: vi.fn(async (r: string) => rooms.get(r) ?? null),
      forgetDmRoom: vi.fn(async (r: string) => void rooms.delete(r)),
      // The owed-forget record the purge writes before it leaves a room (R29): an in-memory copy of the shared store's
      ...(() => {
        const owed = new Set<string>();
        return {
          rememberPendingForget: vi.fn(
            async (u: string, r: string) => void owed.add(`${u}|${r}`)
          ),
          pendingForgetsOf: vi.fn(async (u: string) =>
            [...owed]
              .filter((k) => k.startsWith(`${u}|`))
              .map((k) => k.slice(u.length + 1))
          ),
          allPendingForgets: vi.fn(async () =>
            [...owed].map((k) => ({
              matrixUserId: k.slice(0, k.indexOf("|")),
              roomId: k.slice(k.indexOf("|") + 1),
            }))
          ),
          clearPendingForget: vi.fn(
            async (u: string, r: string) => void owed.delete(`${u}|${r}`)
          ),
        };
      })(),
    },
  };
}

const invite = (
  overrides: Partial<MatrixEvent> = {},
  content: Record<string, unknown> = { membership: "invite", is_direct: true }
): MatrixEvent => ({
  type: "m.room.member",
  room_id: ROOM,
  sender: ALICE,
  event_id: "$i",
  state_key: BOT_USER,
  content,
  ...overrides,
});
const message = (body: string, sender = ALICE): MatrixEvent => ({
  type: "m.room.message",
  room_id: ROOM,
  sender,
  event_id: `$m${Math.random()}`,
  content: { msgtype: "m.text", body },
});

const bill = {
  billKey: "extra:1",
  until: "2026-12-31T20:59:59.000Z",
  price: "$20",
  priceCents: 2000,
};

describe("a bill said in chat", () => {
  let client: any;
  let deps: any;
  let bridge: MatrixDmBridge;
  const bills = () =>
    client.sendMessage.mock.calls
      .map((call: any[]) => call[2])
      .filter((content: any) => content?.[BILL_KEY]);
  const ask = async () => {
    await bridge.onEvent(invite());
    await bridge.onEvent(message("Can you plan my week?"));
  };

  beforeEach(() => {
    client = makeClient();
    deps = makeDeps();
    deps.takeBill = vi.fn(async () => bill);
    deps.billSaid = vi.fn(async () => undefined);
    bridge = new MatrixDmBridge(config, client as never, deps);
  });

  it("says the price the server sent, then answers, and tells the server it was said", async () => {
    await ask();
    expect(bills()).toEqual([
      {
        msgtype: "m.text",
        body: "You have extra usage until 31 December. It's billed: $20.",
        [BILL_KEY]: { until: bill.until, price: "$20" },
      },
    ]);
    expect(deps.takeBill).toHaveBeenCalledWith(BOT, "uuid-alice");
    expect(deps.billSaid).toHaveBeenCalledWith(BOT, "uuid-alice", bill);
    expect(deps.reply).toHaveBeenCalledTimes(1);
    expect(client.sendMessage.mock.invocationCallOrder[0]).toBeLessThan(
      deps.reply.mock.invocationCallOrder[0]
    );
  });

  it("says nothing when someone else is in the chat, and does not even take the bill", async () => {
    client.getJoinedMembers.mockResolvedValue([ALICE, BOB, BOT_USER]);
    await ask();
    expect(deps.takeBill).not.toHaveBeenCalled();
    expect(bills()).toEqual([]);
  });

  it("still answers when the bill cannot be read, and does not count an unsent line as said", async () => {
    deps.takeBill.mockRejectedValueOnce(new Error("down"));
    await ask();
    expect(deps.reply).toHaveBeenCalledTimes(1);
    client.sendMessage.mockRejectedValueOnce(new Error("refused"));
    await bridge.onEvent(message("and again"));
    expect(deps.billSaid).not.toHaveBeenCalled();
    expect(deps.reply).toHaveBeenCalledTimes(2);
  });

  it("reads only a whole bill", () => {
    expect(parseBillToSay(bill)).toEqual(bill);
    for (const over of [
      { price: "" },
      { until: "soon" },
      { billKey: 1 },
      { priceCents: 1.5 },
    ])
      expect(parseBillToSay({ ...bill, ...over })).toBeUndefined();
    expect(billContent(bill).body).toContain("$20");
  });
});
