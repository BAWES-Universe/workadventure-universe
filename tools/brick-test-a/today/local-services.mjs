// Test plumbing next to the test copy of Universe:
//   127.0.0.1:4200  the AI service all of today's calls go to: passes them to Agent37's router with the test computer's OWN key
//                   (read fresh when it changes; the limit on that computer is the spending limit) and writes down tokens, cost and time.
//   127.0.0.1:4100  the file store: takes a chat file, gives a lasting link.
//   127.0.0.1:8443  the test copy's outside address as seen from here (https), the same routes the test computer gets.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const { id, template } = JSON.parse(fs.readFileSync(process.env.TEST_COMPUTER_FILE, 'utf8'));
if (template !== 'universe-brick-testa') throw new Error('Not the test computer');
const KEEP = process.env.TUNNEL_KEEP; const STORE = process.env.TEST_FILE_STORE; const LOG = process.env.AI_CALL_LOG;
fs.mkdirSync(STORE, { recursive: true });
const readAll = async (req) => { const parts = []; for await (const part of req) parts.push(part); return Buffer.concat(parts); };
let token = null;
async function freshToken() {
    const answer = await fetch(`https://sandbox.agent37.app/v1/instances/${id}/exec`, { method: 'POST', headers: { 'x-agent37-key': process.env.AGENT37_API_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ command: 'printenv AGENT37_MANAGED_TOKEN' }) });
    token = (await answer.json()).stdout.trim();
    return token;
}
http.createServer(async (req, res) => {
    const body = await readAll(req);
    const began = Date.now();
    const send = async (key) => fetch(`https://api.agent37.com/llm${req.url}`, { method: req.method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(body.length ? { body } : {}) });
    try {
        let answer = await send(token ?? (await freshToken()));
        // The key changes with every restart of the computer, and is readable again only when it is up: test plumbing, so no way pays for it
        for (let i = 0; answer.status === 401 && i < 80; i++) {
            const old = token;
            await freshToken().catch(() => {});
            if (!token || token === old) { token ||= old; await new Promise((go) => setTimeout(go, 3000)); }
            answer = await send(token);
        }
        res.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
        let tail = '', first = null;
        for await (const part of answer.body ?? []) { first ??= Date.now() - began; res.write(part); tail = (tail + Buffer.from(part).toString()).slice(-6000); }
        res.end();
        if (body.length) {
            let ask = {}; try { ask = JSON.parse(body); } catch { /* not JSON */ }
            const usage = /"usage"\s*:\s*(\{(?:[^{}]|\{[^{}]*\})*\})/g; let found, last = null; while ((found = usage.exec(tail))) last = found[1];
            fs.appendFileSync(LOG, JSON.stringify({ at: new Date(began).toISOString(), model: ask.model, status: answer.status, stream: !!ask.stream, first_ms: first, ms: Date.now() - began, usage: last ? JSON.parse(last) : null, who: req.headers['x-test-who'] ?? null }) + '\n');
        }
    } catch (error) {
        fs.appendFileSync(LOG, JSON.stringify({ at: new Date(began).toISOString(), error: String(error).slice(0, 200) }) + '\n');
        if (!res.headersSent) res.writeHead(502); res.end();
    }
}).listen(4200, '127.0.0.1');
const TYPES = { '.mp3': 'audio/mpeg', '.html': 'text/html', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.zip': 'application/zip', '.pdf': 'application/pdf' };
http.createServer(async (req, res) => {
    const at = new URL(req.url, 'http://x').pathname;
    if (req.method === 'POST' && at === '/files/upload-file') {
        if (req.headers['x-bot-service-token'] !== process.env.BOT_SERVICE_TOKEN) return res.writeHead(403).end();
        const form = await new Response(await readAll(req), { headers: { 'content-type': req.headers['content-type'] } }).formData();
        const file = [...form.values()].find((value) => typeof value === 'object');
        const name = `${randomUUID()}${path.extname(file.name).toLowerCase().slice(0, 16)}`;
        fs.writeFileSync(path.join(STORE, name), Buffer.from(await file.arrayBuffer()));
        const location = `${process.env.UPLOADER_URL}/upload-file/${name}`;
        fs.appendFileSync(path.join(STORE, 'names.jsonl'), JSON.stringify({ at: new Date().toISOString(), name, was: file.name, bytes: file.size }) + '\n');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify([{ name: file.name, id: name, location, lastingLocation: location, size: file.size, type: file.type }]));
    }
    const wanted = /^\/files\/upload-file\/([0-9a-f-]{36}(?:\.[a-z0-9]{1,16})?)$/.exec(at)?.[1];
    if (wanted && fs.existsSync(path.join(STORE, wanted))) {
        const data = fs.readFileSync(path.join(STORE, wanted));
        res.writeHead(200, { 'content-type': TYPES[path.extname(wanted)] ?? 'application/octet-stream', 'content-length': data.length });
        return res.end(req.method === 'HEAD' ? undefined : data);
    }
    res.writeHead(404).end();
}).listen(4100, '127.0.0.1');
https.createServer({ key: fs.readFileSync(`${KEEP}/key.pem`), cert: fs.readFileSync(`${KEEP}/cert.pem`) }, (req, res) => {
    const port = req.url.startsWith('/files/') ? 4100 : 3001;
    const on = http.request({ host: '127.0.0.1', port, path: req.url, method: req.method, headers: req.headers }, (answer) => { res.writeHead(answer.statusCode, answer.headers); answer.pipe(res); });
    on.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(on);
}).listen(8443, process.env.LOCAL_PUBLIC_ADDRESS ?? '127.0.0.1');
