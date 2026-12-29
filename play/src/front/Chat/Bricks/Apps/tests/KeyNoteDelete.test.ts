import { tick } from "svelte";
import { writable } from "svelte/store";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadLocale } from "../../../../../i18n/i18n-util.sync";
import { setLocale } from "../../../../../i18n/i18n-svelte";
import type { ChatMessage } from "../../../Connection/ChatConnection";
import KeyNoteDelete from "../KeyNoteDelete.svelte";

// The tests run Svelte's server build unless told otherwise.
// eslint-disable-next-line svelte/no-svelte-internal
vi.mock("svelte", async () => await import("svelte/internal"));

const removal = vi.hoisted(() => ({ set: (_value: string | undefined) => {} }));
vi.mock("../KeyNoteRemovals", async () => {
    const store = await import("svelte/store");
    const state = store.writable<string | undefined>(undefined);
    removal.set = state.set;
    return { removalStateOf: () => state };
});

const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

describe('under the Brick\'s line: "Delete for everyone"', () => {
    const removeWithFile = vi.fn();
    const isDeleted = writable(false);
    const note = { id: "$voice", isMyMessage: true, isDeleted, removeWithFile } as unknown as ChatMessage;
    let view: KeyNoteDelete | undefined;

    beforeAll(() => {
        loadLocale("en-US");
        setLocale("en-US");
    });

    afterEach(() => {
        view?.$destroy();
        document.body.innerHTML = "";
    });

    it("never looks finished until the sound is gone", async () => {
        view = new KeyNoteDelete({ target: document.body, props: { note } });
        byId("keyNoteDelete")?.click();
        expect(removeWithFile).toHaveBeenCalledTimes(1);

        isDeleted.set(true);
        removal.set("removing");
        await tick();
        expect(byId("keyNoteRemoving")?.textContent).toBe("Deleting…");
        expect(byId("keyNoteDelete")).toBeNull();

        removal.set("failed");
        await tick();
        expect(byId("keyNoteRemoveFailed")?.textContent).toBe("Couldn't delete the file. Try again.");
        expect(byId("keyNoteDelete")).not.toBeNull();

        isDeleted.set(false);
        removal.set("left");
        await tick();
        expect(byId("keyNoteRemoveLeft")?.textContent).toBe("Couldn't delete. It's still in the chat.");
        expect(byId("keyNoteDelete")).not.toBeNull();

        isDeleted.set(true);
        removal.set(undefined);
        await tick();
        expect(document.body.textContent?.trim()).toBe("");
    });
});
