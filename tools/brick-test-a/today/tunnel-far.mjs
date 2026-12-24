// Runs ON the test computer. Test plumbing only: this container takes no calls from outside, so the computer's calls to the
// test copy of Universe (the model relay, the file store, the test websites) are picked up here and carried out by tunnel-near.mjs.
// https on 127.0.0.1:8443 (and any port in PLAIN_PORTS as http) -> a queue -> the near end, over the control port.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import { randomUUID, timingSafeEqual } from 'node:crypto';

const DIR = process.argv[2];
const START = randomUUID(); // tells the near end that this is a new start, so that it stops waiting on the old one
const SECRET = fs.readFileSync(`${DIR}/secret`, 'utf8').trim();
const CONTROL_PORT = Number(process.env.CONTROL_PORT || 9700);
const plainPorts = (process.env.PLAIN_PORTS || '').split(',').filter(Boolean).map(Number);
const waiting = []; // calls no near end has taken yet
const pulls = []; // near ends waiting for a call
const open = new Map(); // id -> response to the caller on this computer

function hand() {
    while (waiting.length && pulls.length) {
        const pull = pulls.shift();
        if (pull.destroyed || pull.writableEnded) continue;
        pull.end(JSON.stringify(waiting.shift()));
    }
}
function readAll(req) {
    return new Promise((resolve, reject) => {
        const parts = [];
        req.on('data', (part) => parts.push(part));
        req.on('end', () => resolve(Buffer.concat(parts)));
        req.on('error', reject);
    });
}
const intake = (port) => async (req, res) => {
    const body = await readAll(req).catch(() => null);
    if (!body) return;
    const id = randomUUID();
    open.set(id, res);
    const call = { id, port, method: req.method, path: req.url, headers: req.headers, body: body.toString('base64') };
    res.on('close', () => {
        open.delete(id);
        const at = waiting.indexOf(call);
        if (at >= 0) waiting.splice(at, 1);
    });
    waiting.push(call);
    hand();
};
const same = (given) => {
    const a = Buffer.from(String(given ?? ''));
    const b = Buffer.from(SECRET);
    return a.length === b.length && timingSafeEqual(a, b);
};
http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!same(req.headers['x-tunnel-secret'])) return res.writeHead(403).end();
    if (url.pathname === '/pull') {
        pulls.push(res);
        res.on('close', () => { const at = pulls.indexOf(res); if (at >= 0) pulls.splice(at, 1); });
        setTimeout(() => { if (!res.writableEnded) res.end('null'); }, 25_000);
        return hand();
    }
    if (url.pathname === '/push') {
        // ?id=&end=1, the first one carries x-status and x-headers
        const chunk = await readAll(req).catch(() => null);
        const out = open.get(url.searchParams.get('id'));
        if (!out || !chunk) return res.writeHead(410).end();
        if (!out.headersSent) out.writeHead(Number(req.headers['x-status'] || 502), JSON.parse(Buffer.from(String(req.headers['x-headers'] || 'e30='), 'base64').toString()));
        if (chunk.length) out.write(chunk);
        if (url.searchParams.get('end')) out.end();
        return res.writeHead(200).end('ok');
    }
    if (url.pathname === '/up') return res.end(START);
    res.writeHead(404).end();
}).listen(CONTROL_PORT, '0.0.0.0');
https.createServer({ key: fs.readFileSync(`${DIR}/key.pem`), cert: fs.readFileSync(`${DIR}/cert.pem`) }, intake(8443)).listen(8443, '127.0.0.1');
for (const port of plainPorts) http.createServer(intake(port)).listen(port, '127.0.0.1');
