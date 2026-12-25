// Run from play/ after npm run typesafe-i18n and installing Playwright Chromium:
// node scripts/brick-did-layout.mjs [chromium-executable]
// Real layout is essential here. jsdom gives every row a height of zero.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { sveltePreprocess } from "svelte-preprocess";
import Icons from "unplugin-icons/vite";
import { build } from "vite";

// Keep the page, its header, typography, shared styles, translator and parser in the bundle.
// Replace the network and unrelated game stores so the fixture needs no sign-in or server.
const input = resolve("mount-history.js");
const shell = resolve("history-stores.js");
const { output } = await build({
    configFile: false,
    publicDir: false,
    logLevel: "error",
    resolve: { alias: { "@wa-icons": resolve("src/front/Components/Icons.ts") } },
    plugins: [
        {
            name: "history-fixture",
            enforce: "pre",
            resolveId(id) {
                if (id === input) return input;
                if (
                    /\/(BotApiService|BrickChat|BrickLookPicture|ChatLinkKind|openChatLinkHere|ErrorStore|MapEditorStore|MobileLayoutStore)$/.test(
                        id
                    )
                )
                    return shell;
            },
            load(id) {
                if (id === shell)
                    return `
                        import { writable } from "svelte/store";
                        export const mobileLayoutStore = writable(matchMedia("(pointer:coarse)").matches);
                        export const mapEditorVisibilityStore = writable(false);
                        export const warningMessageStore = {};
                        export const openChatLinkHere = () => undefined;
                        export const classifyChatLink = () => ({ kind: "web" });
                        export const showInBrickChat = async () => true;
                        export const brickPicture = () => writable(undefined);
                        export const botApiService = {
                            getBrickDid: async () => ({ runs: window.runs }),
                            getAllBrickItems: async () => ({ items: window.items }),
                            onIdentityChange: () => () => undefined,
                        };
                    `;
                if (id === input)
                    return `
                        import "./src/front/style/index.scss";
                        import { loadLocale } from "./src/i18n/i18n-util.sync";
                        import { setLocale } from "./src/i18n/i18n-svelte";
                        import DidPage from "./src/front/Chat/Bricks/BrickDidPage.svelte";
                        import GoalsPage from "./src/front/Chat/Bricks/GoalsPage.svelte";
                        loadLocale(document.documentElement.lang);
                        setLocale(document.documentElement.lang);
                        const target = document.querySelector("main");
                        if (window.items) new GoalsPage({ target, props: { onBack() {}, onOpen() {} } });
                        else new DidPage({ target, props: { botId: "demo", name: "Brick", onBack() {} } });
                    `;
            },
        },
        svelte({ preprocess: sveltePreprocess() }),
        Icons({ compiler: "svelte" }),
    ],
    build: {
        write: false,
        minify: false,
        cssCodeSplit: false,
        assetsInlineLimit: Number.MAX_SAFE_INTEGER,
        rollupOptions: { input, output: { format: "iife", inlineDynamicImports: true } },
    },
});

// The golden value is zero text collisions, independent of font rasterization and system date.
async function collisions(rows) {
    return rows.evaluateAll((nodes) => {
        const boxes = nodes.map((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getBoundingClientRect();
        });
        return boxes.filter((box, i) => i > 0 && boxes[i - 1].bottom > box.top).length;
    });
}

// A row's two-line clamp keeps painted text inside the row; a range still measures what is cut away, so measure the boxes.
async function overlaps(rows) {
    return rows.evaluateAll((nodes) => {
        const boxes = nodes.map((node) => node.getBoundingClientRect());
        return boxes.filter((box, i) => i > 0 && boxes[i - 1].bottom > box.top + 0.5).length;
    });
}

const browser = await chromium.launch({ executablePath: process.argv[2] });
const results = {};
try {
    for (const locale of ["en-US", "ar-SA"]) {
        for (const width of [390, 1280]) {
            const rtl = locale === "ar-SA";
            const page = await browser.newPage({ viewport: { width, height: 800 } });
            let pageError;
            page.on("pageerror", (error) => {
                pageError = error;
            });
            // Desktop opens in the chat column (Stores/ChatStore.ts). Phone uses the viewport.
            await page.setContent(`<!doctype html><html lang="${locale}" dir="${rtl ? "rtl" : "ltr"}">
                <main class="u-surface-flat" style="height:100vh;width:${
                    width === 390 ? "100%" : "335px"
                }"></main></html>`);
            await page.evaluate((ar) => {
                window.runs = Array.from({ length: 12 }, (_, index) => ({
                    runId: String(index),
                    kind: "schedule",
                    title: index === 1 ? "x".repeat(100) : undefined,
                    state: "done",
                    dueAt: "2026-12-18T08:00:00Z",
                    words: (ar ? "راجع ملخّص اليوم. " : "Review the daily summary. ").repeat(6),
                    result:
                        (ar ? "اكتمل التدقيق في البيانات. " : "The data review is complete. ").repeat(12) +
                        "x".repeat(100),
                }));
            }, rtl);
            await page.addStyleTag({ content: output.find((file) => file.fileName.endsWith(".css")).source });
            await page.addScriptTag({ content: output.find((file) => file.type === "chunk").code });
            await page.evaluate(() => document.fonts.ready);
            const rows = page.getByTestId("brickDidRun");
            if (pageError) throw pageError;
            assert.equal(await rows.count(), 12);
            const key = `${locale} ${width}`;
            results[key] = await overlaps(rows);
            const fits = (locator) => locator.evaluate((node) => node.scrollWidth <= node.clientWidth);
            assert.ok(await fits(rows.first().locator("xpath=..")));
            // No row's words spill out of the row
            assert.ok(
                await rows.evaluateAll((nodes) => nodes.every((node) => node.scrollHeight <= node.clientHeight + 1))
            );
            await rows.nth(1).click();
            const report = page.getByTestId("brickDidReport");
            assert.ok((await report.innerText()).includes("x".repeat(100)));
            assert.ok(await fits(report));
            await page.getByRole("button", { name: rtl ? "العودة إلى القائمة" : "Back to the list" }).click();
            assert.ok(await rows.first().isVisible());
            await page.close();
        }
    }
    // Goals and tasks is the same column of rows: long words must not draw over the row below
    for (const width of [390, 1280]) {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        let pageError;
        page.on("pageerror", (error) => {
            pageError = error;
        });
        await page.setContent(`<!doctype html><html lang="en-US" dir="ltr">
            <main class="u-surface-flat" style="height:100vh;width:${
                width === 390 ? "100%" : "335px"
            }"></main></html>`);
        await page.evaluate(() => {
            window.items = Array.from({ length: 12 }, (_, index) => ({
                id: String(index),
                brickId: "demo",
                kind: "goal",
                state: "on",
                cadence: { type: "none" },
                words: "Review the daily summary and tell me what changed. ".repeat(4),
            }));
        });
        await page.addStyleTag({ content: output.find((file) => file.fileName.endsWith(".css")).source });
        await page.addScriptTag({ content: output.find((file) => file.type === "chunk").code });
        await page.evaluate(() => document.fonts.ready);
        const rows = page.getByTestId("goalsPageRow");
        await rows.first().waitFor();
        if (pageError) throw pageError;
        if (pageError) throw pageError;
        assert.equal(await rows.count(), 12);
        results[`goals ${width}`] = await collisions(rows);
        await page.close();
    }
} finally {
    await browser.close();
}
console.log(results);
assert.deepEqual(Object.values(results), [0, 0, 0, 0, 0, 0]);
