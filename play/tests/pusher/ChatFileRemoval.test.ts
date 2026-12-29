import { describe, expect, it, vi } from "vitest";
import { removeOwnChatFile, type ChatFileRemovalDeps } from "../../src/pusher/services/ChatFileRemoval";

const ALICE = "@alice:matrix.test";

function deps(owner: string | undefined, user: string | undefined = ALICE) {
    const call = vi.fn<ChatFileRemovalDeps["call"]>((method) =>
        Promise.resolve(
            method === "get"
                ? owner
                    ? { status: 200, data: { media_info: { user_id: owner } } }
                    : { status: 404, data: { errcode: "M_NOT_FOUND" } }
                : { status: 200, data: {} }
        )
    );
    return { whoIs: () => Promise.resolve(user), call, domain: "matrix.test" };
}

describe("removeOwnChatFile", () => {
    const file = "mxc://matrix.test/abc_DEF-1";

    it("removes a file the person uploaded", async () => {
        const made = deps(ALICE);
        await expect(removeOwnChatFile(made, "token", file)).resolves.toBe("removed");
        expect(made.call).toHaveBeenLastCalledWith("delete", "_synapse/admin/v1/media/matrix.test/abc_DEF-1");
    });

    it("leaves a file somebody else uploaded", async () => {
        const made = deps("@bob:matrix.test");
        await expect(removeOwnChatFile(made, "token", file)).resolves.toBe("not-theirs");
        expect(made.call).not.toHaveBeenCalledWith("delete", expect.anything());
    });

    it("asks nothing of the chat server's admin without a chat sign-in", async () => {
        const made = deps(ALICE, "");
        await expect(removeOwnChatFile(made, "token", file)).resolves.toBe("not-signed-in");
        expect(made.call).not.toHaveBeenCalled();
    });

    it.each(["mxc://other.test/abc", "mxc://matrix.test/../../users", "https://matrix.test/abc", "mxc://matrix.test/"])(
        "takes only a file kept by our chat server (%s)",
        async (address) => {
            const made = deps(ALICE);
            await expect(removeOwnChatFile(made, "token", address)).resolves.toBe("not-theirs");
            expect(made.call).not.toHaveBeenCalled();
        }
    );

    it("is done when the file is already gone", async () => {
        const made = deps(undefined);
        await expect(removeOwnChatFile(made, "token", file)).resolves.toBe("removed");
        expect(made.call).toHaveBeenCalledTimes(1);
    });

    it("says when the chat server would not remove it", async () => {
        const made = deps(ALICE);
        made.call.mockImplementation((method) =>
            Promise.resolve({ status: method === "get" ? 200 : 500, data: { media_info: { user_id: ALICE } } })
        );
        await expect(removeOwnChatFile(made, "token", file)).rejects.toThrow("answered 500");
    });

    it.each(["get", "delete"])("does not take another 404 to mean the file is gone (%s)", async (failing) => {
        const made = deps(ALICE);
        made.call.mockImplementation((method) =>
            Promise.resolve(
                method === failing
                    ? { status: 404, data: { errcode: "M_UNRECOGNIZED" } }
                    : { status: 200, data: { media_info: { user_id: ALICE } } }
            )
        );
        await expect(removeOwnChatFile(made, "token", file)).rejects.toThrow("answered 404");
    });

    it("is done when the file went between the lookup and the removal", async () => {
        const made = deps(ALICE);
        made.call.mockImplementation((method) =>
            Promise.resolve(
                method === "get"
                    ? { status: 200, data: { media_info: { user_id: ALICE } } }
                    : { status: 404, data: { errcode: "M_NOT_FOUND" } }
            )
        );
        await expect(removeOwnChatFile(made, "token", file)).resolves.toBe("removed");
    });
});
