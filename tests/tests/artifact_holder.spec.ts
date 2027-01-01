import { readFileSync } from 'fs';
import path from 'path';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { artifactHolderDocument, HOLDER_SANDBOX } from '../../play/src/front/Artifacts/artifactHolder';

// The holder page of an artifact's frame, in a real browser. Nothing of the stack is needed: every address below is
// answered by the test itself.

const GAME = 'https://game.artifact.test';
const ADDRESS = 'https://orbit.artifact.test/af/pass/1/index.html';

/** What Orbit sends a private page with (`pagePolicy` in its lib/artifact-pass.ts): only the game and Orbit may frame it. */
const PRIVATE_PAGE_POLICY = [
    'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors 'self' ${GAME}`,
].join('; ');

/** A page that asks its window for something, shows the answer, and reloads itself once when tapped. */
const PAGE = `<!doctype html><p id="said">Opened</p><button onclick="location.reload()">Again</button><script>
addEventListener("message", function (event) {
    if (event.source === parent && event.data.universe === "app-result") {
        document.getElementById("said").textContent = "Answered " + event.data.status;
    }
});
parent.postMessage({ universe: "use-app", app: "shop", request: "r1", session: "s1" }, "*");
</script>`;

const OTHER = 'https://other.artifact.test';

/** The policy of the game's own page, which the holder (a `srcdoc` frame) inherits: read from the page itself. */
const GAME_POLICY = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(
    readFileSync(path.join(__dirname, '../../play/index.html'), 'utf8')
)?.[1];

