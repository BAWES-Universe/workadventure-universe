import { expect, test } from "@playwright/test";
import { createSharedPageHost } from "../../../play/src/front/FileViewer/sharedHtml";

// Safari returns "" for the cookie of an opaque page instead of throwing: what matters is that the host's sentinel never shows
const exposes = (read: () => unknown) => {
  try {
    return String(read()).includes("sentinel");
  } catch {
    return false;
  }
};

test("an interactive attachment stays outside the game, even on an authenticated page", async ({ page, context }) => {
  const host = "https://play.example.invalid/fixture?private=sentinel#secret";
  const unexpected: string[] = [];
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
  // Exercise the production Svelte action, including its sandbox and the host message guard.
  const source = `<!doctype html><body><output></output>
  <script>
    const blocked = read => { try { read(); return false } catch { return true } };
    const exposes = ${exposes.toString()};
    const result = {
      cookie: !exposes(() => document.cookie),
      storage: blocked(() => localStorage.getItem("account")),
      session: blocked(() => sessionStorage.getItem("account")),
      parent: blocked(() => parent.document),
      game: blocked(() => top.document),
      signIn: blocked(() => top.localStorage.getItem("account")),
      privateUrl: !document.baseURI.includes("sentinel") && !document.referrer,
      topNavigation: blocked(() => top.location.href = "https://other.example.invalid/"),
      popup: !window.open("https://other.example.invalid/"),
      opaque: self.origin === "null",
    };
    top.postMessage({ type: "chat" }, "*");
    fetch("https://play.example.invalid/private", {credentials: "include"}).catch(() => {
      result.fetch = true;
      document.querySelector("output").textContent = JSON.stringify(result);
    });
  </script>
  <img src="https://other.example.invalid/pixel" alt="">
  <form method="post" action="https://other.example.invalid/post"></form>
  <script>document.forms[0].submit()</script>`;
  await page.addScriptTag({
    content: `shared.runSharedPage(document.getElementById("viewer"), ${JSON.stringify(source)})`,
  });
  const output = page.frameLocator("#viewer").frameLocator("iframe").locator("output");
  await expect(output).not.toBeEmpty();
  expect(JSON.parse(await output.innerText())).toEqual({
    cookie: true, storage: true, session: true, parent: true, game: true, signIn: true,
    privateUrl: true, topNavigation: true, popup: true, opaque: true, fetch: true,
  });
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
