/**
 * Nothing new is made from a linked device before its owner says yes (talking screens brief, 1 Jan 2027). The card, the asks
 * and the gate are the real ones; Orbit, the model and the speech are stand-ins: nothing here costs money or makes anything.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AIService } from "../ai/AIService";
import { nothingMade } from "../ai/nothingMade";
import {
  DEFAULT_LIMITS,
  DeviceTurns,
  type DeviceActing,
  type DeviceTurnsPorts,
  type TurnView,
} from "../devices/DeviceTurns";
import { MAKE_ASK_LIFE_MS, MakeAsks, type MakeAsk } from "../mcp/MakeAsks";
import { QuestionCards } from "../mcp/QuestionCards";
import { parseSpokenAnswer, SpokenAsks } from "../mcp/SpokenAsk";
import type { Asker } from "../mcp/ToolApprovals";
import { takeSpokenLine } from "../server/CallReplies";
import type { DmReply } from "../server/DmReplyService";

vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));

const BOT = "bot-1";
const ROOM = "!sara-brick:matrix.test";
const SARA: Asker = {
  uuid: "uuid-sara",
  name: "Sara",
  matrixUserId: "@sara:matrix.test",
};
const GRANT = { kind: "page" as const, title: "A page about camels" };
const asking = (over: Partial<Omit<MakeAsk, "id" | "question">> = {}) => ({
  ...GRANT,
  botId: BOT,
  roomId: ROOM,
  person: SARA,
  words: "make me a page about camels",
  via: "d1:1",
  turnId: "dev:d1:s1:t1",
  arabic: false,
  ...over,
});

function asksWorld() {
  const clock = { now: 1_000_000 };
  const sent: Array<Record<string, any>> = [];
  const cards = new QuestionCards({
    cards: {
      send: async (_bot, _room, content) => {
        sent.push(content);
        return `$event${sent.length}`;
      },
      say: async () => undefined,
    },
    waitMinutes: async () => 10,
    picked: async () => undefined,
    now: () => clock.now,
  });
  const spoken = { ask: vi.fn(() => true), drop: vi.fn() };
  const live = vi.fn(async (): Promise<boolean | null> => true);
  const fromCard = vi.fn(async (_ask: MakeAsk, _person: Asker) => undefined);
  const notMade = vi.fn(async (_ask: MakeAsk) => undefined);
  const makes = new MakeAsks({
    cards,
    spoken,
    live,
    fromCard,
    notMade,
    askAgainMs: [0, 0],
    now: () => clock.now,
  });
  /** A tap on the latest version of the card whose question was first sent as message `n`. */
  const tap = async (choice: "c1" | "c2", n = 0) => {
    const id = sent[n]["universe.ask"].id as string;
    await cards.handleTap(BOT, ROOM, SARA, {
      ask: id,
      revision: 1,
      tap: { action: "pick", choices: [choice] },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { clock, sent, cards, spoken, live, fromCard, notMade, makes, tap };
}

describe("the question before something is made", () => {
  it("is one card and one spoken question, and makes nothing by itself", async () => {
    const w = asksWorld();
    const ask = await w.makes.open(asking());
    expect(ask?.question).toBe("A page about camels. Shall I make it?");
    expect(w.sent).toHaveLength(1);
    expect(
      w.sent[0]["universe.ask"].choices.map(
        (choice: { label: string }) => choice.label
      )
    ).toEqual(["Make it", "No"]);
    expect(w.spoken.ask).toHaveBeenCalledTimes(1);
    expect(w.fromCard).not.toHaveBeenCalled();
  });

  it("makes one thing for a yes on the card and by voice at the same moment", async () => {
    const w = asksWorld();
    const ask = await w.makes.open(asking());
    const tapped = w.tap("c1");
    const said = w.makes.yes(ask!.id, "spoken");
    await tapped;
    expect((said ? 1 : 0) + w.fromCard.mock.calls.length).toBe(1);
    await w.tap("c1");
    expect(w.makes.yes(ask!.id, "device")).toBeUndefined();
    expect((said ? 1 : 0) + w.fromCard.mock.calls.length).toBe(1);
  });

  it("makes none for a yes on the card after the device was unlinked", async () => {
    const w = asksWorld();
    await w.makes.open(asking());
    w.live.mockResolvedValue(false);
    await w.tap("c1");
    expect(w.fromCard).not.toHaveBeenCalled();
  });

  it("says in the chat that nothing was made where a yes on the card could make nothing", async () => {
    for (const broken of ["unknown", "fails"] as const) {
      const w = asksWorld();
      if (broken === "unknown") w.live.mockResolvedValue(null);
      else w.fromCard.mockRejectedValue(new Error("down"));
      await w.makes.open(asking());
      await w.tap("c1");
      await vi.waitFor(() => expect(w.notMade).toHaveBeenCalledTimes(1));
      expect(w.live).toHaveBeenCalledTimes(broken === "unknown" ? 3 : 1);
      expect(w.fromCard).toHaveBeenCalledTimes(broken === "unknown" ? 0 : 1);
    }
  });

  it("asks Orbit again after a yes on the card, and makes it once it answers", async () => {
    const w = asksWorld();
    w.live.mockResolvedValueOnce(null);
    await w.makes.open(asking());
    await w.tap("c1");
    await vi.waitFor(() => expect(w.fromCard).toHaveBeenCalledTimes(1));
    expect(w.notMade).not.toHaveBeenCalled();
  });

  // 1. A spoken yes that does not count
  it.each([
    ["was begun before the question was heard whole", { startedAt: 900 }],
    ["came late", { startedAt: 90_000 }],
    ["had no speech in it", { startedAt: 1_100, speechReported: true, speech: "none" }],
    ["could not be checked for speech", { startedAt: 1_100, speechReported: true }],
    ["has no time", { untimed: true }],
  ])("brings the question back with its buttons for a yes that %s", (_why, heard) => {
    let now = 1_000;
    const spoken = new SpokenAsks(() => now);
    const key = SpokenAsks.key(BOT, ROOM, SARA.uuid);
    spoken.prepare(key, {
      cardId: "computer:1",
      revision: 0,
      sends: false,
      question: QUESTION,
      then: { kind: "make", id: "mk-1" },
      verbs: ["make"],
      via: "d1:1",
    });
    spoken.heardWhole(key, QUESTION);
    const again = { kind: "again", question: QUESTION, make: "mk-1" };
    // As often as it is said: the bare yes never goes on to the model
    for (let i = 0; i < 3; i++) {
      now = 100_000;
      expect(spoken.answer(key, "yes", { ...heard, via: "d1:1" }, 20_000)).toEqual(again);
      spoken.heardWhole(key, QUESTION);
    }
    expect(spoken.answer(key, "yes", { startedAt: now + 10, via: "d1:1" }, 20_000)).toMatchObject({ kind: "yes" });
  });

  it("puts the ask on the words said back, so the device shows its buttons", async () => {
    const asks = {
      spokenAnswer: vi.fn().mockResolvedValue({ again: QUESTION, make: "mk-1" }),
    };
    const line = await takeSpokenLine(asks as never, BOT, ROOM, SARA as never, "yes", {});
    expect(line).toMatchObject({ askedAgain: { text: QUESTION, makeAsk: "mk-1" } });
  });

  it("is closed by a no, by running out, and by another thing to make", async () => {
    const w = asksWorld();
    const first = await w.makes.open(asking());
    await w.tap("c2");
    expect(w.makes.yes(first!.id, "device")).toBeUndefined();

    const second = await w.makes.open(asking());
    w.clock.now += MAKE_ASK_LIFE_MS;
    expect(w.makes.yes(second!.id, "device")).toBeUndefined();

    const third = await w.makes.open(asking());
    const ended = vi.fn();
    w.makes.onEnd(third!.id, ended);
    await w.makes.open(asking({ kind: "app", title: "A card game" }));
    expect(ended).toHaveBeenCalledWith("no");
    expect(w.makes.yes(third!.id, "device")).toBeUndefined();
  });

  it("ends on a typed yes or no, and is left alone by any other line", async () => {
    const w = asksWorld();
    const ask = await w.makes.open(asking());
    w.makes.typed(BOT, ROOM, SARA.uuid, "what time is it");
    expect(w.makes.get(ask!.id)).toBeDefined();
    w.makes.typed(BOT, ROOM, SARA.uuid, "no, leave it");
    expect(w.makes.get(ask!.id)).toBeUndefined();
    expect(w.fromCard).not.toHaveBeenCalled();
  });

  it("is forgotten by a restart, so nothing is made from it", async () => {
    const before = asksWorld();
    const ask = await before.makes.open(asking());
    const after = asksWorld();
    expect(after.makes.yes(ask!.id, "device")).toBeUndefined();
  });

  it('takes "make it" alone as a yes, and a changed thing as no yes', () => {
    expect(parseSpokenAnswer("make it", false, ["make"])).toBe("yes");
    expect(parseSpokenAnswer("yes", false, ["make"])).toBe("yes");
    expect(parseSpokenAnswer("سويه", false, ["make"])).toBe("yes");
    expect(parseSpokenAnswer("make it a card game", false, ["make"])).not.toBe(
      "yes"
    );
    expect(parseSpokenAnswer("no, a card game", false, ["make"])).not.toBe(
      "yes"
    );
  });
});

/* ------------------------------------------------- the model's tools ------------------------------------------------- */

const tool = (name: string) => ({
  type: "function",
  function: {
    name,
    description: name,
    parameters: { type: "object", properties: {} },
  },
});
const TOOLS = [
  "make_artifact",
  "change_artifact",
  "read_artifact",
  "make_file",
  "make_brick",
  "CANVA_GENERATE_IMAGE",
  "GMAIL_SEND_EMAIL",
];
const APPS = new Map([
  ["CANVA_GENERATE_IMAGE", {}],
  ["GMAIL_SEND_EMAIL", {}],
]) as never;

function gateWorld(
  memory: Record<string, unknown>,
  artifact: Record<string, unknown> = {}
) {
  const ai = new AIService(null!, null!, "");
  (ai as unknown as { conversationMemory: unknown }).conversationMemory = {
    getMemory: () => memory,
  };
  const open = vi.fn(async (input: Record<string, unknown>) => ({
    ...input,
    id: "mk-1",
    question: "Shall I?",
  }));
  ai.setMakes({ open } as never);
  vi.spyOn(ai as never, "replyLimitFor" as never).mockResolvedValue(
    null as never
  );
  const admin = {
    readArtifact: vi.fn(async () => ({
      artifact: { id: "art-1", title: "Menu", ...artifact },
    })),
  };
  const offered = () => {
    const tools = TOOLS.map(tool);
    ai["applyMakeRules"](tools, APPS, BOT, 7);
    return tools.map((one) => one.function.name);
  };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    ai["makeGate"](name, args, {
      botId: BOT,
      playerId: 7,
      toolServerMap: APPS,
      adminApiService: admin as never,
    });
  return { ai, open, offered, call };
}

const onDevice = (over: Record<string, unknown> = {}) => ({
  dmVia: "d1:1",
  dmRoomId: ROOM,
  userUuid: SARA.uuid,
  dmProviderRef: "p",
  dmEventId: "$device-dev:d1:s1:t1",
  dmWords: "make me a page about camels",
  ...over,
});

describe("a turn from a device", () => {
  it("is not offered anything that makes something new, only the one tool that asks", () => {
    const w = gateWorld(onDevice());
    const names = w.offered();
    expect(names).toContain("ask_to_make");
    expect(names).toContain("GMAIL_SEND_EMAIL");
    for (const name of [
      "make_artifact",
      "make_file",
      "make_brick",
      "CANVA_GENERATE_IMAGE",
    ])
      expect(names).not.toContain(name);
  });

  it("makes nothing for a call of a making tool, and asks for a call of the asking one", async () => {
    const memory: Record<string, unknown> = onDevice();
    const w = gateWorld(memory);
    w.offered();
    for (const name of ["make_artifact", "CANVA_GENERATE_IMAGE"])
      expect(await w.call(name, { title: "x" })).toMatchObject({
        result: { outcome: "not_sent" },
      });
    expect(w.open).not.toHaveBeenCalled();
    await w.call("ask_to_make", GRANT);
    expect(w.open).toHaveBeenCalledTimes(1);
    expect(memory.askedAloud).toBe("Shall I?");
  });

  it("a typed message in the chat is as it was", async () => {
    const w = gateWorld({ userUuid: SARA.uuid });
    expect(w.offered()).toEqual(TOOLS);
    expect(await w.call("make_artifact", { title: "x" })).toBeUndefined();
  });

  it("after a yes makes the one thing on the card, once", async () => {
    const w = gateWorld(onDevice({ dmMake: GRANT }));
    const names = w.offered();
    expect(names).toContain("make_artifact");
    expect(names).not.toContain("ask_to_make");
    expect(names).not.toContain("make_brick");
    expect(
      await w.call("make_artifact", {
        title: "Something else",
        kind: "app",
        content: "x",
      })
    ).toMatchObject({ args: { title: GRANT.title, kind: "page" } });
    expect(
      await w.call("make_artifact", { title: "A second one" })
    ).toMatchObject({ result: { outcome: "not_sent" } });
  });

  it.each([
    ["a link", { openScope: "link" }],
    ["everyone", { openScope: "public" }],
    ["followers", { followsLatest: true }],
    ["a nearby chat", { openScope: "chat", chatKind: "nearby" }],
    ["a chat of unknown kind", { openScope: "chat" }],
    ["who knows whom", { openScope: "team" }],
    ["nothing said about who", {}],
  ])(
    "never changes a page shared with %s: it takes a tap in Universe",
    async (_name, shared) => {
      const memory: Record<string, unknown> = onDevice();
      const w = gateWorld(memory, shared);
      expect(await w.call("change_artifact", { id: "art-1" })).toMatchObject({
        result: { outcome: "not_sent" },
      });
      expect(memory.tapWaits).toBe("Change Menu");
      expect(w.open).not.toHaveBeenCalled();
    }
  );

  it("asks once before it changes something older of theirs", async () => {
    const w = gateWorld(onDevice(), { openScope: "chat", chatKind: "dm" });
    expect(await w.call("change_artifact", { id: "art-1" })).toMatchObject({
      result: { success: true },
    });
    expect(w.open).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "change",
        artifactId: "art-1",
        title: "Change Menu",
      })
    );
  });
});

