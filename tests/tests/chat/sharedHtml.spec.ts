import { createSocket } from "node:dgram";
import { expect, test } from "@playwright/test";
import { createSharedPageHost } from "../../../play/src/front/FileViewer/sharedHtml";

// Safari returns "" for the cookie of an opaque page instead of throwing: what matters is that the host's sentinel never shows
const exposes = (read: () => string) => {
  try {
    return read().includes("sentinel");
  } catch {
    return false;
  }
};

// A STUN request to this listener is how a page learns, and tells its sender, the viewer's address and when Run was pressed
const stunListener = async () => {
  const socket = createSocket("udp4");
  let packets = 0;
  socket.on("message", () => packets++);
  await new Promise<void>(resolve => { socket.bind(0, "127.0.0.1", resolve); });
  const waitForControl = async (visible: boolean) => {
    if (!visible) return;
    await expect.poll(() => packets).toBeGreaterThan(0);
  };
  // The observation window restarts on every datagram, so a late control retry
  // cannot be counted against the following operation.
  const quietCount = (ms: number) => new Promise<number>(resolve => {
    const finish = () => {
      socket.off("message", restart);
      resolve(packets);
    };
    const restart = () => timer.refresh();
    const timer = setTimeout(finish, ms);
    socket.on("message", restart);
  });
  const expectQuiet = async (visible: boolean, before: number) => {
    const after = await quietCount(1500);
    if (!visible) return;
    expect(after).toBe(before);
  };
  return { port: socket.address().port, waitForControl, quietCount, expectQuiet, close: () => socket.close() };
};

