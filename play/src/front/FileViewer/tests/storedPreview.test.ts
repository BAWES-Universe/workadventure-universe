import { tick } from "svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const drawn = vi.hoisted(() => vi.fn<(file: File) => Promise<{ picture: string }>>());
// The tests run Svelte's server build, where onMount does nothing; the preview starts on mount.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));
vi.mock("../../Enum/EnvironmentVariable", () => ({ UPLOADER_URL: "http://uploader.test" }));
vi.mock("../preview/render", () => ({ renderFile: drawn }));

import { loadLocale } from "../../../i18n/i18n-util.sync";
import { setLocale } from "../../../i18n/i18n-svelte";
import { forgetPreviews } from "../preview/preview";
import FilePreview from "../FilePreview.svelte";

const BUCKET = "https://bucket.test/a.md";
const THROUGH = "http://uploader.test/stored-file?link=https%3A%2F%2Fbucket.test%2Fa.md";

describe("a card preview of a file kept in a bucket", () => {
    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });
    let card: FilePreview | undefined;
    afterEach(() => {
        card?.$destroy();
        document.body.innerHTML = "";
        forgetPreviews();
        drawn.mockReset();
        vi.unstubAllGlobals();
    });

    it("reads it through the file server, never at the bucket's own address", async () => {
        const fetched = vi.fn((_address: string) => Promise.resolve(new Response("# Menu")));
        vi.stubGlobal("fetch", fetched);
        drawn.mockResolvedValue({ picture: "data:image/png;base64,AA==" });
        card = new FilePreview({ target: document.body, props: { name: "a.md", href: BUCKET } });
        await vi.waitFor(() => expect(drawn).toHaveBeenCalled());
        expect(fetched.mock.calls.map(([address]) => address)).toEqual([THROUGH]);
    });

    it("says there is no preview for a link the file server does not keep", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response("", { status: 404 })))
        );
        card = new FilePreview({ target: document.body, props: { name: "a.md", href: BUCKET } });
        await vi.waitFor(async () => {
            await tick();
            expect(document.body.textContent).toContain("No preview for this kind");
        });
        expect(drawn).not.toHaveBeenCalled();
    });
});