type World = ReturnType<typeof gateWorld>;
const ran = (w: World, name: string, result: Record<string, unknown>) => {
  const results = [{ name, result }];
  w.ai["noteMade"](results, BOT, 7, undefined, APPS);
  return results[0].result;
};

describe("one yes", () => {
  it.each([
    ["a failed change after the page was made", "change_artifact", { error: "no" }],
    ["a making call that timed out", "make_artifact", { error: "timed out" }],
    ["an App that did not answer", "CANVA_GENERATE_IMAGE", { success: false, outcome: "unknown" }],
  ])("makes one thing, also after %s", async (_why, name, result) => {
    const w = gateWorld(onDevice({ dmMake: GRANT }));
    await w.call("make_artifact", { title: "x" });
    ran(w, name, result);
    expect(await w.call("make_artifact", { title: "y" })).toMatchObject({
      result: { outcome: "not_sent" },
    });
  });

  it("says it can't be confirmed where a making may have happened", async () => {
    const w = gateWorld(onDevice({ dmMake: GRANT }));
    await w.call("make_artifact", { title: "x" });
    expect(ran(w, "make_artifact", { error: "timed out" })).toMatchObject({
      note: expect.stringContaining("can't be confirmed"),
    });
    expect(await w.call("make_artifact", { title: "y" })).toMatchObject({
      result: { note: expect.stringContaining("can't be confirmed") },
    });
  });

  it.each([
    ["was never sent", { success: false, outcome: "not_sent" }],
    ["was turned down before it was made", nothingMade({ error: "bad kind" })],
  ])("can be used again where the making %s", async (_why, result) => {
    const w = gateWorld(onDevice({ dmMake: GRANT }));
    await w.call("make_artifact", { title: "x" });
    ran(w, "make_artifact", result);
    expect(await w.call("make_artifact", { title: "y" })).toHaveProperty("args");
  });

  it("is not given back by the gate's own refusal of a second call", async () => {
    const w = gateWorld(onDevice({ dmMake: GRANT }));
    await w.call("make_artifact", { title: "x" });
    const refused = (await w.call("make_artifact", { title: "y" })) as {
      result: Record<string, unknown>;
    };
    ran(w, "make_artifact", refused.result);
    expect(await w.call("make_artifact", { title: "z" })).toHaveProperty("result");
  });

  it("changes what was made there within the hour, and asks about it after", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    try {
      const memory: Record<string, unknown> = onDevice();
      const w = gateWorld(memory, { openScope: "chat", chatKind: "dm" });
      ran(w, "make_artifact", { success: true, id: "ART-1" });
      clock.mockReturnValue(1_000_000 + 59 * 60_000);
      expect(await w.call("change_artifact", { id: "art-1" })).toBeUndefined();
      clock.mockReturnValue(1_000_000 + 61 * 60_000);
      expect(await w.call("change_artifact", { id: "art-1" })).toHaveProperty("result");
      expect(w.open).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });
});

