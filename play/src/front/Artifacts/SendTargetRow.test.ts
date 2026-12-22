import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
import { readable } from "svelte/store";

vi.hoisted(() => {
    (window as unknown as { env: Record<string, unknown> }).env = {};
});
vi.mock("../Chat/Components/TopRow/TopRowAvatar.svelte", async () => ({
    default: (await import("./testStub.svelte")).default,
}));
vi.mock("../Chat/Components/Avatar.svelte", async () => ({ default: (await import("./testStub.svelte")).default }));

import SendTargetRow from "./SendTargetRow.svelte";
import type { SendRow } from "./sendToRows";

const row = (sub: string) =>
    ({
        id: "r1",
        title: "Family trip",
        sub,
        group: "chat",
        picture: undefined,
        partnerId: undefined,
        entry: { room: { type: "multiple", pictureStore: readable(undefined) } },
    } as unknown as SendRow);

describe("a chat in the Send to and Forward lists", () => {
    let view: SendTargetRow | undefined;
    afterEach(() => {
        view?.$destroy();
        view = undefined;
        document.body.innerHTML = "";
    });

    it("follows the chat's own line as it changes while the list is open (a group gets a member)", async () => {
        view = new SendTargetRow({
            target: document.body,
            props: { row: row("3 people"), colourOf: () => undefined, onClick: () => undefined },
        });
        await tick();
        expect(document.body.textContent).toContain("3 people");
        view.$set({ row: row("4 people") });
        await tick();
        expect(document.body.textContent).toContain("4 people");
        expect(document.body.textContent).not.toContain("3 people");
    });

    it("shows the line it is given instead, when one is given", async () => {
        view = new SendTargetRow({
            target: document.body,
            props: {
                row: row("3 people"),
                sub: "Only you can open this",
                colourOf: () => undefined,
                onClick: () => undefined,
            },
        });
        await tick();
        expect(document.body.textContent).toContain("Only you can open this");
        expect(document.body.textContent).not.toContain("3 people");
    });
});
