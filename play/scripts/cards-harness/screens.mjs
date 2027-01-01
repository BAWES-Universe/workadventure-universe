import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { bundle } from "./components.mjs";

const require = createRequire(import.meta.url);
const out = resolve(process.env.OUTPUT_DIR || "component-screens");
mkdirSync(out, { recursive: true });
const cardBytes = (key) => readFileSync(new URL("./fixtures/" + key + ".webp", import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args: ["--disable-dev-shm-usage"] });
const fixture = (key) => "data:image/webp;base64," + cardBytes(key).toString("base64");
const fonts = [400, 600, 700]
    .map(
        (w) =>
            "@font-face{font-family:Inter;font-weight:" +
            w +
            ";src:url(data:font/woff2;base64," +
            readFileSync(require.resolve("@fontsource/inter/files/inter-latin-" + w + "-normal.woff2"), "base64") +
            ")}"
    )
    .join("");
const sky = (step, ar = false) => {
    const t = ["#ed8659", "#81cfdf", "#768adc", "#c0758c"][step],
        b = ["#ffd79a", "#cef4e0", "#e49fd6", "#fee5a0"][step],
        mountain = ["#b54c4b", "#3987a0", "#643d8f", "#995978"][step];
    return `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:${t}}svg{width:100%;height:100vh;display:block}</style><svg viewBox="0 0 740 444" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${t}"/><stop offset="1" stop-color="${b}"/></linearGradient>
 <g id="tree"><path d="M0 20L15-27L30 20H21L33 39H-3L9 20" fill="#152c45"/></g>
 <g id="balloon"><path d="M-10 31L-4 53H4L10 31" fill="none" stroke="#833747" stroke-width="2"/><path d="M-9 50H9L6 64H-6Z" fill="#4c2742"/><path d="M-12 33Q-64-24-23-45Q0-59 23-45Q64-24 12 33Z" fill="#ac3643"/><path d="M-5 33Q-41-40 0-53Q41-40 5 33Z" fill="#ffe7b1"/></g></defs>
 <rect width="740" height="444" fill="url(#sky)"/><circle cx="${535 - step * 66}" cy="224" r="105" fill="#fff2c9"/>
 <path d="M0 170L95 250L160 221L255 297L390 241L520 290L629 167L740 226V444H0" fill="${mountain}" opacity=".68"/>
 <path d="M0 280L80 254L200 326L303 302L416 335L580 240L665 291L740 224V444H0" fill="#603b59"/>
 <path d="M0 311Q110 390 306 365T740 290V444H0" fill="#263952"/>
 <path d="M0 400Q200 366 407 413T740 357V444H0" fill="#152c45"/>
 ${Array.from(
     { length: 17 },
     (_, i) =>
         '<use href="#tree" transform="translate(' +
         (10 + i * 46) +
         " " +
         (379 + Math.sin(i - 3) * 18) +
         ") scale(" +
         (i === 1 || i === 14 ? 1.5 : 0.8) +
         ')"/>'
 ).join("")}
 <use href="#balloon" transform="translate(${step ? 140 + step * 118 : 552} ${
        step ? 150 + Math.sin(step * 3) * 83 : 184
    }) scale(${step ? 1.2 : 1.45})"/>
 ${
     step === 0
         ? `<text x="58" y="150" font-family="DejaVu Sans" font-size="57" font-weight="bold" letter-spacing="-1.4" fill="#41263f">${
               ar ? "رحلة المنطاد" : "Sky Drift"
           }</text>
 <rect x="60" y="180" rx="23" width="150" height="46" fill="#41263f"/><text x="135" y="210" text-anchor="middle" font-size="21" font-family="DejaVu Sans" fill="#ffffff">${
     ar ? "ابدأ" : "Play"
 }</text>`
         : `<text x="40" y="56" font-family="DejaVu Sans" font-size="23" font-weight="bold" fill="#fff">◆ ${
               step * 125
           }</text>${Array.from(
               { length: 3 },
               (_, i) =>
                   '<circle cx="' +
                   (415 + i * 103) +
                   '" cy="' +
                   (165 + Math.sin(step + i) * 59) +
                   '" r="12" fill="#ffb517" stroke="#fff4a2" stroke-width="4" />'
           ).join("")}`
 }
 </svg>`;
};
const plain = (title, description, bg, accent, mode) =>
    `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:${bg};color:${accent};font:24px 'DejaVu Sans';padding:48px}h1{margin:0;font-size:48px}p{font-size:25px}svg{width:100%;height:190px;}</style><h1>${title}</h1><p>${description}</p><svg viewBox="0 0 620 160">${Array.from(
        { length: 12 },
        (_, i) =>
            mode
                ? '<circle cx="' +
                  (i * 50 + 30) +
                  '" cy="' +
                  (88 + Math.sin(i * 0.7) * 55) +
                  '" r="30" fill="' +
                  accent +
                  '" opacity="' +
                  (0.25 + i * 0.055) +
                  '"/>'
                : '<rect x="' +
                  (i * 51 + 5) +
                  '" y="' +
                  (20 + Math.sin(i * 0.8) * 19 + i * 3) +
                  '" width="34" rx="9" height="' +
                  (140 - Math.sin(i * 0.8) * 19 - i * 3) +
                  '" fill="' +
                  accent +
                  '" opacity="' +
                  (0.35 + i * 0.05) +
                  '"/>'
    ).join("")}</svg>`;
