/** Checks the computer tools on the one test computer (no model, no spend). Run: TEST_COMPUTER_FILE=... npx tsx computer-smoke.ts <id> */
import assert from "node:assert";
import { randomBytes } from "node:crypto";
import { Agent37Computer, getFile, putFile, sha256 } from "./computer";

async function main() {
    const computer = new Agent37Computer(process.argv[2], process.env.AGENT37_API_KEY!);
    const bytes = randomBytes(3_000_000);
    let started = Date.now();
    assert.equal(await putFile(computer, `${computer.home}/.trial/smoke.bin`, bytes), sha256(bytes));
    console.log(`copied 3 MB in ${Date.now() - started} ms`);
    started = Date.now();
    assert.equal(sha256(await getFile(computer, `${computer.home}/.trial/smoke.bin`)), sha256(bytes));
    console.log(`read it back in ${Date.now() - started} ms (truncated output would fail here)`);
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 2000);
    started = Date.now();
    const stopped = await computer.exec("(sleep 6; touch ~/.trial/survived) & sleep 60", { signal: abort.signal });
    console.log(`stop took ${Date.now() - started - 2000} ms, stopped=${stopped.stopped}`);
    await new Promise((r) => setTimeout(r, 7000));
    console.log((await computer.exec("ls ~/.trial; rm ~/.trial/smoke.bin")).stdout);
}
void main();