/* ------------------------------------------------- the device's buttons ------------------------------------------------- */

const SOUND = Buffer.from("OggS-not-real-sound");
const MP3 = Buffer.from("ID3-not-real-mp3");
const QUESTION = "A page about camels. Shall I make it?";
const turnsMade: DeviceTurns[] = [];
afterEach(() => {
  for (const turns of turnsMade.splice(0)) turns.close();
});

async function deviceWorld(made: (() => Promise<DmReply>) | null = null) {
  const asks = asksWorld();
  const state = { live: true as boolean | null };
  let askId = "";
  const answer = vi.fn<DeviceActing["answer"]>(async (_room, _user, line) => {
    if (line.make)
      return made
        ? made()
        : { text: "Your page is ready.", media: [], made: "page" };
    askId = (await asks.makes.open(asking()))!.id;
    return { text: QUESTION, media: [], makeAsk: askId };
  });
  const acting: DeviceActing = {
    answer,
    followUp: () => ({
      result: Promise.resolve({ ended: "unknown" as const }),
      cancel: () => undefined,
    }),
    question: () => QUESTION,
    needsTap: () => false,
    heard: vi.fn(),
    drop: () => undefined,
    cardSince: () => undefined,
    makes: {
      get: (id) => asks.makes.get(id),
      yes: (id) => asks.makes.yes(id, "device"),
      no: (id) => asks.makes.no(id, "device"),
      onEnd: (id, tell) => asks.makes.onEnd(id, () => tell()),
    },
  };
  const speak = vi.fn(async () => MP3);
  const ports: DeviceTurnsPorts = {
    replySource: async () => "universe-ai",
    redeem: async () => ({
      person: {
        uuid: SARA.uuid,
        name: "Sara",
        matrixUserId: SARA.matrixUserId!,
      },
      botId: BOT,
      deviceId: "d1",
      turnId: "dev:d1:s1:t1",
      contentHash: createHash("sha256").update(SOUND).digest("hex"),
      seconds: 4,
      defaultVoice: null,
      canAct: true,
      linkNumber: 1,
    }),
    live: async () => state.live,
    botConfig: async () =>
      ({ botId: BOT, name: "Guide", aiProviderRef: "p" } as never),
    notes: {
      spokenNote: async () => ({
        kind: "heard",
        turnId: "note-1",
        generation: 1,
        transcript: "make me a page about camels",
        language: "en",
      }),
      answered: async () => undefined,
      answerFailed: async () => undefined,
      delivered: async () => undefined,
    },
    talk: async () => ({ text: "I can only talk here." }),
    chat: {
      mayTalk: async () => true,
      roomToSpeakIn: async () => ({ ok: true as const, roomId: ROOM }),
      deliverSpokenReply: vi.fn(async () => undefined),
      deliverSpokenWords: async () => undefined,
    },
    speak,
    acting,
  };
  const turns = new DeviceTurns(ports, { ...DEFAULT_LIMITS, askAgainMs: [] });
  turnsMade.push(turns);
  await turns.submit("bdu_1", async () => SOUND, 1_000);
  const turn = turns.find("bdu_1")!;
  const until = async (done: (view: TurnView) => boolean) => {
    await vi.waitFor(() => expect(done(turn.view)).toBe(true));
    return turn.view;
  };
  const asked = await until((view) => view.state === "done");
  return {
    ...asks,
    state,
    turns,
    turn,
    until,
    asked,
    answer,
    speak,
    askId: () => askId,
  };
}