try {
    const renderer = await browser.newPage({ viewport: { width: 740, height: 444 } });
    async function render(html, size = "card") {
        await renderer.setViewportSize(size === "link" ? { width: 1200, height: 630 } : { width: 740, height: 444 });
        await renderer.setContent(html);
        return (
            "data:image/jpeg;base64," + (await renderer.screenshot({ type: "jpeg", quality: 92 })).toString("base64")
        );
    }
    for (const lang of ["en", "ar"]) {
        const ar = lang === "ar";
        const T = (en, a) => (ar ? a : en);
        const start = await render(sky(0, ar)),
            link = await render(sky(0, ar), "link"),
            moments = [];
        for (let i = 1; i <= 3; i++) moments.push(await render(sky(i, ar)));
        const tracker = await render(
            plain(
                T("Moving more", "خطواتي"),
                T("Total distance   ·   84 km", "المسافة الكلية   ·   ٨٤ كم"),
                "#e3e0fc",
                "#43269a",
                false
            )
        );
        const sound = await render(
            plain(T("A wave of colour", "موجة ألوان"), T("Study no. 04", "الدراسة ٠٤"), "#d8f4e6", "#0a6163", true)
        );
        const rows = [
            [
                "sky",
                T("Sky Drift", "رحلة المنطاد"),
                T("Catch the light above the valley.", "اجمع النجوم فوق الوادي."),
                "app",
                T("Sara", "سارة"),
                start,
            ],
            [
                "note",
                T("Desert camping list", "قائمة التخييم"),
                T("Pack for two nights outdoors.", "استعد لليلتين في البر."),
                "markdown",
                T("Hamad", "حمد"),
                fixture("note"),
            ],
            [
                "en",
                T("Winter menu", "قائمة الشتاء"),
                T("Three drinks for chilly days.", "ثلاثة مشروبات لأيام الشتاء."),
                "page",
                T("Noor", "نور"),
                fixture("en"),
            ],
            [
                "steps",
                T("Moving more", "خطواتي"),
                T("Track this month’s walks.", "تابع خطواتك هذا الشهر."),
                "app",
                T("Ali", "علي"),
                tracker,
            ],
            [
                "ar",
                T("Diwaniya night", "ليلة الديوانية"),
                T("An invitation for this week.", "دعوة هذا الأسبوع."),
                "page",
                T("Reem", "ريم"),
                fixture("ar"),
            ],
            [
                "drawing",
                T("A wave of colour", "موجة ألوان"),
                T("A study of rhythm in teal.", "دراسة إيقاع اللون الفيروزي."),
                "svg",
                T("Fahad", "فهد"),
                sound,
            ],
        ];
        const items = rows.map(([subjectId, title, line, artifactKind, makerName, card]) => ({
            kind: "artifact",
            title,
            line,
            subjectId,
            listingId: subjectId,
            artifactKind,
            makerName,
            brickName: "Brick",
            makerHandle: null,
            starred: false,
            version: 1,
            listedAt: new Date().toISOString(),
            pictures: { card, clip: null },
        }));
        const answers = Object.fromEntries(
            items.map(({ subjectId, title, line, pictures }) => [
                subjectId,
                { createdAt: new Date().toISOString(), picture: pictures.card, pictures, title, line },
            ])
        );
        Object.assign(answers.sky, {
            credit: T("By Sara with Brick", "من سارة مع Brick"),
            pictures: { card: start, choice: "auto", automatic: start, clip: null, link, moments },
        });
        const shelves = [
            ["new", "New", "الجديد"],
            ["games", "Games", "ألعاب"],
            ["learn", "Learn", "تعلم"],
            ["art", "Art", "فنون"],
            ["tools", "Tools", "أدوات"],
        ].map(([id, en, ar]) => ({ id, slug: id, label: { en, ar } }));
        const artifact = {
            artifact: {
                id: "sky",
                kind: "app",
                makerName: "Brick",
                owner: { name: T("Sara", "سارة") },
                nameOnLink: true,
                title: answers.sky.title,
                version: 1,
                openScope: "link",
                changeScope: "owner",
                chatKind: null,
                expiresAt: null,
                published: { version: 1, at: new Date().toISOString() },
            },
            version: {
                title: answers.sky.title,
                number: 1,
                sizeBytes: 10548,
                createdAt: new Date().toISOString(),
                url: "https://files.test/sky.html",
                urlLifeMs: 300000,
                urlHasMedia: false,
            },
            you: { owner: true, change: true, copy: true, manage: true },
        };
        for (const width of [390, 1440]) {
            const mobile = width < 500;
            const page = await browser.newPage({
                viewport: { width, height: mobile ? 844 : 960 },
                hasTouch: mobile,
                isMobile: mobile,
            });
            const errors = [];
            page.on("pageerror", (e) => {
                console.warn("page error", e.stack?.slice(0, 700));
                errors.push(e.message);
            });
            await page.route("**/*", (r) =>
                r.request().url() === "https://files.test/sky.html"
                    ? r.fulfill({
                          contentType: "text/html",
                          body: mobile ? sky(0, ar).replace("xMidYMid slice", "xMidYMin meet") : sky(0, ar),
                      })
                    : r.abort()
            );
            page.setDefaultTimeout(4500);
            for (const view of ["discover", "chat", "share"]) {
                const dest = (name) => out + "/" + name + "-" + lang + "-" + width + ".png";
                await page.goto("about:blank");
                const css = `${fonts}*{box-sizing:border-box}body{margin:0;color:#fff;background:#151322;font:14px Inter,"Noto Sans Arabic",sans-serif}h1,h2,h3,p{margin:0}button,input{font:inherit;color:inherit}button{border:0;background:none;padding:0}main{max-width:1220px;margin:auto}main.discover,main.chat{width:min(100%,600px);padding:${
                    mobile ? 15 : 32
                }px;min-height:100vh;background:#211d30}main.chat{width:min(100%,480px);display:flex;flex-direction:column;gap:20px}.bubble{width:min(100%,370px)}main.share{height:100vh;max-width:1440px;background:#201c30}header{margin-bottom:18px;font-size:19px;font-weight:700;display:flex;gap:12px;align-items:center}.badge{border-radius:12px;height:32px;width:32px;display:grid;place-items:center;background:#7760ee;font-weight:bold;color:white}`;
                await page.setContent(
                    '<!doctype html><html lang="' +
                        lang +
                        '" dir="' +
                        (ar ? "rtl" : "ltr") +
                        '"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"/><style>' +
                        css +
                        '</style><body><main class="' +
                        view +
                        '">' +
                        (view === "share"
                            ? ""
                            : "<header>" +
                              (view === "discover" ? T("Discover", "استكشف") : '<span class="badge">B</span>Brick') +
                              "</header>") +
                        "</main></body></html>"
                );
                await page.evaluate(
                    (data) => {
                        Object.assign(window, data);
                        window.save = (id, edit, locale) => {
                            window.edit = { id, ...edit, locale };
                            return window.answers[id];
                        };
                    },
                    { view, items, answers, shelves, artifact }
                );
                await page.addScriptTag({ content: bundle.outputFiles[0].text });
                try {
                    if (view === "discover") {
                        await page.getByTestId("discoverAllNew").click();
                        await page.locator('[data-testid="discoverCard"]').nth(5).waitFor();
                    }
                    if (view === "chat") await page.locator(".artifact-card img").nth(1).waitFor();
                    if (view === "share") {
                        await page.getByTestId("artifactShare").click();
                        await page.locator(".share-picture img").waitFor();
                        await page.getByTestId("shareLibrary").waitFor();
                    }
                    await page.evaluate(() => document.fonts.ready);
                    await page.waitForTimeout(210);
                    await page.screenshot({ path: dest(view) });
                    console.log(
                        "shot",
                        view,
                        lang,
                        width,
                        await page.evaluate(() => [
                            document.querySelectorAll("img").length,
                            document.documentElement.scrollWidth,
                        ])
                    );
                    if (view === "share") {
                        await page.locator(".share-picture .change").first().click();
                        await page.waitForTimeout(180);
                        // The picker is what shows: its pictures are on screen, and every other row of the panel is put away
                        const seen = await page.evaluate(() => ({
                            tiles: [...document.querySelectorAll(".share-picture .tile")].filter(
                                (e) => e.offsetHeight > 0
                            ).length,
                            others: [...document.querySelectorAll(".share-panel > *")]
                                .filter((e) => e.offsetHeight > 0 && !e.matches(".share-picture"))
                                .map((e) => e.dataset.testid || e.className),
                        }));
                        if (!seen.tiles) throw Error("the picture picker is not visible");
                        if (seen.others.length) throw Error("unrelated controls visible " + seen.others.join(", "));
                        await page.locator(".tile").nth(2).click();
                        await page.screenshot({ path: dest("picker") });
                        await page.getByTestId("savePicture").click();
                        const saved = await page.evaluate(() => window.edit);
                        if (saved?.choice !== "moment2" || saved.locale !== lang)
                            throw Error("unexpected edit " + JSON.stringify(saved));
                        console.log("save", saved);
                    }
                } catch (e) {
                    console.error(
                        view,
                        e.message.slice(0, 440),
                        await page.evaluate(() => document.body.innerText.slice(0, 600))
                    );
                    await page.screenshot({ path: dest(view + "-error") });
                    throw e;
                }
            }
            await page.close();
            if (errors.length) throw Error(errors.join("\n"));
        }
    }
} finally {
    await browser.close();
}
