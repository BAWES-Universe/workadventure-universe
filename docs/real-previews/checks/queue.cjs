// Run from the Orbit checkout with the binary installed alongside this script. No existing database is used.
const cp = require("node:child_process"),
  { once } = require("node:events"),
  fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { Client } = require("pg");
const get = require("node:module").createRequire(path.resolve("package.json"));
const workers = new Set();
if (process.argv[2] === "worker") {
  get("tsx/cjs");
  const queue = get("./lib/preview-queue.ts"),
    { prisma } = get("./lib/db.ts");
  process.on("message", async ({ id, method, args }) => {
    try {
      let result;
      if (method === "ready")
        result = {
          pid: process.pid,
          connection: (
            await prisma.$queryRawUnsafe("SELECT pg_backend_pid() AS pid")
          )[0].pid,
        };
      else if (method === "enqueuePreview")
        result = await queue.enqueuePreview(prisma, ...args);
      else if (method === "tryStill") {
        const [service, job] = args;
        if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(service))
          throw Error("Local fixture only");
        const { renderStill } = get("./lib/version-previews.ts");
        const files = { get: () => Promise.resolve("<h1>Winter picnic</h1>") };
        const sample = {
          row: { id: job.target, fileKey: "sample.html", pictures: {} },
          kind: "page",
          title: "Willow Quay",
          artifact: null,
        };
        try {
          const attempt = await renderStill(
            service,
            sample,
            job.tries > 1,
            files
          );
          result = attempt
            ? { card: attempt.made.card.length, link: attempt.made.link.length }
            : null;
        } catch (error) {
          if (!String(error).includes("503")) throw error;
          result = null;
        }
        await queue.finishPreview(job, Boolean(result));
      } else result = await queue[method](...args);
      process.send({ id, result });
    } catch (error) {
      process.send({ id, error: String(error.stack) });
    }
  });
} else
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
let serial = 0;
async function worker(url) {
  const child = cp.fork(__filename, ["worker"], {
    env: { PATH: process.env.PATH, DATABASE_URL: url, NODE_ENV: "test" },
  });
  workers.add(child);
  const call = (method, ...args) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        reject(Error("timeout " + method));
      }, 25000);
      const receive = (answer) => {
        if (answer.id !== id) return;
        clearTimeout(timer);
        child.off("message", receive);
        if (answer.error) reject(Error(answer.error));
        else resolve(answer.result);
      };
      child.on("message", receive);
      child.send({ id, method, args });
    });
  const stop = async () => {
    const exit = once(child, "exit");
    child.kill("SIGKILL");
    await exit;
    workers.delete(child);
  };
  return { call, stop, ready: await call("ready") };
}
async function main() {
  const dir = fs.mkdtempSync("/tmp/orbit-queue-"),
    data = dir + "/data",
    bin = path.join(
      __dirname,
      "node_modules/@embedded-postgres/linux-x64/native/bin"
    );
  const sql = fs.readFileSync(
    "prisma/migrations/20261230210000_version_previews/migration.sql",
    "utf8"
  );
  const run = (name, ...args) =>
    cp.execFileSync(path.join(bin, name), args, { encoding: "utf8" });
  const server = require("node:net").createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const random = require("node:crypto").randomUUID();
  fs.writeFileSync(dir + "/pass", random + "\n", { mode: 0o600 });
  const url =
    "postgresql://postgres:" + random + "@127.0.0.1:" + port + "/postgres";
  const client = new Client({ connectionString: url });
  let up = false;
  try {
    run(
      "initdb",
      "-D",
      data,
      "-U",
      "postgres",
      "-A",
      "scram-sha-256",
      "--pwfile=" + dir + "/pass",
      "--locale=C",
      "-E",
      "UTF8",
      "--no-sync"
    );
    run(
      "pg_ctl",
      "-D",
      data,
      "-l",
      dir + "/log",
      "-o",
      "-p " + port + " -h 127.0.0.1 -c unix_socket_directories='' -c fsync=off",
      "-w",
      "start"
    );
    up = true;
    await client.connect();
    const db = async (sql, params) => (await client.query(sql, params)).rows;
    console.log(
      "PostgreSQL",
      (await db("SHOW server_version"))[0].server_version,
      "temporary loopback port only"
    );
    await db(`CREATE TABLE artifacts(id text PRIMARY KEY,owner_id text,expires_at timestamp);
      CREATE TABLE artifact_versions(id text PRIMARY KEY,artifact_id text,file_key text,created_at timestamp DEFAULT now());
      CREATE TABLE library_item_versions(id text PRIMARY KEY,item_id text,file_key text,added_by_id text,created_at timestamp DEFAULT now());
      CREATE TABLE artifact_retired_files(key text PRIMARY KEY);
      INSERT INTO artifacts VALUES ('a','one',null),('b','two',null),('c','three',null),('d','four',null);
      INSERT INTO artifact_versions SELECT 'old'||n,'a','file'||n,now()-n*interval '1 hour' FROM generate_series(1,200) n;`);
    await db(sql);
    const [a, b] = await Promise.all([worker(url), worker(url)]);
    assert.notEqual(a.ready.pid, b.ready.pid);
    assert.notEqual(a.ready.connection, b.ready.connection);
    console.log("Workers", a.ready, b.ready);
    await Promise.all([a.call("backfillPreviews"), b.call("backfillPreviews")]);
    assert.equal(
      (await db("SELECT count(*)::int AS n FROM preview_jobs"))[0].n,
      200
    );
    await db(
      "INSERT INTO artifact_versions(id,artifact_id,file_key) VALUES('fresh','b','fresh-file')"
    );
    const both = await Promise.all([
      a.call("claimPreview", "still"),
      b.call("claimPreview", "still"),
    ]);
    assert.deepEqual(both.map((row) => row.target).sort(), ["fresh", "old1"]);
    assert.equal(await b.call("claimPreview", "still"), null);
    console.log(
      "PASS concurrent backfill, two slots, fresh save over 200 older versions, newest old first"
    );
    await a.call("enqueuePreview", {
      target: "same-owner",
      kind: "clip",
      owner: "one",
    });
    assert.equal(await b.call("claimPreview", "clip"), null);
    await b.call("enqueuePreview", {
      target: "third",
      kind: "clip",
      owner: "three",
    });
    await b.call("enqueuePreview", {
      target: "fourth",
      kind: "clip",
      owner: "four",
    });
    const clips = (
      await Promise.all([
        a.call("claimPreview", "clip"),
        b.call("claimPreview", "clip"),
      ])
    ).filter(Boolean);
    assert.equal(clips.length, 1);
    console.log("PASS owner exclusion across kinds and one concurrent clip");
    const idx = both.findIndex((job) => job.target === "fresh"),
      stale = both[idx],
      remaining = [a, b][1 - idx];
    await [a, b][idx].stop();
    const replacement = await worker(url);
    assert.equal(await replacement.call("claimPreview", "still"), null);
    await db(
      "UPDATE preview_jobs SET lease_until=now()-interval '1 second' WHERE target='fresh'"
    );
    const resumed = await replacement.call("claimPreview", "still");
    assert.equal(resumed.target, "fresh");
    assert.equal(resumed.tries, 2);
    assert.notEqual(resumed.lease, stale.lease);
    await remaining.call("finishPreview", stale, true);
    assert.equal(
      (await db("SELECT state FROM preview_jobs WHERE target='fresh'"))[0]
        .state,
      "running"
    );
    await replacement.call("finishPreview", resumed, false);
    assert.equal(
      (await db("SELECT state FROM preview_jobs WHERE target='fresh'"))[0]
        .state,
      "rest"
    );
    console.log(
      "PASS killed claiming process, started replacement, forced lease expiry, stale completion ignored, failed retry rests"
    );
    const old = both[1 - idx];
    await db(
      'UPDATE artifact_versions SET pictures=\'{"card":"old-card","link":"old-link"}\' WHERE id=\'old1\''
    );
    await db("DELETE FROM artifact_versions WHERE id='old1'");
    await remaining.call("finishPreview", old, true);
    assert.equal(
      (await db("SELECT * FROM preview_jobs WHERE target='old1'")).length,
      0
    );
    assert.equal((await db("SELECT * FROM artifact_retired_files")).length, 2);
    console.log(
      "PASS delete during lease, no stale completion and two retired files"
    );
    await replacement.call("finishPreview", clips[0], true);
    await replacement.call("enqueuePreview", {
      target: "file-preview:waiting",
      kind: "still",
      owner: "four",
      priority: 100,
    });
    const global = await remaining.call("claimPreview", "still");
    assert.equal(global.target, "old2");
    const reserved = await replacement.call(
      "claimPreview",
      "still",
      "file-preview:waiting"
    );
    assert.equal(reserved.target, "file-preview:waiting");
    assert.equal(
      await remaining.call("claimPreview", "office", "file-preview:waiting"),
      null
    );
    await replacement.call("finishPreview", reserved, true);
    await replacement.call("enqueuePreview", {
      target: "file-preview:office",
      kind: "office",
      owner: "four",
    });
    const office = await remaining.call(
      "claimPreview",
      "office",
      "file-preview:office"
    );
    assert.equal(office.target, "file-preview:office");
    console.log(
      "PASS dedicated still and office reservation claims cannot be consumed by background jobs"
    );
    if (process.env.CHECK_RETRY === "1") {
      const sharp = get("sharp");
      const raw = await sharp(
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="740" height="444"><rect width="740" height="444" fill="white"/><rect width="370" height="444" fill="green"/></svg>'
        )
      )
        .png()
        .toBuffer();
      let calls = 0;
      const service = require("node:http").createServer((req, res) => {
        req.resume();
        ++calls;
        res.writeHead(calls === 1 ? 503 : 200, {
          "Content-Type": "image/png",
          Connection: "close",
        });
        res.end(calls === 1 ? "" : raw);
      });
      service.listen(0, "127.0.0.1");
      await once(service, "listening");
      try {
        const endpoint = "http://127.0.0.1:" + service.address().port;
        await db(
          "INSERT INTO artifact_versions(id,artifact_id,file_key) VALUES('recovery','b','recover-file')"
        );
        const first = await remaining.call("claimPreview", "still");
        assert.equal(first.target, "recovery");
        assert.equal(await remaining.call("tryStill", endpoint, first), null);
        assert.equal(
          (
            await db("SELECT state FROM preview_jobs WHERE target='recovery'")
          )[0].state,
          "waiting"
        );
        await new Promise((resolve) => setTimeout(resolve, 1700));
        const second = await replacement.call("claimPreview", "still");
        assert.equal(second.target, "recovery");
        assert.equal(second.tries, 2);
        const images = await replacement.call("tryStill", endpoint, second);
        assert(images.card > 0 && images.link > 0);
        assert.equal(
          (
            await db("SELECT state FROM preview_jobs WHERE target='recovery'")
          )[0].state,
          "done"
        );
        assert.equal(calls, 3);
        console.log(
          "PASS HTTP fixture 503 then recovery in a different worker, card and link byte lengths",
          images
        );
      } finally {
        service.close();
      }
    }
  } finally {
    for (const child of workers) child.kill("SIGKILL");
    await client.end().catch(() => {});
    if (up) run("pg_ctl", "-D", data, "-m", "fast", "-w", "stop");
    if (!up && fs.existsSync(dir + "/log"))
      console.error(fs.readFileSync(dir + "/log", "utf8"));
    fs.rmSync(dir, { recursive: true, force: true });
    console.log("Temporary database removed");
  }
}
