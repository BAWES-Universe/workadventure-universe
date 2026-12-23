// Runs on the computer: drives the browser that is on its screen, over its DevTools port. Usage: node browser.mjs <base64 json>
const args = JSON.parse(Buffer.from(process.argv[2], "base64").toString("utf8"));
const PORT = Number(process.env.CDP_PORT ?? 9222);

const pages = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
let page = pages.find((p) => p.type === "page");
if (!page) page = await (await fetch(`http://127.0.0.1:${PORT}/json/new`, { method: "PUT" })).json();
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("cannot reach the browser"));
});
let id = 0;
const waiting = new Map();
socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
};
const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
        waiting.set(++id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
        socket.send(JSON.stringify({ id, method, params }));
    });
const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
};
const settle = () => new Promise((r) => setTimeout(r, 1200));
const read = () => evaluate(`document.title + "\\n" + location.href + "\\n\\n" + (document.body?.innerText ?? "").slice(0, 15000)`);

try {
    if (args.action === "open") {
        await send("Page.navigate", { url: args.url });
        await settle();
        console.log(await read());
    } else if (args.action === "text") {
        console.log(await read());
    } else if (args.action === "click") {
        await evaluate(`document.querySelector(${JSON.stringify(args.selector)}).click()`);
        await settle();
        console.log(await read());
    } else if (args.action === "type") {
        await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(args.selector)}); el.focus(); el.value = ${JSON.stringify(args.text ?? "")};
            el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        console.log("typed");
    } else if (args.action === "look") {
        if (args.phone) await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await settle();
        const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 60 });
        if (args.phone) await send("Emulation.clearDeviceMetricsOverride");
        process.stdout.write(shot.data);
    } else {
        throw new Error(`unknown action ${args.action}`);
    }
    process.exit(0);
} catch (error) {
    console.error(error.message);
    process.exit(1);
}