async function openInHolder(page: Page, body = PAGE) {
    await page.route(`${GAME}/**`, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta http-equiv="Content-Security-Policy" content="${GAME_POLICY}"><title>Game</title><script>
window.heard = [];
addEventListener("message", function (event) {
    var frame = document.getElementById("holder");
    if (!frame || event.source !== frame.contentWindow) return;
    window.heard.push(event.data);
    if (event.data.universe === "use-app") event.source.postMessage({ universe: "app-result", status: "paid", request: "r1" }, "*");
});
</script><body></body>`,
        })
    );
    await page.route('https://orbit.artifact.test/**', (route) =>
        route.fulfill({
            contentType: 'text/html',
            headers: { 'Content-Security-Policy': PRIVATE_PAGE_POLICY },
            body,
        })
    );
    await page.goto(`${GAME}/`);
    await page.evaluate(
        ({ holder, sandbox }) => {
            const frame = document.createElement('iframe');
            frame.id = 'holder';
            frame.title = 'Menu by Omar';
            frame.setAttribute('sandbox', sandbox);
            frame.srcdoc = holder;
            document.body.appendChild(frame);
        },
        { holder: artifactHolderDocument(ADDRESS), sandbox: HOLDER_SANDBOX }
    );
    return page.frameLocator('#holder');
}

test.describe('Artifact holder page', () => {
    test('opens a private page, passes its messages both ways, and keeps it open when it reloads', async ({ page }) => {
        const holder = await openInHolder(page);
        const artifact = holder.frameLocator('#page');

        await expect(artifact.getByText('Answered paid')).toBeVisible();
        await expect(holder.locator('#page')).toHaveAttribute('title', 'Menu by Omar');

        await artifact.getByRole('button', { name: 'Again' }).click();
        await expect
            .poll(() => page.evaluate(() => (window as unknown as { heard: unknown[] }).heard))
            .toContain('universe-artifact-reloaded');
        await expect(artifact.getByText('Answered paid')).toBeVisible();
    });

    const heard = (page: Page) => page.evaluate(() => (window as unknown as { heard: unknown[] }).heard);
    const left = (to: string) => ({ universe: 'universe-artifact-left', to });

    const nothing = () => Promise.resolve();
    const tapGo = (holder: FrameLocator) => holder.frameLocator('#page').getByRole('link', { name: 'Go' }).click();
    for (const [how, body, act] of [
        ['its script', `<script>setTimeout(() => (location.href = '${OTHER}/next'), 100)</script>`, nothing],
        ['a refresh tag', `<meta http-equiv="refresh" content="0;url=${OTHER}/next">`, nothing],
        ['a link that opens in place', `<a href="${OTHER}/next">Go</a>`, tapGo],
    ] as const) {
        test(`stays when ${how} points to another website, and says which`, async ({ page }) => {
            let asked = 0;
            await page.context().route(`${OTHER}/**`, (route) => {
                asked++;
                return route.fulfill({ contentType: 'text/html', body: 'Another website' });
            });
            await act(await openInHolder(page, body));

            await expect.poll(() => heard(page)).toContainEqual(expect.objectContaining(left(OTHER)));
            expect(asked).toBe(0);
        });
    }

    // The patterns make_artifact and change_artifact recommend must work inside the actual two frames.
    test('keeps a drag outside the handle and accepts a tap instead', async ({ page }) => {
        const holder = await openInHolder(
            page,
            `<button type="button" style="touch-action: none">Move</button>
             <button type="button" style="margin-left: 60px">Place</button><output>0</output>
             <script>
             const [handle, target] = document.querySelectorAll('button');
             const count = document.querySelector('output');
             let moving = false;
             handle.onpointerdown = e => handle.setPointerCapture(e.pointerId);
             handle.onpointermove = e => { moving = handle.hasPointerCapture(e.pointerId); };
             handle.onpointercancel = () => { moving = false; };
             handle.onpointerup = e => {
                 if (moving && document.elementFromPoint(e.clientX, e.clientY) === target) count.value++;
                 moving = false;
             };
             target.onclick = () => count.value++;
             </script>`
        );
        const artifact = holder.frameLocator('#page');
        const target = artifact.getByRole('button', { name: 'Place' });
        await artifact.getByRole('button', { name: 'Move' }).dragTo(target);
        await expect(artifact.locator('output')).toHaveText('1');
        await target.click();
        await expect(artifact.locator('output')).toHaveText('2');
    });

    test('runs audio from a button press', async ({ page }) => {
        const holder = await openInHolder(
            page,
            `<button type="button">Play</button><script>
             const play = document.querySelector('button');
             play.onclick = async () => {
                 const audio = new AudioContext();
                 await audio.resume();
                 const sound = audio.createBufferSource();
                 sound.buffer = audio.createBuffer(1, 512, audio.sampleRate);
                 sound.connect(audio.destination);
                 sound.onended = () => { play.textContent = 'Played'; audio.close(); };
                 sound.start();
             };
             </script>`
        );
        const button = holder.frameLocator('#page').getByRole('button');
        await button.click();
        await expect(button).toHaveText('Played');
    });

    test('buttons still work with only in-memory state when storage is unavailable', async ({ page }) => {
        const holder = await openInHolder(
            page,
            `<form><button type="button">Add</button><output></output></form><script>
             const result = document.querySelector('output');
             let count = 0;
             try { count = Number(localStorage.getItem('count')); }
             catch { result.value = 'Memory only'; }
             document.querySelector('button').onclick = () => { result.value = String(++count); };
             </script>`
        );
        const artifact = holder.frameLocator('#page');
        const count = artifact.locator('output');
        await expect(count).toHaveText('Memory only');
        await artifact.getByRole('button').click();
        await artifact.getByRole('button').click();
        await expect(count).toHaveText('2');
    });

    test('lets a link go to a part of the page, or open in a new tab, and never says it left', async ({ page }) => {
        await page
            .context()
            .route(`${OTHER}/**`, (route) => route.fulfill({ contentType: 'text/html', body: 'Another website' }));
        const holder = await openInHolder(
            page,
            `<a href="#below">Below</a> <a href="${OTHER}/next" target="_blank" rel="noopener">New tab</a><p id="below">Down here</p>`
        );
        const artifact = holder.frameLocator('#page');
        await artifact.getByRole('link', { name: 'Below' }).click();
        const opened = page.context().waitForEvent('page');
        await artifact.getByRole('link', { name: 'New tab' }).click();
        await expect((await opened).getByText('Another website')).toBeVisible();
        await expect(artifact.getByText('Down here')).toBeVisible();
        // WebKit calls a jump within the page another load, so "loaded again" may be said, as a directly framed page would
        expect(await heard(page)).not.toContainEqual(expect.objectContaining({ universe: 'universe-artifact-left' }));
    });

    for (const [what, body, button, shows] of [
        [
            'a mail address',
            `<button onclick="location.href='mailto:a@b.test'">Write</button><p>Dinner</p>`,
            'Write',
            'Dinner',
        ],
        ['a phone address', `<button onclick="location.href='tel:+100'">Call</button><p>Dinner</p>`, 'Call', 'Dinner'],
        [
            'a page it made itself, which keeps the lock',
            `<button onclick="make()">Make</button>
<script>
function make() {
    var made = new Blob(['<p>Made here</p><img src="${OTHER}/x.png">'], { type: "text/html" });
    location.href = URL.createObjectURL(made);
}
</script>`,
            'Make',
            'Made here',
        ],
    ] as const) {
        test(`says nothing for ${what}`, async ({ page }) => {
            let asked = 0;
            await page.context().route(`${OTHER}/**`, (route) => {
                asked++;
                return route.fulfill({ contentType: 'text/html', body: 'Another website' });
            });
            const artifact = (await openInHolder(page, body)).frameLocator('#page');
            await artifact.getByRole('button', { name: button }).click();
            await expect(artifact.getByText(shows)).toBeVisible();
            // A stopped move is told at once: this is long enough for it
            await page.evaluate(
                () =>
                    new Promise<void>((done) => {
                        setTimeout(done, 500);
                    })
            );
            expect(asked).toBe(0);
            expect(await heard(page)).not.toContainEqual(
                expect.objectContaining({ universe: 'universe-artifact-left' })
            );
        });
    }
});
