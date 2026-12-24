// Runs here, next to the test copy of Universe. Takes the calls the test computer made (tunnel-far.mjs) and carries them out:
// the model relay to the local bot server, the file store and the test websites. Nothing else can be reached through it.
//   node tunnel-near.mjs <test-computer.json> <secret file> <routes.json>   routes: {"8443":[["/files/","http://127.0.0.1:4100"],["/","http://127.0.0.1:3001"]], "7001":[["/","http://127.0.0.1:7001"]]}
import fs from 'node:fs';
const [, , computerFile, secretFile, routesFile] = process.argv;
const { id } = JSON.parse(fs.readFileSync(computerFile, 'utf8'));
const secret = fs.readFileSync(secretFile, 'utf8').trim();
const routes = JSON.parse(fs.readFileSync(routesFile, 'utf8'));
// While this file exists, the next file the computer fetches fails once (task 6)
const CUT = process.env.TEST_CUT_FILE;
const DROP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding']);
let base = null, madeAt = 0;
async function address() {
    if (base && Date.now() - madeAt < 40 * 60_000) return base;
    const answer = await fetch(`https://api.agent37.com/v1/instances/${id}/signed-url`, { method: 'POST', headers: { authorization: `Bearer ${process.env.AGENT37_API_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ port: 9700, ttl_seconds: 3600 }) });
    if (!answer.ok) throw new Error(`signed url ${answer.status}`);
    base = new URL((await answer.json()).url); madeAt = Date.now();
    return base;
}
async function far(path, init = {}) {
    const to = new URL((await address()).href);
    const [name, query] = path.split('?');
    to.pathname = name;
    for (const [key, value] of new URLSearchParams(query ?? '')) to.searchParams.set(key, value);
    return fetch(to, { ...init, headers: { ...(init.headers ?? {}), 'x-tunnel-secret': secret } });
}
async function push(callId, chunk, { end = false, status, headers } = {}) {
    for (let attempt = 0; ; attempt++) {
        const answer = await far(`/push?id=${callId}${end ? '&end=1' : ''}`, { signal: AbortSignal.timeout(60_000), method: 'POST', body: chunk, headers: status ? { 'x-status': String(status), 'x-headers': Buffer.from(JSON.stringify(headers)).toString('base64') } : {} }).catch(() => null);
        if (answer?.ok) return true;
        if (answer?.status === 410 || attempt >= 2) return false;
    }
}
async function carry(call) {
    const route = (routes[String(call.port)] ?? []).find(([prefix]) => call.path.startsWith(prefix));
    const started = Date.now();
    if (!route) return push(call.id, 'no route', { end: true, status: 502, headers: { 'content-type': 'text/plain' } });
    const headers = Object.fromEntries(Object.entries(call.headers).filter(([name]) => !DROP.has(name)));
    if (call.headers.host) headers['x-forwarded-host'] = call.headers.host;
    if (CUT && call.path.startsWith('/files/') && call.method === 'GET' && fs.existsSync(CUT)) {
        fs.rmSync(CUT);
        console.log(JSON.stringify({ at: new Date().toISOString(), path: call.path, failed_on_purpose: true }));
        return push(call.id, 'try again', { end: true, status: 502, headers: { 'content-type': 'text/plain' } });
    }
    const abort = new AbortController();
    try {
        const answer = await fetch(`${route[1]}${call.path}`, { method: call.method, headers, redirect: 'manual', signal: abort.signal, ...(call.body && !['GET', 'HEAD'].includes(call.method) ? { body: Buffer.from(call.body, 'base64') } : {}) });
        const kept = {};
        for (const [name, value] of answer.headers) if (!DROP.has(name)) kept[name] = value;
        const cookies = answer.headers.getSetCookie?.() ?? [];
        if (cookies.length) kept['set-cookie'] = cookies;
        let first = { status: answer.status, headers: kept };
        // What arrives while a piece is on its way goes with the next one
        let held = [], done = false, broken = false, wake = () => {};
        const reading = (async () => {
            for await (const part of answer.body ?? []) { held.push(Buffer.from(part)); wake(); }
        })().catch(() => { broken = true; }).finally(() => { done = true; wake(); });
        while (true) {
            if (!held.length && !done) await new Promise((resolve) => (wake = resolve));
            const chunk = Buffer.concat(held); held = [];
            const last = done && !held.length;
            for (let at = 0; at === 0 || at < chunk.length; at += 900_000) {
                const ok = await push(call.id, chunk.subarray(at, at + 900_000), { end: last && at + 900_000 >= chunk.length, ...first });
                first = {};
                if (!ok) { abort.abort(); return; }
            }
            if (last) break;
        }
        await reading;
        console.log(JSON.stringify({ at: new Date().toISOString(), port: call.port, method: call.method, path: call.path.split('?')[0], status: answer.status, ...(broken ? { cut: true } : {}), ms: Date.now() - started }));
    } catch (error) {
        await push(call.id, 'the test tunnel could not carry this call', { end: true, status: 502, headers: { 'content-type': 'text/plain' } });
        console.log(JSON.stringify({ at: new Date().toISOString(), port: call.port, path: call.path.split('?')[0], error: String(error).slice(0, 120) }));
    }
}
// A restart of the computer leaves the waiting calls hanging on a far end that is gone. So the far end is asked once a second who it is, and when it
// is a new one, every wait that began before it started is let go at once (40 s is the last resort)
const waits = new Set();
let start = null;
async function watch() {
    for (;;) {
        const now = await far('/up', { signal: AbortSignal.timeout(3_000) }).then((answer) => (answer.ok ? answer.json() : null)).catch(() => null);
        if (now?.start && now.start !== start) {
            if (start) console.log(JSON.stringify({ at: new Date().toISOString(), new_start_of_the_far_end: true, age: now.age }));
            start = now.start;
            for (const wait of waits) if (wait.began < Date.now() - now.age) wait.abort.abort(new Error('the far end is new'));
        }
        await new Promise((resolve) => setTimeout(resolve, 1000));
    }
}
async function pull() {
    for (;;) {
        const wait = { began: Date.now(), abort: new AbortController() };
        waits.add(wait);
        try {
            const answer = await far('/pull', { signal: AbortSignal.any([AbortSignal.timeout(40_000), wait.abort.signal]) });
            if (!answer.ok) throw new Error(`pull ${answer.status}`);
            const call = JSON.parse(await answer.text());
            if (call) {
                void far(`/took?id=${call.id}`, { method: 'POST', signal: AbortSignal.timeout(5_000) }).catch(() => null);
                void carry(call);
            }
        } catch (error) {
            console.error(new Date().toISOString(), String(error).slice(0, 160));
            await new Promise((resolve) => setTimeout(resolve, 500));
        } finally {
            waits.delete(wait);
        }
    }
}
process.on('unhandledRejection', (error) => console.error(new Date().toISOString(), 'unhandled', String(error).slice(0, 160)));
for (let n = 0; n < 6; n++) void pull();
void watch();
