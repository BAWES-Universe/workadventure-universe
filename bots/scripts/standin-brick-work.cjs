// From the Orbit checkout, after installing both projects and generating the Orbit client:
// node --import tsx /path/to/game/bots/scripts/standin-brick-work.cjs
// Optional argument: absolute path to the Game bots directory when running this file elsewhere.
// Run as its own process. Only the disposable database and local HTTP fixture may open sockets.
// No browser, live identities, services, model keys or external Apps are used.
'use strict';
const path = require('node:path');
const { createRequire } = require('node:module');
const orbit = createRequire(path.resolve(process.cwd(), 'package.json'));
const game = createRequire(path.resolve(process.argv[2] || path.join(__dirname, '..'), 'package.json'));
const net = require('node:net');
const connectSocket = net.Socket.prototype.connect;
const ports = new Set();
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0] : args;
  const { host, port } = typeof first[0] === 'object' ? first[0] : { port: first[0], host: first[1] };
  if (host !== '127.0.0.1' || !ports.has(Number(port))) throw new Error('Only this run’s loopback sockets are permitted.');
  return connectSocket.apply(this, args);
};
(async () => {
  delete process.env.CREDIT_BOOKS_PG;
  delete process.env.DATABASE_URL;
  process.env.NO_PROXY = '127.0.0.1';
  process.env.no_proxy = '127.0.0.1';
  const harness = orbit('./__tests__/helpers/credit-books-db.ts');
  const db = await harness.startTestDatabase();
  if (db.kind !== 'pglite' || new URL(db.url).hostname !== '127.0.0.1') throw new Error('Expected in-memory PostgreSQL');
  ports.add(Number(new URL(db.url).port));

  try {
    const conn = await harness.connect(db);
    try {
      globalThis.prisma = conn.prisma;
      process.env.DATABASE_URL = db.url;
      const assert = require('node:assert/strict'),
        http = require('node:http'),
        { randomUUID } = require('node:crypto');
      assert.equal(new URL(process.env.DATABASE_URL).hostname, '127.0.0.1');
      process.env.BOT_SERVICE_TOKEN = 'synthetic-service-only';
      const { NextRequest } = orbit('next/server');
      const { prisma } = orbit('./lib/db.ts');
      assert.equal(prisma, conn.prisma);
      const { POST: workPOST } = orbit('./app/api/bricks/work-cards/route.ts');
      const { POST: usagePOST } = orbit('./app/api/bots/ai-usage/route.ts');
      const { GET: settingsGET } = orbit('./app/api/bots/[id]/brick-items/settings/route.ts');
      const { readWorkRecord } = orbit('./lib/brick-work-cards.ts');
      const { runTaskTool, taskToolDefinitions } = game('./ai/BrickTasks.ts');
      const { AdminApiService } = game('./server/AdminApiService.ts');
      const { AIService } = game('./ai/AIService.ts');
      const { createBrickWorkService } = game('./server/BrickWorkService.ts');
      const { priceMetadata } = game('./ai/pricing/ledger.ts');
      const ownerId = randomUUID(),
        fromId = randomUUID(),
        toId = randomUUID(),
        userId = 'owner-local',
        matrixUserId = '@test:example.test',
        roomId = '!start:example.test';
      const fromRoute = { provider: 'key-design', account: ownerId, model: 'design', source: 'own-key' };
      const toRoute = { provider: 'key-build', account: ownerId, model: 'build', source: 'own-key' };
      const events = [],
        usage = [],
        failures = [];
      let base;
      const server = http.createServer(async (req, res) => {
        try {
          const parts = [];
          for await (const chunk of req) parts.push(chunk);
          const body = Buffer.concat(parts).toString();
          const input = body ? JSON.parse(body) : {};
          const request = new NextRequest(base + req.url, { method: req.method, headers: req.headers, ...(body ? { body } : {}) });
          let out;
          if (req.url === '/api/bricks/work-cards') out = await workPOST(request);
          else if (req.url === '/api/bots/ai-usage') {
            usage.push(input);
            out = await usagePOST(request);
          } else if (req.url.startsWith('/api/bots/' + fromId + '/brick-items/settings?'))
            out = await settingsGET(request, { params: Promise.resolve({ id: fromId }) });
          else throw new Error('Unexpected endpoint ' + req.url);
          const name = input.op
            ? [input.op, input.action].filter(Boolean).join('/')
            : input.runId
            ? 'usage/' + input.eventId
            : 'owner-settings';
          events.push(name + ':' + out.status);
          res.writeHead(out.status, { 'content-type': 'application/json' });
          res.end(await out.text());
        } catch (e) {
          failures.push(e);
          console.error(e);
          res.writeHead(500);
          res.end();
        }
      });
      async function main() {
        await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        ports.add(server.address().port);
        base = 'http://127.0.0.1:' + server.address().port;
        const admin = new AdminApiService(base, 'synthetic-admin');
        await prisma.user.create({ data: { id: ownerId, uuid: userId, matrixChatId: matrixUserId } });
        for (const x of [fromRoute, toRoute])
          await prisma.botsAiProvider.create({
            data: { ownerId, providerId: x.provider, name: x.model, type: 'demo', model: x.model, enabled: true },
          });
        for (const [id, name, route] of [
          [fromId, 'Mock Brick', fromRoute],
          [toId, 'Build Brick', toRoute],
        ])
          await prisma.bot.create({ data: { id, ownerId, name, aiProviderRef: route.provider, aiModel: route.model } });
        let calls = 0,
          actualFile = null,
          modelRuns = 0;
        const kept = [];
        const dm = {
          // As the real one: once for each request, however often the outcome is offered
          keepSaid: async (from, owner, userId, text, line) => {
            if (!line.unless() && !kept.some((k) => k[4] === line.work)) kept.push([from, owner, userId, text, line.work]);
          },
          watchForgets: () => ({ happened: () => false, done: () => {} }),
          getBotConfig: async (id) => {
            const row = await prisma.bot.findUniqueOrThrow({ where: { id } });
            return { ...row, brick: { deleted: !!row.deletedAt } };
          },
        };
        const origin = 'Ask Build Brick: Read the attached design and tell me its heading.';
        const ask = origin.split(': ')[1];
        const files = [
          { id: 'file-a', name: 'design.txt', text: 'The heading is Iris.' },
          { id: 'file-b', name: 'unselected.txt', text: 'Do not forward.' },
        ];
        const ai = Object.create(AIService.prototype);
        ai.adminApiService = admin;
        ai.resolveProvider = async (providerId, id) => {
          assert.equal(id, toId);
          assert.equal(providerId, toRoute.provider);
          const chosen = await prisma.botsAiProvider.findUniqueOrThrow({ where: { providerId } });
          assert.equal(chosen.ownerId, ownerId);
          assert.equal(chosen.model, toRoute.model);
          return { resting: false, source: 'own-key', keyOwnerId: chosen.ownerId, config: { providerId, model: chosen.model, type: 'demo' } };
        };
        ai.meteredStream = async function* (ledger, provider, system, user, config, tools, signal, _, rounds) {
          try {
            calls++;
            assert.equal(provider, toRoute.provider);
            assert.deepEqual(JSON.parse(user), {
              request: ask,
              files: [{ id: files[0].id, name: files[0].name }],
              previousAppSteps: [],
            });
            assert.deepEqual(tools.map((t) => t.function.name).sort(), ['answer_work', 'read_work_file']);
            let call;
            if (calls === 1) call = { id: 'file', name: 'read_work_file', arguments: JSON.stringify({ id: 'file-a' }) };
            else {
              actualFile = JSON.parse(rounds.steps[0].results[0].content).text;
              assert.equal(actualFile, files[0].text);
              call = { id: 'answer', name: 'answer_work', arguments: JSON.stringify({ answer: actualFile }) };
            }
            const metadata = { promptTokens: 8, completionTokens: 4, tokensUsed: 12 };
            ledger.add(priceMetadata(config, metadata, new Date()));
            yield { content: '', toolCalls: [call], done: true, metadata };
          } catch (e) {
            failures.push(e);
            console.error(e);
            throw e;
          }
        };
        const service = {
          runBrickTask: async (input) => {
            modelRuns++;
            return AIService.prototype.runBrickTask.call(ai, input);
          },
          appToolsOf: async (id) => {
            assert.equal(id, toId);
            return { tools: [], servers: new Map() };
          },
          gate: {
            decide: async () => {
              throw new Error('unexpected App call');
            },
          },
        };
        const destinations = [],
          messages = new Map();
        const bridge = {
          roomToSpeakIn: async () => {
            throw new Error('unexpected DM lookup');
          },
          onChatCleared: () => {},
          speakInDirectChat: async (from, owner, text, txn, extra) => {
            destinations.push({ from, owner, text, txn, ...extra });
            if (!messages.has(txn)) messages.set(txn, { from, owner, text, ...extra });
            // First response lost after send. A Matrix replay must carry exactly the same transaction id.
            return destinations.length === 1 ? { ok: false, reason: 'lost-receipt' } : { ok: true, eventId: '$answer' };
          },
        };
        const { client, runner } = createBrickWorkService(
          base,
          service,
          dm,
          bridge,
          {
            propose: async () => {
              throw Error('unexpected proposal');
            },
          },
          (n) => 'Unexpected: ' + n.reason
        );
        const work = {
          source: 'owner-dm',
          fromId,
          userId,
          roomId,
          eventId: '$start',
          instruction: origin,
          files,
          route: fromRoute,
          client,
        };
        const context = { botId: fromId, userId, work, admin };
        assert.equal(taskToolDefinitions(work).filter((t) => t.function.name === 'brick_work_ask').length, 1);
        const start = () => runTaskTool('brick_work_ask', { name: 'Build Brick', ask, file_ids: ['file-a'] }, context);
        const [one, two] = await Promise.all([start(), start()]);
        assert.equal(one.status, 'queued', JSON.stringify(one));
        assert.deepEqual(one, two);
        const id = one.id;
        const listed = await runTaskTool('brick_work_list', {}, context);
        assert.equal(listed.cards.length, 1);
        assert.equal(listed.cards[0].id, id);
        const row = () => prisma.brickWorkCard.findUniqueOrThrow({ where: { id } });
        const other = createBrickWorkService(base, service, dm, bridge, {}, (n) => 'unexpected');
        await Promise.all([runner.tick(), other.runner.tick()]);
        await Promise.all([runner.idle(), other.runner.idle()]);
        assert.deepEqual(failures, []);
        assert.equal((await row()).status, 'answered');
        assert.equal(calls, 2);
        assert.equal(modelRuns, 1);
        assert.equal(usage.length, 2);
        const record = await readWorkRecord(ownerId, id);
        assert.deepEqual(record.fromRoute, fromRoute);
        assert.deepEqual(record.toRoute, toRoute);
        assert.equal(record.answer, files[0].text);
        assert.equal(record.ask, ask);
        assert.equal(await readWorkRecord(randomUUID(), id), null);
        assert.equal(await prisma.brickWorkCard.count(), 1);
        assert.equal((await runTaskTool('brick_work_list', {}, context)).cards.length, 0);
        if (destinations.length === 0) await runner.tick();
        // An outcome is handed over beside the poll, so the poll is not the end of it
        await runner.idle();
        assert.equal(destinations.length, 1);
        assert.equal((await row()).deliveredAt, null);
        await prisma.brickWorkCard.update({ where: { id }, data: { leaseUntil: new Date(0) } });
        await other.runner.tick();
        await runner.tick();
        await Promise.all([runner.idle(), other.runner.idle()]);
        assert.equal(destinations.length, 2);
        assert.deepEqual(destinations[0], destinations[1]);
        assert.equal(messages.size, 1);
        assert.deepEqual(messages.get('brick-work:' + id), { from: fromId, owner: matrixUserId, room: roomId, work: id, text: files[0].text });
        // Kept in the asking Brick's memory of that chat once, under its request
        assert.deepEqual(kept, [[fromId, matrixUserId, userId, files[0].text, id]]);
        assert.equal((await row()).deliveredEventId, '$answer');
        assert.equal((await start()).status, 'answered');
        await runner.tick();
        await runner.idle();
        assert.equal(calls, 2);
        assert.equal(destinations.length, 2);
        for (const item of usage.slice()) {
          assert.equal(item.runId, 'work:' + id);
          assert.equal(item.botId, toId);
          const replay = await usagePOST(
            new NextRequest(base + '/api/bots/ai-usage', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + process.env.BOT_SERVICE_TOKEN },
              body: JSON.stringify(item),
            })
          );
          assert.equal(replay.status, 200);
        }
        assert.equal(await prisma.botsAiUsage.count(), 2);
        assert.equal(await prisma.meterEvent.count(), 2);
        const dbRows = await prisma.botsAiUsage.findMany();
        assert.ok(
          dbRows.every(
            (r) =>
              r.botId === toId &&
              r.brickRunId === id &&
              r.keyOwnerId === ownerId &&
              r.talkedPersonId === ownerId &&
              r.providerId === toRoute.provider
          )
        );
        assert.deepEqual(failures, []);
        console.log(
          JSON.stringify(
            {
              status: 'PASS',
              migrated: 'PGlite, local in-memory',
              duplicateAsk: 'one job',
              competingWorkers: 2,
              modelRuns,
              standInRounds: calls,
              selectedFiles: 1,
              read: actualFile,
              duplicateUsageReplays: 2,
              usageRows: dbRows.length,
              meterEvents: 2,
              verifiedBothRoutes: true,
              visitorDenied: true,
              sendAttempts: destinations.length,
              stableTransaction: true,
              distinctMessages: messages.size,
              startingDMOnly: true,
              helperSends: destinations.filter((d) => d.from === toId).length,
              acceptedReceipt: '$answer',
              afterReplyOpenCards: 0,
              events,
            },
            null,
            2
          )
        );
      }
      try {
        await main();
      } catch (e) {
        console.error(events);
        throw e;
      } finally {
        server.close();
      }
    } catch (error) {
      console.error(error);
      throw error;
    } finally {
      await conn.close();
    }
  } finally {
    await db.stop();
  }
})().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
