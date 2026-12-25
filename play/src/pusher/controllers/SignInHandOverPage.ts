import { scriptValue } from "./GitHubHandOverPage";

/**
 * The page an app's sign-in comes back to when the person still has to finish it: it takes what came back out of the address
 * and asks which pages of ours are open (this site only: the window that opened this one, and a same-site channel for when
 * the app's sign-in page cut that link). It gathers who answers for a moment and gives it to one signed-in page, the one that
 * started a sign-in first; one that could not use it says so and the next is asked. This window shows how it ended. While none answers it keeps asking, so reloading the Universe page is enough.
 */
export function signInHandOverPage(back: { state: string; code: string } | { sessionUri: string }): string {
    const state = "state" in back ? back.state : "";
    const code = "code" in back ? back.code : "";
    const sessionUri = "sessionUri" in back ? back.sessionUri : "";
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="referrer" content="no-referrer" />
  <title>Sign in</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      background: #0e0e10; color: #e0e0e0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      display: flex; align-items: center; justify-content: center;
      min-height: 100vh; text-align: center; padding: 2rem;
    }
    p { font-size: 1rem; color: #9ca3af; max-width: 420px; }
  </style>
</head>
<body>
  <p id="sign-in-message">Finishing your sign-in…</p>
  <script>
    // Inside a function: a top-level variable named like a window property would be that property itself
    (function () {
      var state = ${scriptValue(state)};
      var code = ${scriptValue(code)};
      var sessionUri = ${scriptValue(sessionUri)};
      try { history.replaceState(null, "", location.pathname); } catch (e) { /* nothing to tidy */ }
      var line = document.getElementById("sign-in-message");
      var startAgain = "Your sign-in was not finished. Close this window and start it again.";
      if (!sessionUri && (!state || !code)) {
        line.textContent = startAgain;
        return;
      }
      var id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      var chosen = null, done = false, channel = null, giveUp = null, picking = null, offers = [], tried = {}, turn = null;
      var reload = "Your sign-in is not finished yet. Reload your Universe page and it finishes. Keep this window open. If you did not start this, close this window.";
      function ask() {
        if (done || chosen) return;
        var waiting = { type: "universe-sign-in-waiting", id: id };
        try { if (channel) channel.postMessage(waiting); } catch (e) { /* the opening window is the way back */ }
        try { if (window.opener) window.opener.postMessage(waiting, location.origin); } catch (e) { /* it is gone */ }
      }
      function pick() {
        picking = null;
        if (done || chosen) return;
        offers.sort(function (a, b) { return b.rank - a.rank; });
        var best = offers[0];
        offers = [];
        if (!best) return;
        chosen = best.page;
        var mine = turn = { got: false };
        // A page takes it only within a few seconds, so one that answers later cannot send it after another has
        var until = Date.now() + 5000;
        best.reply(sessionUri
          ? { type: "universe-sign-in-return", id: id, page: chosen, sessionUri: sessionUri, until: until }
          : { type: "universe-sign-in-return", id: id, page: chosen, state: state, code: code, until: until });
        // A page that never said it got it closed or reloaded first: nothing was sent, so the next one is asked
        function passOn() {
          if (done || turn !== mine || mine.got) return;
          clearTimeout(giveUp);
          turn = null;
          chosen = null;
          line.textContent = reload;
          ask();
        }
        // Looked at once more a moment later: after the computer slept, this timer can run before its answer is read
        setTimeout(function () { setTimeout(passOn, 1000); }, 10000);
        // A page that went silent after that may have used what came back, so it is not sent again: the app's page shows how it ended
        giveUp = setTimeout(function () {
          if (done || turn !== mine) return;
          done = true;
          clearInterval(asking);
          window.close();
          setTimeout(function () { line.textContent = "Close this window."; }, 500);
        }, 60000);
      }
      function hear(answer, reply, fromOpener) {
        if (done || !answer) return;
        if (answer.type === "universe-sign-in-page-ready") { ask(); return; }
        if (answer.id !== id) return;
        if (answer.type === "universe-sign-in-here" && !chosen && !tried[answer.page]) {
          offers.push({ page: answer.page, rank: (answer.started ? 2 : 0) + (fromOpener ? 1 : 0), reply: reply });
          // The others get a moment to answer: the page that started the sign-in goes first
          if (!picking) picking = setTimeout(pick, 1000);
        } else if (answer.type === "universe-sign-in-got" && answer.page === chosen) {
          turn.got = true;
          // A page is on it: what was said while waiting no longer holds
          line.textContent = "Finishing your sign-in…";
        } else if (answer.type === "universe-sign-in-finished" && answer.page === chosen) {
          clearTimeout(giveUp);
          turn.got = true;
          if (!answer.ok && answer.again) {
            // Asked again shortly: it may have signed in since, or reached a server that was still being replaced
            var refused = chosen;
            tried[refused] = true;
            setTimeout(function () { delete tried[refused]; }, 10000);
            chosen = null;
            line.textContent = "Your sign-in is not finished yet. Reload the Universe page you started it from and it finishes. Keep this window open. If you did not start this, close this window.";
            ask();
            return;
          }
          done = true;
          location.replace("/oauth-popup-callback.html?" + (answer.ok ? "oauth=success" : "oauth=error&message=" + encodeURIComponent(startAgain)));
        }
      }
      addEventListener("message", function (event) {
        if (event.origin !== location.origin) return;
        hear(event.data, function (message) { event.source.postMessage(message, location.origin); }, !!window.opener && event.source === window.opener);
      });
      try {
        channel = new BroadcastChannel("universe-sign-in");
        channel.onmessage = function (event) { hear(event.data, function (message) { channel.postMessage(message); }); };
      } catch (e) { /* no channel: the opening window is the way back */ }
      ask();
      var asking = setInterval(ask, 2000);
      setTimeout(function () {
        if (!done && !chosen) line.textContent = reload;
      }, 6000);
      // What came back lasts only minutes
      setTimeout(function () {
        if (done) return;
        done = true;
        clearInterval(asking);
        line.textContent = startAgain;
      }, 600000);
    })();
  </script>
</body></html>`;
}