test("an interactive attachment stays outside the game, even on an authenticated page", async ({ page, context, browserName }) => {
  const stun = await stunListener();
  // Firefox does not send STUN to a loopback address (media.peerconnection.ice.loopback is off), so even the unsandboxed control cannot reach this
  // listener there and zero packets would prove nothing. The page's own `webrtc` check below still runs in every browser; the packet count only where the control holds.
  const stunVisible = browserName !== "firefox";
  const host = "https://play.example.invalid/fixture?private=sentinel#secret";
  const unexpected: string[] = [];
  const log: string[] = [];
  page.on("console", message => log.push(`${message.type()}: ${message.text()}`));
  page.on("pageerror", error => log.push(`pageerror: ${error.message}`));
  await context.route("**/*", async route => {
    if (route.request().url().startsWith(host.split("#")[0])) {
      await route.fulfill({ contentType: "text/html", body: '<body><iframe id="viewer"></iframe></body>' });
    } else {
      unexpected.push(route.request().resourceType());
      await route.abort();
    }
  });
  await page.goto(host);
  // Register the production guard before the chat listener, in the same order as IframeListener.init.
  await page.addScriptTag({
    content: `const shared = (${createSharedPageHost.toString()})();
      window.addEventListener("message", shared.isolateSharedPages, true);`,
  });
  await page.evaluate(() => {
    document.cookie = "account=sentinel; SameSite=Strict";
    localStorage.setItem("account", "sentinel");
    sessionStorage.setItem("account", "sentinel");
  });
  // The sentinel really is in the host's cookie jar in this browser, so a sandbox that shared it would show it
  expect(await page.evaluate(() => document.cookie)).toContain("account=sentinel");
  // The same check that is run inside the sandbox, run on the host: it must see the sentinel there, so it cannot pass for a sandbox that shared it
  expect(await page.evaluate(`(${exposes.toString()})(() => document.cookie)`)).toBe(true);
  await page.evaluate(() => {
    document.body.dataset.chat = "unchanged";
    window.addEventListener("message", event => {
      if (event.data?.type === "chat") document.body.dataset.chat = "changed";
    });
  });
  // Control: the same request from an unsandboxed page does reach the listener, so zero packets below means the sandbox stopped it
  await page.evaluate(`(async () => {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:127.0.0.1:${stun.port}" }] });
    pc.createDataChannel("control");
    await pc.setLocalDescription(await pc.createOffer());
    window.addEventListener("pagehide", () => pc.close());
    window.controlConnection = pc;
  })()`);
  await stun.waitForControl(stunVisible);
  // Stop the control's own retries, so only the sandboxed page can add to the count
  await page.evaluate(() => (window as unknown as { controlConnection: RTCPeerConnection }).controlConnection.close());
  const control = await stun.quietCount(500);
  // Exercise the production Svelte action, including its sandbox and the host message guard.
  const source = `<!doctype html><body><output></output>
  <script>
    const output = document.querySelector("output");
    const result = { errors: [] };
    // One check that throws (a browser may refuse a call by throwing, or may not) is a failed check with its reason, never a page that
    // writes nothing: every check is its own try, and the answer is written at once and again when the blocked request has settled.
    const check = (name, run) => { try { result[name] = run() } catch (error) { result[name] = false; result.errors.push(name + ": " + error) } };
    const write = () => { output.textContent = JSON.stringify(result) };
    const blocked = read => { try { read(); return false } catch { return true } };
    const exposes = ${exposes.toString()};
    check("cookie", () => !exposes(() => document.cookie));
    check("storage", () => blocked(() => localStorage.getItem("account")));
    check("session", () => blocked(() => sessionStorage.getItem("account")));
    check("parent", () => blocked(() => parent.document));
    check("game", () => blocked(() => top.document));
    check("signIn", () => blocked(() => top.localStorage.getItem("account")));
    check("privateUrl", () => !document.baseURI.includes("sentinel") && !document.referrer);
    check("topNavigation", () => blocked(() => top.location.href = "https://other.example.invalid/"));
    // Chromium answers null for a popup the sandbox forbids, Firefox throws InvalidAccessError: both mean no popup opened. A window is the failure.
    check("popup", () => { try { return !window.open("https://other.example.invalid/") } catch (error) { if (["InvalidAccessError", "SecurityError", "NotAllowedError"].includes(error.name)) return true; throw error } });
    check("opaque", () => self.origin === "null");
    check("standards", () => document.compatMode === "CSS1Compat");
    check("dnsHints", () => document.querySelector('meta[http-equiv="x-dns-prefetch-control"]')?.content === "off");
    check("webrtc", () => ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"].every(name => {
      const make = win => { try { const pc = new win[name]({ iceServers: [{ urls: "stun:127.0.0.1:${stun.port}" }] }); pc.createDataChannel("x"); pc.createOffer().then(o => pc.setLocalDescription(o)).catch(() => {}); return true } catch { return false } };
      // The page's own window, and a frame it makes for itself (about:blank is not stopped by frame-src)
      const frame = document.body.appendChild(document.createElement("iframe"));
      return !make(window) && !make(frame.contentWindow);
    }));
    result.fetch = false;
    write();
    try { top.postMessage({ type: "chat" }, "*") } catch (error) { result.errors.push("postMessage: " + error) }
    fetch("https://play.example.invalid/private", {credentials: "include"}).catch(() => {
      result.fetch = true;
      write();
    });
  </script>
  <img src="https://other.example.invalid/pixel" alt="">
  <form method="post" action="https://other.example.invalid/post"></form>
  <script>document.forms[0].submit()</script>`;
  await page.addScriptTag({
    content: `shared.runSharedPage(document.getElementById("viewer"), ${JSON.stringify(source)})`,
  });
  const output = page.frameLocator("#viewer").frameLocator("iframe").locator("output");
  // The page answers at once and again when its blocked request has settled. If it never does, the failure shows what the page said
  // and what the browser logged, instead of only an empty element.
  const answer = async () => {
    try { return JSON.parse((await output.innerText({ timeout: 1000 })) || "{}"); } catch { return {}; }
  };
  try {
    await expect.poll(async () => (await answer()).fetch, { timeout: 15000 }).toBe(true);
  } catch (error) {
    throw new Error(`${error}\nthe shared page's answer: ${JSON.stringify(await answer())}\nbrowser log: ${log.join(" | ")}`, { cause: error });
  }
  const { errors, ...answered } = await answer();
  expect(errors).toEqual([]);
  expect(answered).toEqual({
    cookie: true, storage: true, session: true, parent: true, game: true, signIn: true,
    privateUrl: true, topNavigation: true, popup: true, opaque: true, standards: true, dnsHints: true, webrtc: true, fetch: true,
  });
  // Give any STUN request the page made time to arrive: none did
  await stun.expectQuiet(stunVisible, control);
  stun.close();
  // A page can also try to navigate *itself*. The trusted shell's frame-src
  // must reject that navigation, even though the page's own CSP cannot do so.
  const shellBody = page.frameLocator("#viewer").locator("body");
  await shellBody.evaluate(body => {
    document.addEventListener("securitypolicyviolation", event => {
      if (event.effectiveDirective === "frame-src") body.dataset.blocked = "true";
    });
  });
  await output.evaluate(() => { location.href = "https://other.example.invalid/redirect"; });
  await expect(shellBody).toHaveAttribute("data-blocked", "true");
  await expect(page.locator("body")).toHaveAttribute("data-chat", "unchanged");
  await expect(page).toHaveURL(host);
  expect(context.pages()).toHaveLength(1);
  expect(unexpected).toEqual([]);
  // The guard must not swallow messages from the game's other sources.
  await page.evaluate(() => window.postMessage({ type: "chat" }, "*"));
  await expect(page.locator("body")).toHaveAttribute("data-chat", "changed");
});
