import { describe, expect, it, vi } from "vitest";
import { offeredKeyForm, openSafeForm, type OwnBrickChat } from "../SafeForm";

const openKeyFormSheet = vi.hoisted(() => vi.fn());
const openAppsPage = vi.hoisted(() => vi.fn());
const openOrbitPage = vi.hoisted(() => vi.fn());
const canOpenOrbit = vi.hoisted(() => vi.fn(() => true));

vi.mock("../../../../external-modules/admin-api/index", () => ({ canOpenOrbit, openOrbitPage }));
vi.mock("../OpenApps", () => ({ openAppsPage }));
vi.mock("../KeyFormLink", async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    openKeyFormSheet,
}));

const brick = (words: string | undefined): OwnBrickChat & { askWhichApp: ReturnType<typeof vi.fn> } => ({
    lastBrickWords: () => words,
    askWhichApp: vi.fn(() => Promise.resolve()),
});

describe('where "Safe form" leads', () => {
    it("finds the form the Brick's last words offer", () => {
        expect(offeredKeyForm("The form is ready: [Add your Tap key](#key-form=abc-123)")).toBe("abc-123");
        expect(offeredKeyForm("Which app is this key for?")).toBeUndefined();
        expect(offeredKeyForm(undefined)).toBeUndefined();
    });

    it("opens Orbit's AI key page for an AI key", () => {
        openSafeForm("ai", brick(undefined));
        expect(openOrbitPage).toHaveBeenCalledWith("/admin/you/ai-keys/new");
        expect(openAppsPage).not.toHaveBeenCalled();
    });

    it("asks the person's own Brick which App, or opens the form it just offered", () => {
        const asking = brick("Sure.");
        openSafeForm("app", asking);
        expect(asking.askWhichApp).toHaveBeenCalledTimes(1);
        expect(openKeyFormSheet).not.toHaveBeenCalled();

        const offered = brick("[Add your Tap key](#key-form=f1)");
        openSafeForm("app", offered);
        expect(openKeyFormSheet).toHaveBeenCalledWith("f1");
        expect(offered.askWhichApp).not.toHaveBeenCalled();
    });

    it("opens Apps where no Brick can make the form, and when asking it fails", async () => {
        openSafeForm("app", undefined);
        expect(openAppsPage).toHaveBeenCalledTimes(1);
        const silent = brick(undefined);
        silent.askWhichApp.mockRejectedValueOnce(new Error("offline"));
        openSafeForm("app", silent);
        await vi.waitFor(() => expect(openAppsPage).toHaveBeenCalledTimes(2));
    });
});
