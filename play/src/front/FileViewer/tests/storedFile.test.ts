import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../Enum/EnvironmentVariable", () => ({ UPLOADER_URL: "https://uploader.test/" }));

import { fetchStoredFile, storedFileLink } from "../storedFile";

const LINK = "https://bots.cdn.test/a.md";
const THROUGH = "https://uploader.test/stored-file?link=https%3A%2F%2Fbots.cdn.test%2Fa.md";

describe("reading a stored file's bytes", () => {
    afterEach(() => vi.unstubAllGlobals());

    const stub = (...answers: (Response | Error)[]) => {
        const fetch = vi.fn(() => {
            const next = answers.shift()!;
            return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
        });
        vi.stubGlobal("fetch", fetch);
        return fetch;
    };

    it("asks only the file server for a web link, and never for a blob or a link with a query", () => {
        const through = (link: string) => storedFileLink(link, "https://uploader.test/");
        expect(through(LINK)).toBe(THROUGH);
        expect(through("blob:https://play.test/1")).toBeUndefined();
        expect(through("https://maps.test/a.pdf?token=secret")).toBeUndefined();
        expect(through(THROUGH)).toBeUndefined();
    });

    it("reads the address itself when the browser allows it", async () => {
        const fetch = stub(new Response("direct"));
        expect(await (await fetchStoredFile(LINK)).text()).toBe("direct");
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("reads through the file server when the browser refuses the address", async () => {
        const fetch = stub(new TypeError("Failed to fetch"), new Response("through"));
        expect(await (await fetchStoredFile(LINK)).text()).toBe("through");
        expect(fetch).toHaveBeenLastCalledWith(THROUGH, undefined);
    });

    it("keeps the first failure when the file server has no such file", async () => {
        stub(new TypeError("Failed to fetch"), new Response("", { status: 404 }));
        await expect(fetchStoredFile(LINK)).rejects.toThrow("Failed to fetch");
    });

    it("asks nothing more after a cancel", async () => {
        const cancel = new AbortController();
        cancel.abort();
        const fetch = stub(new Error("aborted"));
        await expect(fetchStoredFile(LINK, { signal: cancel.signal })).rejects.toThrow("aborted");
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
