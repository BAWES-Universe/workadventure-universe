// Run from the Orbit repo: npx tsx <this file>. A made-up person with a Brick that has its computer switched on, in the throwaway database.
import { writeFileSync } from "node:fs";
import { prisma } from "@/lib/db";
import { createBrick } from "@/lib/brick-create";
import { saveMeterSettings } from "@/lib/meter";
import { giveComputer } from "@/lib/computer";
import { sessionStore } from "@/lib/session-store";
import { encryptApiKey } from "@/lib/encryption";
import { imageContext } from "@/lib/agent37/image";

(async () => {
    if (!/127\.0\.0\.1.*orbit_test/.test(process.env.DATABASE_URL ?? "")) throw new Error("only the throwaway database");
    const uuid = process.argv[2] ?? "sara-test";
    const user = await prisma.user.upsert({ where: { uuid }, create: { uuid, email: `${uuid}@example.test`, name: "Sara", matrixChatId: `@${uuid}:test-a.internal` }, update: {} });
    await prisma.botsAiProvider.upsert({
        where: { providerId: "deepseek" },
        create: { providerId: "deepseek", name: "DeepSeek", type: "openai", enabled: true, isDefault: true, tested: true, endpoint: "http://127.0.0.1:4200/v1", apiKeyEncrypted: encryptApiKey("local-test-key"), model: "deepseek/deepseek-v4.1-flash-1214", temperature: 0.3, maxTokens: 32000, supportsStreaming: true, supportsVision: true, settings: {} },
        update: { apiKeyEncrypted: encryptApiKey("local-test-key") },
    });
    // Room enough that no money rule of Universe ends a run: the test computer's own AI limit is the hard stop
    await saveMeterSettings({ memberAllowanceMicros: 100_000_000, poolCeilingMicros: 1_000_000_000, reserveMicros: 0, storageMicrosPerGbMonth: 0, atOnceMember: 100, atOnceAll: 100, renewMinutes: 10 } as never, "admin");
    const value = { hash: imageContext().hash, state: "ready", buildId: "test", revision: 1, startedAt: new Date().toISOString(), failures: 0, error: null };
    await prisma.appSetting.upsert({ where: { key: "computer-image" }, create: { key: "computer-image", value }, update: { value } });
    // The computer belongs to one Brick at a time: the Bricks of earlier runs let go of it
    await prisma.computerJob.updateMany({ where: { status: { in: ["queued", "running", "waiting"] } }, data: { status: "stopped", endedBy: "person", endedAt: new Date() } });
    await prisma.brickComputer.deleteMany({});
    const brick = await createBrick({ ownerId: user.id, name: "Brick" });
    writeFileSync(process.env.TEST_BRICK_FILE!, brick.id);
    const given = await giveComputer(brick.id, user.id);
    // The person's sign-in, for the buttons on the computer's panel
    const { sessionId } = await sessionStore.createSession({ userId: user.id, uuid: user.uuid, email: user.email, name: user.name, tags: [] });
    writeFileSync(process.env.TEST_SESSION_FILE!, sessionId, { mode: 0o600 });
    console.log(JSON.stringify({ brick: brick.id, given: given.ok, image: value.hash }));
    await prisma.$disconnect();
    process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });
