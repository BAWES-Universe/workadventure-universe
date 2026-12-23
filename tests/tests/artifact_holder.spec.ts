import { expect, test, type Page } from '@playwright/test';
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

async function openInHolder(page: Page) {
    await page.route(`${GAME}/**`, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><title>Game</title><script>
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
            body: PAGE,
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
    test('opens a private page, passes its messages both ways, and keeps it open when it reloads', async ({
        page,
    }) => {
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
});
