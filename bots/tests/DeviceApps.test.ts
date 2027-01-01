/**
 * Small apps a Brick makes for its owner's linked device: the two tools, the try on the device's own engine, the cards that
 * only a tap answers, and the question before a new one is made from the device. Orbit and the model are stand-ins.
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { describe, expect, it, vi } from "vitest";
import { AIService } from "../ai/AIService";
import {
  APP_EXAMPLES,
  DEVICE_APPS_TOOL,
  MAKE_DEVICE_APP_TOOL,
  deviceAppDefinitions,
  deviceAppGuide,
  runDeviceAppTool,
  type DeviceAppContext,
  type DeviceAppList,
} from "../ai/DeviceAppTools";
import { grantOf, makeableWith } from "../ai/MakeAskTool";
import { askDeviceAppCard } from "../mcp/DeviceAppCards";
import { QuestionCards } from "../mcp/QuestionCards";
import { tryDeviceApp } from "../services/deviceapps/tryDeviceApp";

vi.mock("../client/BotClient", () => ({ BotClient: vi.fn() }));

const DICE =
  'local n = 1\nfunction tap() n = math.random(6) end\nfunction draw() clear(0x14532d) rect(83, 83, 300, 300, 0xffffff) text(tostring(n), 233, 233, 0x111111, 4) end';
const device = (over: Partial<DeviceAppList["devices"][number]> = {}) => ({
  deviceId: "dev-1",
  name: "Desk",
  engine: 2,
  apps: [],
  ...over,
});
const app = {
  id: "app-1",
  name: "Dice",
  symbol: "die",
  revision: 1,
  hasBefore: false,
  engine: 1,
  uses: [],
  on: [{ deviceId: "dev-1", name: "Desk" }],
};
const args = (over: Record<string, unknown> = {}) => ({
  name: "Dice",
  symbol: "die",
  colors: ["#1f9468", "#12805b", "#06402e"],
  source: DICE,
  ...over,
});

function world(list: DeviceAppList = { apps: [], devices: [device()] }) {
  const deviceAppList = vi.fn(async () => list);
  const deviceAppCall = vi.fn(
    async (_op: string, _body: Record<string, unknown>): Promise<unknown> => ({
      appId: "app-1",
      revision: 1,
      placed: [{ deviceId: "dev-1", name: "Desk" }],
      full: [],
      waiting: [],
    })
  );
  const context: DeviceAppContext = {
    orbit: { deviceAppList, deviceAppCall: deviceAppCall as never },
    botId: "bot-1",
    userId: "uuid-sara",
    tryApp: vi.fn(async () => ({ ok: true as const, engine: 2, notes: [] })),
    tries: { failed: 0 },
    made: vi.fn(),
    ask: vi.fn(async () => true),
  };
  return { context, deviceAppCall };
}

describe("the try of an app on the device's engine", () => {
  it("runs an app and brings back a picture of it", async () => {
    const tried = await tryDeviceApp(DICE, []);
    expect(tried).toMatchObject({ ok: true, engine: 2, notes: [] });
    expect((tried as { picture: Buffer }).picture.byteLength).toBeGreaterThan(
      1000
    );
  });

  it("says what failed and at which line", async () => {
    expect(
      await tryDeviceApp("local a\nfunction draw() clear(0) a.b = 1 end", [])
    ).toMatchObject({ ok: false, line: 2 });
    expect(await tryDeviceApp("function draw(", [])).toMatchObject({
      ok: false,
      line: 1,
    });
  });

  it("ends an app that never finishes, and goes on working", async () => {
    expect(await tryDeviceApp("while true do end", [], 300)).toMatchObject({
      ok: false,
      line: 0,
    });
    expect(await tryDeviceApp(DICE, [])).toMatchObject({ ok: true });
  });

  it("notes words the round edge cuts and a glass left empty", async () => {
    const tried = await tryDeviceApp(
      'function draw() clear(0) text("a very long line of words up at the top", 233, 20, 0xffffff, 3) end',
      []
    );
    expect((tried as { notes: string[] }).notes.join(" ")).toContain("cut");
    const small = await tryDeviceApp(
      "function draw() clear(0) circle(233, 233, 20, 0xff0000) end",
      []
    );
    expect((small as { notes: string[] }).notes.join(" ")).toContain("middle");
  });

  it("draws the device's own orange Brick with its eyes", async () => {
    const tried = await tryDeviceApp(
      'function draw() clear(0) brick(233, 233, 260, "rest") end',
      []
    );
    const picture = await loadImage((tried as { picture: Buffer }).picture);
    const draw = createCanvas(466, 466).getContext("2d");
    draw.drawImage(picture, 0, 0);
    // The Brick's 32 pixels are 10 points each here, from (73, 33), in the screen's 65,536 colours
    const at = (column: number, row: number) =>
      [...draw.getImageData(73 + column * 10 + 5, 33 + row * 10 + 5, 1, 1).data]
        .slice(0, 3)
        .map((part) => part.toString(16).padStart(2, "0"))
        .join("");
    expect(at(16, 20)).toBe("ef8a3a");
    expect(at(10, 22)).toBe("ffffff");
    expect(at(20, 24)).toBe("733908");
  });

  it("runs what only version 2 has, with the device's 32-bit numbers", async () => {
    const tried = await tryDeviceApp(
      'assert(16777216.0 + 1 == 16777216.0) function draw() clear(linear(0, 0, 0x101010, 0, 466, 0x303030)) circle(233, 233, 200, clear_by(0xffffff, 0.5)) pixels({"a"}, 233, 233, 40, {a = 0xff0000}) end',
      []
    );
    expect(tried).toMatchObject({ ok: true, notes: [] });
  });

  it("draws Arabic words with the device's own letters", async () => {
    const tried = await tryDeviceApp(
      'function draw() clear(0) text("مرحبا", 233, 233, 0xffffff, 110) end',
      []
    );
    const picture = await loadImage((tried as { picture: Buffer }).picture);
    const draw = createCanvas(466, 466).getContext("2d");
    draw.drawImage(picture, 0, 0);
    const { data } = draw.getImageData(83, 163, 300, 140);
    const white = data.filter((part, at) => at % 4 === 0 && part > 200).length;
    expect(white).toBeGreaterThan(1000);
  });

  it("gives an app the microphone only when it was made to listen", async () => {
    const source =
      "mic(true) function draw() clear(0) circle(233, 233, 200, 0xffffff) assert(not mic()) end";
    expect(await tryDeviceApp(source, [])).toMatchObject({ ok: true });
    // Asked for, the made-up person's note is heard
    expect(
      await tryDeviceApp(
        "mic(true) function draw() clear(0) assert(not pitch(), 'heard') end",
        ["mic"]
      )
    ).toMatchObject({ ok: false, error: "heard" });
  });

  it.each(APP_EXAMPLES)(
    "runs the device's example app $name with nothing to note, and shows it to the Brick",
    async ({ name, mic }) => {
      const { context } = world();
      const shown = (await runDeviceAppTool(
        DEVICE_APPS_TOOL,
        { do: "example", example: name },
        context
      )) as { source: string; uses?: string[] };
      expect(shown.uses).toEqual(mic ? ["mic"] : undefined);
      expect(await tryDeviceApp(shown.source, shown.uses ?? [])).toMatchObject({
        ok: true,
        notes: [],
      });
    }
  );

  it("has the Brick's guide in one file, and names the examples with it", async () => {
    expect(deviceAppGuide()).toContain("It needs `draw()`");
    expect(deviceAppGuide()).toContain("At most 64 letters");
    const { context } = world();
    expect(
      await runDeviceAppTool(DEVICE_APPS_TOOL, { do: "guide" }, context)
    ).toMatchObject({ examples: APP_EXAMPLES.map((one) => one.name) });
    expect(
      await runDeviceAppTool(
        DEVICE_APPS_TOOL,
        { do: "example", example: "../DeviceAppTools" },
        context
      )
    ).toHaveProperty("error");
  });
});

describe("making an app", () => {
  it("tries it, then keeps what ran with the engine it ran on", async () => {
    const { context, deviceAppCall } = world();
    context.turnId = "dev:dev-1:s:t";
    const result = await runDeviceAppTool(
      MAKE_DEVICE_APP_TOOL,
      args({ uses: ["mic", "net"] }),
      context
    );
    expect(result).toMatchObject({ made: true, app: "app-1" });
    expect(deviceAppCall).toHaveBeenCalledWith(
      "save",
      expect.objectContaining({
        botId: "bot-1",
        userUuid: "uuid-sara",
        turnId: "dev:dev-1:s:t",
        engine: 2,
        uses: ["mic"],
        look: { colors: ["#1f9468", "#12805b", "#06402e"], pieces: [] },
      })
    );
    expect(context.made).toHaveBeenCalled();
  });

  it("keeps nothing that failed its try, and stops trying after three mends", async () => {
    const { context, deviceAppCall } = world();
    context.tryApp = vi.fn(async () => ({
      ok: false as const,
      error: "boom",
      line: 3,
    }));
    for (let at = 0; at < 4; at++) {
      const result = await runDeviceAppTool(
        MAKE_DEVICE_APP_TOOL,
        args(),
        context
      );
      expect(result.error).toContain("line 3");
    }
    const after = await runDeviceAppTool(MAKE_DEVICE_APP_TOOL, args(), context);
    expect(after.error).toContain("four times");
    expect(context.tryApp).toHaveBeenCalledTimes(4);
    expect(deviceAppCall).not.toHaveBeenCalled();
  });

  it("tries nothing when no device of theirs can run apps yet", async () => {
    const { context } = world({
      apps: [],
      devices: [device({ engine: null })],
    });
    const result = await runDeviceAppTool(
      MAKE_DEVICE_APP_TOOL,
      args(),
      context
    );
    expect(result.error).toContain("update");
    expect(context.tryApp).not.toHaveBeenCalled();
  });

  it("changes only an app of this Brick, and says why Orbit kept nothing", async () => {
    const { context, deviceAppCall } = world({
      apps: [app],
      devices: [device()],
    });
    expect(
      await runDeviceAppTool(
        MAKE_DEVICE_APP_TOOL,
        args({ app: "someone-elses" }),
        context
      )
    ).toMatchObject({ error: "No such app or device here." });
    deviceAppCall.mockResolvedValueOnce({ reason: "symbol-taken" });
    const taken = await runDeviceAppTool(
      MAKE_DEVICE_APP_TOOL,
      args({ app: "app-1" }),
      context
    );
    expect(taken.error).toContain("colour");
    expect(deviceAppCall).toHaveBeenCalledWith(
      "save",
      expect.objectContaining({ appId: "app-1" })
    );
    expect(context.tries.failed).toBe(0);
  });

  it("asks which app to take off a full device, and only asks before erasing", async () => {
    const on = Array.from({ length: 8 }, (_, at) => ({
      id: `other-${at}`,
      name: `App ${at}`,
    }));
    const { context, deviceAppCall } = world({
      apps: [app],
      devices: [device({ apps: on })],
    });
    await runDeviceAppTool(
      DEVICE_APPS_TOOL,
      { do: "make_room", app: "app-1" },
      context
    );
    expect(context.ask).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "room", on })
    );
    expect(
      await runDeviceAppTool(
        DEVICE_APPS_TOOL,
        { do: "clear", app: "app-1" },
        context
      )
    ).toMatchObject({ done: false });
    expect(deviceAppCall).not.toHaveBeenCalled();
  });

  it("takes off at once only an app that never saved, and asks about one that may have", async () => {
    const there = { apps: [{ id: "app-1", name: "Dice" }] };
    const takeOff = async (revision: number, source: string) => {
      const w = world({
        apps: [{ ...app, revision }],
        devices: [device(there)],
      });
      w.deviceAppCall.mockImplementation(async (op) =>
        op === "source" ? { source } : { ok: true }
      );
      const result = await runDeviceAppTool(
        DEVICE_APPS_TOOL,
        { do: "take_off", app: "app-1" },
        w.context
      );
      return { ...w, result };
    };
    const plain = await takeOff(1, DICE);
    expect(plain.result).toMatchObject({ done: true });
    expect(plain.context.ask).not.toHaveBeenCalled();
    expect(plain.deviceAppCall).toHaveBeenLastCalledWith(
      "place",
      expect.objectContaining({ on: false, deviceId: "dev-1" })
    );
    // It saves now, or it was changed and an earlier text may have
    for (const one of [
      await takeOff(1, "function tap() save(tostring(1)) end"),
      await takeOff(2, DICE),
    ]) {
      expect(one.result).toMatchObject({ asked: true });
      expect(one.context.ask).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "off" })
      );
      expect(one.deviceAppCall).not.toHaveBeenCalledWith(
        "place",
        expect.anything()
      );
    }
  });

  it("changes nothing when a card can't be shown", async () => {
    const { context, deviceAppCall } = world({
      apps: [app],
      devices: [device()],
    });
    context.ask = vi.fn(async () => false);
    const result = await runDeviceAppTool(
      DEVICE_APPS_TOOL,
      { do: "make_room", app: "app-1" },
      context
    );
    expect(result.error).toContain("nothing was changed");
    expect(result.error).not.toContain("take_off");
    expect(deviceAppCall).not.toHaveBeenCalled();
  });

  it("says nothing of theirs when Orbit can't be asked", async () => {
    const { context } = world();
    context.orbit.deviceAppList = vi.fn(async () => {
      throw new Error("the secret words");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await runDeviceAppTool(
      DEVICE_APPS_TOOL,
      { do: "list" },
      context
    );
    expect(JSON.stringify([result, warn.mock.calls])).not.toContain("secret");
    warn.mockRestore();
  });
});

describe("the cards about a device's apps", () => {
  const person = { uuid: "uuid-sara", name: "Sara" };
  const where = {
    botId: "bot-1",
    roomId: "!room",
    person,
    userUuid: "uuid-sara",
  };
  const desk = { deviceId: "dev-1", name: "Desk" };

  function cardWorld() {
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
    });
    const deviceAppCall = vi.fn(async () => ({}));
    const said: string[] = [];
    const deps = {
      cards,
      orbit: () => ({ deviceAppCall }) as never,
      say: async (_bot: string, _room: string, text: string) => {
        said.push(text);
      },
    };
    const tap = async (choice: string) => {
      const ask = sent[0]["universe.ask"];
      await cards.handleTap("bot-1", "!room", person, {
        ask: ask.id,
        revision: ask.revision,
        tap: { action: "pick", choices: [choice] },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { deps, sent, deviceAppCall, said, tap };
  }

  it("erases only on the tap that says so", async () => {
    const card = { kind: "clear" as const, device: desk, app };
    const no = cardWorld();
    expect(await askDeviceAppCard(no.deps, where, card)).toBe(true);
    await no.tap("c2");
    expect(no.deviceAppCall).not.toHaveBeenCalled();
    const yes = cardWorld();
    await askDeviceAppCard(yes.deps, where, card);
    expect(JSON.stringify(yes.sent[0])).toContain("Dice");
    await yes.tap("c1");
    expect(yes.deviceAppCall).toHaveBeenCalledWith("clear", {
      botId: "bot-1",
      userUuid: "uuid-sara",
      appId: "app-1",
      deviceId: "dev-1",
    });
    expect(yes.said).toEqual(["Erased what Dice saved."]);
  });

  it("takes an app off only on the tap that says so", async () => {
    const card = { kind: "off" as const, device: desk, app };
    const no = cardWorld();
    await askDeviceAppCard(no.deps, where, card);
    await no.tap("c2");
    expect(no.deviceAppCall).not.toHaveBeenCalled();
    const yes = cardWorld();
    await askDeviceAppCard(yes.deps, where, card);
    expect(JSON.stringify(yes.sent[0])).toContain(
      "Take Dice off Desk? It stays in your account; what it saved on the device is erased."
    );
    await yes.tap("c1");
    expect(yes.deviceAppCall).toHaveBeenCalledWith(
      "place",
      expect.objectContaining({ on: false, appId: "app-1", deviceId: "dev-1" })
    );
    expect(yes.said).toEqual(["Dice is off Desk now."]);
  });

  it("claims nothing about a tap that may not have gone through", async () => {
    const w = cardWorld();
    w.deviceAppCall.mockRejectedValueOnce(new Error("timed out"));
    await askDeviceAppCard(w.deps, where, {
      kind: "clear",
      device: desk,
      app,
    });
    await w.tap("c1");
    expect(w.said).toEqual(["That didn't work. Try again."]);
  });

  it("lists all eight apps of a full device and swaps the one tapped", async () => {
    const on = Array.from({ length: 8 }, (_, at) => ({
      id: `other-${at}`,
      name: `App ${at}`,
    }));
    const w = cardWorld();
    await askDeviceAppCard(w.deps, where, {
      kind: "room",
      device: desk,
      app,
      on,
    });
    expect(w.sent[0]["universe.ask"].choices).toHaveLength(8);
    await w.tap("c8");
    expect(w.deviceAppCall).toHaveBeenCalledWith(
      "place",
      expect.objectContaining({ on: true, take: "other-7", appId: "app-1" })
    );
    expect(w.said).toEqual(["Dice is on Desk now."]);
  });
});

describe("a new app asked for on the device", () => {
  const BOT = "bot-1";
  function gate(over: Record<string, unknown> = {}) {
    const memory: Record<string, any> = {
      dmVia: "d1:1",
      dmRoomId: "!room",
      userUuid: "uuid-sara",
      dmProviderRef: "p",
      dmEventId: "$device-dev:d1:s1:t1",
      dmWords: "make me a dice app",
      ...over,
    };
    const ai = new AIService(null!, null!, "");
    (ai as unknown as { conversationMemory: unknown }).conversationMemory = {
      getMemory: () => memory,
    };
    const open = vi.fn(async (input: Record<string, unknown>) => ({
      ...input,
      id: "mk-1",
      question: "Dice. Shall I make it?",
    }));
    ai.setMakes({ open } as never);
    vi.spyOn(ai as never, "replyLimitFor" as never).mockResolvedValue(
      null as never
    );
    const tools = deviceAppDefinitions() as any[];
    const call = (name: string, input: Record<string, unknown>) =>
      ai["makeGate"](name, input, {
        botId: BOT,
        playerId: 7,
        toolServerMap: new Map(),
      });
    return { ai, memory, open, tools, call };
  }

  it("is asked about first, while changing one asks nothing", async () => {
    const w = gate();
    w.ai["applyMakeRules"](w.tools, new Map(), BOT, 7);
    expect(w.tools.map((one) => one.function.name)).toEqual([
      MAKE_DEVICE_APP_TOOL,
      DEVICE_APPS_TOOL,
      "ask_to_make",
    ]);
    expect(w.memory.makeable).toContain("device_app");
    expect(await w.call(MAKE_DEVICE_APP_TOOL, args())).toMatchObject({
      result: { outcome: "not_sent" },
    });
    expect(
      await w.call(MAKE_DEVICE_APP_TOOL, args({ app: "app-1" }))
    ).toBeUndefined();
    await w.call("ask_to_make", { kind: "device_app", title: "Dice" });
    expect(w.open).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "device_app", title: "Dice" })
    );
  });

  it("is made once after the yes, under the name that was asked about", async () => {
    const ask = {
      kind: "device_app" as const,
      title: "Dice",
      turnId: "dev:d1:s1:t1",
    };
    expect(grantOf(ask)).toEqual(ask);
    const w = gate({ dmMake: grantOf(ask) });
    expect(
      await w.call(MAKE_DEVICE_APP_TOOL, args({ name: "Other" }))
    ).toMatchObject({ args: { name: "Dice" } });
    expect(await w.call(MAKE_DEVICE_APP_TOOL, args())).toMatchObject({
      result: { outcome: "not_sent" },
    });
  });

  it("is not a web app", () => {
    expect(
      makeableWith([{ name: MAKE_DEVICE_APP_TOOL, fromApp: false }])
    ).toEqual(["device_app"]);
  });
});

describe("which device app tools a reply is offered", () => {
  type Has = { linked: boolean; canRun: boolean };
  function asker(deviceAppList: () => Promise<unknown>) {
    const ai = new AIService(null!, null!, "");
    (ai as unknown as { conversationMemory: unknown }).conversationMemory = {
      getMemory: () => ({ userUuid: "uuid-sara" }),
    };
    vi.spyOn(ai as never, "deviceAppsOn" as never).mockReturnValue(
      true as never
    );
    const admin = { deviceAppList: vi.fn(deviceAppList) };
    const has = (): Promise<Has> =>
      ai["appDevicesOf"]("bot-1", 7, undefined, admin as never);
    return { admin, has };
  }

  it("is only the one that looks when none of their devices can run apps", () => {
    expect(
      deviceAppDefinitions(false).map((tool) => tool.function.name)
    ).toEqual([DEVICE_APPS_TOOL]);
    expect(makeableWith([{ name: DEVICE_APPS_TOOL, fromApp: false }])).toEqual(
      []
    );
  });

  it("waits only shortly for Orbit, and keeps its last answer when it is slow or fails", async () => {
    vi.useFakeTimers();
    try {
      let answer: () => Promise<unknown> = async () => ({
        apps: [],
        devices: [device()],
      });
      const { admin, has } = asker(() => answer());
      expect(await has()).toEqual({ linked: true, canRun: true });
      expect(await has()).toEqual({ linked: true, canRun: true });
      expect(admin.deviceAppList).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(61_000);
      answer = () => new Promise(() => undefined);
      const slow = has();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await slow).toEqual({ linked: true, canRun: true });

      vi.advanceTimersByTime(61_000);
      answer = async () => {
        throw new Error("down");
      };
      expect(await has()).toEqual({ linked: true, canRun: true });
    } finally {
      vi.useRealTimers();
    }
  });
});