describe("the buttons on the device", () => {
  it("show the question, marked so that an older board says something waits", async () => {
    const w = await deviceWorld();
    expect(w.asked.answer).toMatchObject({
      caption: QUESTION,
      needsOk: true,
      ask: { title: GRANT.title, place: "universe" },
    });
    expect(w.asked.sound).toBeDefined();
    expect(w.answer).toHaveBeenCalledTimes(1);
  });

  it("go on in the same turn after a yes, once, and the second answer has words and no sound", async () => {
    const w = await deviceWorld();
    await w.turns.delivered(w.turn, true);
    w.turns.say(w.turn, "yes");
    w.turns.say(w.turn, "yes");
    const done = await w.until((view) => view.state === "done");
    expect(done.answer).toEqual({
      caption: "Your page is ready.",
      more: false,
      made: "page",
    });
    expect(done.sound).toBeUndefined();
    expect(w.speak).toHaveBeenCalledTimes(1);
    expect(w.answer).toHaveBeenCalledTimes(2);
    expect(w.answer.mock.calls[1][2]).toMatchObject({
      words: "make me a page about camels",
      make: GRANT,
      eventId: `$make-${w.askId()}`,
    });
  });

  it.each(["no", "later"] as const)('make nothing after "%s"', async (say) => {
    const w = await deviceWorld();
    w.turns.say(w.turn, say);
    w.turns.say(w.turn, "yes");
    expect(w.answer).toHaveBeenCalledTimes(1);
    // "later" leaves the card to be answered in the chat
    expect(w.makes.get(w.askId()) === undefined).toBe(say === "no");
  });

  it("make nothing for a yes after the device was unlinked", async () => {
    const w = await deviceWorld();
    w.state.live = false;
    w.turns.say(w.turn, "yes");
    const over = await w.until((view) => view.state === "failed");
    expect(over.reason).toBe("unknown");
    expect(w.answer).toHaveBeenCalledTimes(1);
  });

  it("go when the card is answered in the chat, and a look at the turn waits for that", async () => {
    const w = await deviceWorld();
    let seen: TurnView | undefined;
    void w.turns.wait(w.turn, w.asked.rev, 5_000).then((view) => (seen = view));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toBeUndefined();
    await w.tap("c1");
    await vi.waitFor(() => expect(seen?.over).toBe(true));
    expect(w.fromCard).toHaveBeenCalledTimes(1);
    w.turns.say(w.turn, "yes");
    expect(w.answer).toHaveBeenCalledTimes(1);
  });

  it("says in words when the making failed", async () => {
    const w = await deviceWorld(
      async () => ({ text: "", media: [], failed: true } as DmReply)
    );
    w.turns.say(w.turn, "yes");
    const done = await w.until((view) => view.state === "done");
    expect(done.answer).toEqual({ caption: "That didn't work.", more: false });
  });
});
