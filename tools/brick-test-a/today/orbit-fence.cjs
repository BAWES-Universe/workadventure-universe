// Test plumbing, loaded into the test copy of Orbit with NODE_OPTIONS=--require. Orbit's own code is untouched.
// Orbit runs a real Agent37 account: it lists every computer, makes and deletes them, and closes a computer's AI budget. Here it may
// only see and touch the ONE test computer, may never make, delete or re-image one, and is told the budget is closed (the test's AI limit
// lives on that budget; Orbit's own way to a model does not use it).
const fs = require('node:fs');
const { id: ID, template } = JSON.parse(fs.readFileSync(process.env.TEST_COMPUTER_FILE, 'utf8'));
if (template !== 'universe-brick-testa' || !ID) throw new Error('Not the test computer');
const LOG = process.env.ORBIT_FENCE_LOG;
const brick = () => { try { return fs.readFileSync(process.env.TEST_BRICK_FILE, 'utf8').trim(); } catch { return 'none'; } };
const real = globalThis.fetch;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const note = (line) => { if (LOG) fs.appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`); };
const mine = (instance) => ({ ...instance, metadata: { ...(instance.metadata ?? {}), creation_id: `brick:${brick()}` } });
globalThis.fetch = async function fenced(input, init) {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = String(init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    if (!/(^|\.)agent37\.(com|app)$/.test(url.hostname)) return real(input, init);
    // A slow wake, when a run asks for one: the computer answers nothing until then
    const silent = () => { try { return Number(fs.readFileSync(process.env.TEST_SILENT_FILE, 'utf8')) - Date.now(); } catch { return 0; } };
    const quiet = async () => { while (silent() > 0) { if (init?.signal?.aborted) throw init.signal.reason; await new Promise((resolve) => setTimeout(resolve, 250)); } };
    const refuse = (why) => { note(`REFUSED ${method} ${url.hostname}${url.pathname} (${why})`); return json(403, { error: { code: 'test_fence', message: why } }); };
    if (url.hostname === `${ID}.agent37.app`) { await quiet(); note(`${method} instance ${url.pathname}`); return real(input, init); }
    if (url.hostname === 'sandbox.agent37.app') {
        if (url.pathname !== `/v1/instances/${ID}/exec`) return refuse('not the test computer');
        const began = Date.now();
        await quiet();
        const answer = await real(input, init);
        note(`exec ${answer.status} ${Date.now() - began}ms`);
        return answer;
    }
    if (url.hostname !== 'api.agent37.com') return refuse('not an address the test uses');
    if (method === 'GET' && url.pathname === '/v1/instances') {
        const answer = await real(input, init);
        if (!answer.ok) return answer;
        const list = await answer.json();
        return json(200, { data: (list.data ?? []).filter((one) => one.id === ID).map(mine) });
    }
    if (method === 'GET' && (url.pathname === '/v1/billing' || url.pathname === '/v1/usage')) return real(input, init);
    const own = new RegExp(`^/v1/instances/${ID}(/[a-z-]+)?$`).exec(url.pathname);
    if (!own) return refuse('not the test computer');
    const what = own[1] ?? '';
    note(`${method} ${what || '/'}`);
    if (what === '/budget') return json(200, { monthly_cap_micros: 0, monthly_remaining_micros: 0, credit_remaining_micros: 0 });
    if (method === 'GET' && what === '') { const answer = await real(input, init); return answer.ok ? json(200, mine(await answer.json())) : answer; }
    if (method === 'POST' && ['/start', '/sleep', '/stop', '/signed-url'].includes(what)) { if (what === '/start') await quiet(); return real(input, init); }
    if (method === 'PATCH' && what === '' ) return real(input, init);
    return refuse('the test never makes, deletes or re-images a computer');
};
