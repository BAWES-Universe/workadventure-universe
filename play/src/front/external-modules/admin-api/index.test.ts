import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { get } from "svelte/store";

const mocks = vi.hoisted(() => ({
    isLogged: vi.fn(() => true),
    userIsConnectedSubscribe: vi.fn((callback: (connected: boolean) => void) => {
        callback(true);
        return vi.fn();
    }),
    adminDashboardActivatedSet: vi.fn(),
    adminDashboardPendingSet: vi.fn(),
    modalIframeSet: vi.fn(),
    modalIframeWindowSet: vi.fn(),
    modalVisibilitySet: vi.fn(),
    modalVisibilitySubscribe: vi.fn(() => vi.fn()),
    orbitOpened: vi.fn(),
    // The Orbit frame's window, as the modal store holds it (none unless a test sets one).
    frame: undefined as unknown,
    clearHeldMovement: vi.fn(),
    playerName: "Khalid" as string | null,
    setPlayerName: vi.fn(),
    rejoinCurrentRoom: vi.fn(),
    setLocalName: vi.fn(),
    // The modal's size, as a small writable.
    fullScreen: (() => {
        let value = false;
        const subscribers = new Set<(value: boolean) => void>();
        return {
            get value() {
                return value;
            },
            set: vi.fn((next: boolean) => {
                value = next;
                subscribers.forEach((subscriber) => subscriber(value));
            }),
            update(fn: (value: boolean) => boolean) {
                this.set(fn(value));
            },
            subscribe(subscriber: (value: boolean) => void) {
                subscribers.add(subscriber);
                subscriber(value);
                return () => subscribers.delete(subscriber);
            },
            reset() {
                value = false;
                subscribers.clear();
                this.set.mockClear();
            },
        };
    })(),
    setAuthToken: vi.fn(),
    getAuthToken: vi.fn((): string | null => "game-token"),
    pusherGet: vi.fn(),
    isBlackListed: vi.fn((): boolean => false),
    ring: vi.fn((): Promise<boolean> => Promise.resolve(true)),
    whenConnected: vi.fn((): Promise<boolean> => Promise.resolve(true)),
    openDirectChatRoom: vi.fn((): Promise<void> => Promise.resolve()),
    profileLinksOpeningHere: vi.fn((urls: readonly string[]): Promise<string[]> => Promise.resolve(urls.slice(0, 1))),
    openProfileLinkHere: vi.fn((_url: string): boolean => true),
    openArtifactFromCard: vi.fn(),
    openYourArtifacts: vi.fn(),
    // Whether the room is loaded and shown (false while the game gets back in after a reconnect), as a small store.
    gameLoaded: (() => {
        let value = true;
        const subscribers = new Set<(value: boolean) => void>();
        return {
            set(next: boolean) {
                value = next;
                subscribers.forEach((subscriber) => subscriber(value));
            },
            subscribe(subscriber: (value: boolean) => void) {
                subscribers.add(subscriber);
                subscriber(value);
                return () => subscribers.delete(subscriber);
            },
            reset() {
                subscribers.clear();
                value = true;
            },
        };
    })(),
    canvasWidth: 1280,
}));

/** The browser's history, small enough to see through: entries and the one being shown. */
function makeHistory() {
    const entries: unknown[] = [null];
    let index = 0;
    const history = {
        get state() {
            return entries[index];
        },
        pushState: vi.fn((state: unknown) => {
            entries.splice(index + 1);
            entries.push(state);
            index = entries.length - 1;
        }),
        back: vi.fn(() => history.go(-1)),
        go: vi.fn((delta: number) => {
            const next = index + delta;
            // Out of range, a browser does nothing at all.
            if (next < 0 || next >= entries.length) return;
            const before = entries[index];
            index = next;
            history.onTraverse?.(before, entries[index]);
        }),
        get length() {
            return entries.length;
        },
        get index() {
            return index;
        },
        /** Set to hear each move, as the page would hear a popstate. */
        onTraverse: undefined as ((before: unknown, after: unknown) => void) | undefined,
        entries,
    };
    return history;
}

vi.mock("../../Administration/AnalyticsClient", () => ({
    analyticsClient: { orbitOpened: mocks.orbitOpened },
}));

vi.mock("../../Connection/LocalUserStore", () => ({
    localUserStore: {
        isLogged: mocks.isLogged,
        setName: mocks.setLocalName,
        setAuthToken: mocks.setAuthToken,
        getAuthToken: mocks.getAuthToken,
        getLocalUser: () => ({ uuid: "uuid-me" }),
        getChatId: () => "@me:chat.example.com",
    },
}));

vi.mock("../../WebRtc/BlackListManager", () => ({ blackListManager: { isBlackListed: mocks.isBlackListed } }));
vi.mock("../../Chat/Stores/RingStore", () => ({
    ringStore: { ring: mocks.ring, whenConnected: mocks.whenConnected },
}));
vi.mock("../../Chat/Utils", () => ({ openDirectChatRoom: mocks.openDirectChatRoom }));
vi.mock("../../Chat/LinkPreview/ProfileLinks", () => ({
    profileLinksOpeningHere: mocks.profileLinksOpeningHere,
    openProfileLinkHere: mocks.openProfileLinkHere,
}));

vi.mock("../../Artifacts/openArtifact", () => ({ openArtifactFromCard: mocks.openArtifactFromCard }));
vi.mock("../../Artifacts/openYourArtifacts", () => ({ openYourArtifacts: mocks.openYourArtifacts }));

vi.mock("../../Connection/Capabilities", () => ({
    hasCapability: (name: string) => name === "api/save-name",
}));

vi.mock("../../Connection/AxiosUtils", () => ({
    axiosToPusher: { get: mocks.pusherGet },
}));

vi.mock("../../Connection/LocalUserUtils", () => ({
    maxUserNameLength: 25,
    isUserNameValid: (value: unknown) => typeof value === "string" && value.length > 0 && value.length <= 25,
}));

vi.mock("../../Stores/MenuStore", () => ({
    userIsConnected: { subscribe: mocks.userIsConnectedSubscribe },
    adminDashboardActivatedStore: { set: mocks.adminDashboardActivatedSet },
    adminDashboardPendingStore: { set: mocks.adminDashboardPendingSet },
}));

vi.mock("../../Phaser/Game/GameManager", () => ({
    gameManager: {
        tryGetCurrentGameScene: () => ({ userInputManager: { clearHeldMovement: mocks.clearHeldMovement } }),
        getPlayerName: () => mocks.playerName,
        setPlayerName: mocks.setPlayerName,
        rejoinCurrentRoom: mocks.rejoinCurrentRoom,
    },
}));

vi.mock("../../Stores/GameSceneStore", () => ({ gameSceneIsLoadedStore: mocks.gameLoaded }));
vi.mock("../../Stores/CoWebsiteStore", () => ({
    canvasSize: {
        subscribe: (subscriber: (value: { width: number; height: number }) => void) => {
            subscriber({ width: mocks.canvasWidth, height: 800 });
            return () => undefined;
        },
    },
}));
vi.mock("../../Stores/BarInViewStore", () => ({ DESKTOP_LAYOUT_MIN_WIDTH: 1024 }));

vi.mock("../../Stores/ModalStore", () => ({
    modalFullScreenStore: mocks.fullScreen,
    modalIframeStore: { set: mocks.modalIframeSet },
    modalIframeWindowStore: {
        set: mocks.modalIframeWindowSet,
        subscribe: vi.fn((callback: (value: unknown) => void) => {
            callback(mocks.frame);
            return vi.fn();
        }),
    },
    modalVisibilityStore: {
        set: mocks.modalVisibilitySet,
        subscribe: mocks.modalVisibilitySubscribe,
    },
}));

/**
 * Build a REAL three-part JWT whose payload JSON carries an `accessToken`.
 * The previous fixture ("header.payload.signature") made atob("payload") throw,
 * so getAccessTokenFromJwt returned null, initializeAdminIntegration exited at
 * its first line, and every assertion passed trivially. This fixture actually
 * exercises the init -> timer -> openAdminModal path.
 */
function b64u(input: unknown): string {
    return btoa(JSON.stringify(input)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** An OIDC access token (itself a JWT) that runs out at `exp` (seconds), or never says. */
function makeOidcToken(exp?: number): string {
    return `${b64u({ alg: "none" })}.${b64u(exp === undefined ? { sub: "user-1" } : { sub: "user-1", exp })}.sig`;
}

function makeAccessTokenJwt(accessToken = "test-access-token"): string {
    return `${b64u({ alg: "none" })}.${b64u({ accessToken })}.${b64u({})}`;
}

interface AdminModuleLike {
    init(roomMetadata: unknown, options: unknown): void;
    destroy(): void;
}

interface AdminModuleExports {
    default: AdminModuleLike;
    openAdminModalFromMenu(): void;
}

async function freshExports(): Promise<AdminModuleExports> {
    vi.resetModules();
    return (await import("./index")) as AdminModuleExports;
}

async function freshModule(): Promise<AdminModuleLike> {
    return (await freshExports()).default;
}

function expectOrbitNotOpened(): void {
    expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(true);
    expect(mocks.modalIframeSet).not.toHaveBeenCalledWith(
        expect.objectContaining({ src: expect.stringContaining("admin.example.com") })
    );
    expect(mocks.orbitOpened).not.toHaveBeenCalled();
}

function makeOptions(userAccessToken = makeAccessTokenJwt()): unknown {
    return {
        adminUrl: "https://admin.example.com",
        roomId: "https://play.example.com/@/room",
        userAccessToken,
    };
}

describe("Admin integration lifecycle", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        mocks.isLogged.mockReturnValue(true);
        mocks.fullScreen.reset();
        vi.stubGlobal("history", makeHistory());
        vi.stubGlobal("window", {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            location: { href: "https://play.example.com/@/room" },
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it("activates the Orbit button on init but never opens Orbit by itself (negative control)", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions());
        vi.advanceTimersByTime(10_000);

        // The init path really ran (the button is activated), so "not opened" isn't an early return.
        expect(mocks.adminDashboardActivatedSet).toHaveBeenCalledWith(true);
        expectOrbitNotOpened();
    });

    it("does not reopen Orbit on a room change (destroy, then init again)", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        mod.destroy();
        mod.init({}, makeOptions());
        vi.advanceTimersByTime(10_000);

        expect(mocks.adminDashboardActivatedSet).toHaveBeenLastCalledWith(true);
        expectOrbitNotOpened();
    });

    it("does not reopen Orbit on a reconnect (init again without destroy)", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        mod.init({}, makeOptions());
        vi.advanceTimersByTime(10_000);

        expectOrbitNotOpened();
    });

    it("opens Orbit from the action-bar button and records the source (positive control)", async () => {
        const exports = await freshExports();
        exports.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        exports.openAdminModalFromMenu();

        expect(mocks.modalVisibilitySet).toHaveBeenCalledWith(true);
        expect(mocks.modalIframeSet).toHaveBeenCalledWith(
            expect.objectContaining({ src: expect.stringContaining("admin.example.com") })
        );
        expect(mocks.orbitOpened).toHaveBeenCalledTimes(1);
        expect(mocks.orbitOpened).toHaveBeenCalledWith({ source: "button" });
    });

    it("does not initialize or open the iframe after destruction", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions());
        mod.destroy();
        vi.advanceTimersByTime(3000);

        // Without cancelPendingTimers in destroy(), the +1000ms init timer fires,
        // activates the dashboard and opens the modal at +2500ms — this would fail.
        expect(mocks.adminDashboardActivatedSet).not.toHaveBeenCalledWith(true);
        expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(true);
        // No admin iframe may be opened after teardown. (destroy() does close the
        // modal via modalIframeStore.set(null) — that cleanup call is expected.)
        expect(mocks.modalIframeSet).not.toHaveBeenCalledWith(
            expect.objectContaining({ src: expect.stringContaining("admin.example.com") })
        );
        // destroy() itself deactivates the dashboard flag
        expect(mocks.adminDashboardActivatedSet).toHaveBeenCalledWith(false);
    });

    it("holds Orbit's button in its place from init until Orbit is ready", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions());

        expect(mocks.adminDashboardPendingSet).toHaveBeenLastCalledWith(true);
        expect(mocks.adminDashboardActivatedSet).not.toHaveBeenCalledWith(true);

        vi.advanceTimersByTime(1000);
        expect(mocks.adminDashboardActivatedSet).toHaveBeenCalledWith(true);
        expect(mocks.adminDashboardPendingSet).toHaveBeenLastCalledWith(false);
    });

    it("holds the button again when the room is rebuilt (destroy, then init)", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        mocks.adminDashboardPendingSet.mockClear();

        mod.destroy();
        expect(mocks.adminDashboardActivatedSet).toHaveBeenLastCalledWith(false);
        expect(mocks.adminDashboardPendingSet).toHaveBeenLastCalledWith(true);
    });

    it("gives the place up after a few seconds when no Orbit comes (a world without it)", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions());
        mod.destroy();
        mocks.adminDashboardPendingSet.mockClear();

        vi.advanceTimersByTime(5000);
        expect(mocks.adminDashboardPendingSet).not.toHaveBeenCalledWith(false);
        vi.advanceTimersByTime(2000);
        expect(mocks.adminDashboardPendingSet).toHaveBeenLastCalledWith(false);
    });

    it("holds nothing for a player who is not signed in", async () => {
        mocks.isLogged.mockReturnValue(false);
        const mod = await freshModule();
        mod.init({}, makeOptions());
        mod.destroy();

        expect(mocks.adminDashboardPendingSet).not.toHaveBeenCalledWith(true);
    });

    it("lets the place go when Orbit cannot start (no access token)", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions("header.payload.signature"));
        vi.advanceTimersByTime(1000);

        expect(mocks.adminDashboardPendingSet).toHaveBeenLastCalledWith(false);
        expect(mocks.adminDashboardActivatedSet).not.toHaveBeenCalledWith(true);
    });

    it("treats a malformed access token as a no-op with no side effects", async () => {
        const mod = await freshModule();
        mod.init({}, makeOptions("header.payload.signature"));
        vi.advanceTimersByTime(3000);

        expect(mocks.modalIframeSet).not.toHaveBeenCalled();
        expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(true);
        expect(mocks.adminDashboardActivatedSet).not.toHaveBeenCalledWith(true);
    });
});

/** The device's storage, held in a map. */
const asStorage = (stored: Map<string, string>) => ({
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
});

describe("Opening Orbit on one of its pages", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        mocks.isLogged.mockReturnValue(true);
        mocks.fullScreen.reset();
        vi.stubGlobal("history", makeHistory());
        vi.stubGlobal("window", {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            location: { href: "https://play.example.com/@/room" },
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    async function freshIndex() {
        vi.resetModules();
        return (await import("./index")) as unknown as {
            default: AdminModuleLike;
            canOpenOrbit(): boolean;
            openOrbitPage(path: string): void;
            openAdminModalFromMenu(): void;
        };
    }

    it("doesn't offer Orbit when no Orbit address is configured", async () => {
        const index = await freshIndex();
        index.default.init({}, { ...(makeOptions() as object), adminUrl: "" });
        vi.advanceTimersByTime(3000);
        expect(index.canOpenOrbit()).toBe(false);
    });

    it("can't open Orbit before the integration is set up (a guest)", async () => {
        const index = await freshIndex();
        expect(index.canOpenOrbit()).toBe(false);
        index.openOrbitPage("/admin/profile");
        expect(mocks.modalIframeSet).not.toHaveBeenCalled();
    });

    it("opens Orbit on the requested page, switching to it when Orbit is already open", async () => {
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        expect(index.canOpenOrbit()).toBe(true);
        // Orbit never opens on its own: the player opened it from the menu.
        index.openAdminModalFromMenu();
        mocks.modalIframeSet.mockClear();

        index.openOrbitPage("/admin/profile");

        // The existing frame changes its URL in place; clearing it would lose its bridge WindowProxy.
        expect(mocks.modalIframeSet).toHaveBeenCalledTimes(1);
        const opened = mocks.modalIframeSet.mock.calls[0][0] as { src: string };
        const url = new URL(opened.src);
        expect(url.pathname).toBe("/admin/login");
        expect(url.searchParams.get("redirect")).toBe("/admin/profile");
        expect(url.searchParams.get("playUri")).toBe("https://play.example.com/@/room");
        // Counted as the game asking Orbit for a page.
        expect(mocks.orbitOpened).toHaveBeenLastCalledWith({ source: "link" });
    });

    describe("on an email invitation", () => {
        const TOKEN = "t".repeat(43);
        const waiting = (token: string) => JSON.stringify({ token, at: Date.now() });
        const frame = { postMessage: vi.fn() };
        let stored: Map<string, string>;
        let listeners: ((event: MessageEvent<unknown>) => void)[];

        beforeEach(() => {
            stored = new Map([["emailInvite", waiting(TOKEN)]]);
            listeners = [];
            // The game's token is the one stored on the device, as it is after a real join
            mocks.getAuthToken.mockReturnValue(makeAccessTokenJwt());
            frame.postMessage.mockClear();
            mocks.frame = frame;
            mocks.modalVisibilitySubscribe.mockReset().mockReturnValue(vi.fn());
            vi.stubGlobal("window", {
                addEventListener: vi.fn((type: string, listener: (event: MessageEvent<unknown>) => void) => {
                    if (type === "message") listeners.push(listener);
                }),
                removeEventListener: vi.fn((_type: string, listener: (event: MessageEvent<unknown>) => void) => {
                    listeners = listeners.filter((candidate) => candidate !== listener);
                }),
                location: { href: "https://play.example.com/@/room" },
                localStorage: asStorage(stored),
            });
        });
        afterEach(() => {
            mocks.frame = undefined;
            mocks.gameLoaded.reset();
        });

        const fromOrbit = (data: unknown) =>
            listeners.forEach((listener) =>
                listener({ data, origin: "https://admin.example.com", source: frame } as unknown as MessageEvent)
            );
        const signInPageIsThere = () => fromOrbit({ type: "orbit-auth-ready-v2", version: 2, nonce: "n".repeat(16) });
        const pageIsThere = (capabilities = ["navigate", "email-invitation"]) =>
            fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities });
        /** The room revision the game gave Orbit's page last. */
        const revision = () =>
            frame.postMessage.mock.calls
                .map((call) => call[0] as { type: string; roomRevision: string })
                .filter((message) => message.type === "orbit-bridge-init")
                .at(-1)?.roomRevision ?? "";
        const lookedUp = (roomRevision = revision()) =>
            fromOrbit({ type: "orbit-email-invitation-settled", version: 1, roomRevision });
        /** The invitations Orbit was opened on, in order (not the times it came back on the page it was on). */
        const openedOn = () =>
            mocks.modalIframeSet.mock.calls
                .map((call) => call[0] as { src: string } | null)
                .filter((event) => event !== null)
                .map((event) => new URL(event.src).hash)
                .filter((hash) => hash !== "");
        async function join() {
            const index = await freshIndex();
            index.default.init({}, makeOptions());
            await vi.advanceTimersByTimeAsync(3000);
            return index;
        }
        async function reconnect(index: Awaited<ReturnType<typeof freshIndex>>) {
            index.default.destroy();
            index.default.init({}, { ...(makeOptions() as object), reconnecting: true });
            await vi.advanceTimersByTimeAsync(3000);
        }

        it("keeps this tab's device link separate from an invitation waiting in another tab", async () => {
            const device = "s".repeat(43);
            const tab = new Map([["deviceLink", JSON.stringify({ secret: device, at: Date.now() })]]);
            vi.stubGlobal("sessionStorage", asStorage(tab));
            const index = await join();
            expect(openedOn()).toEqual([`#device=${device}`]);
            signInPageIsThere();
            pageIsThere();
            expect(tab.has("deviceLink")).toBe(false);
            expect(stored.has("emailInvite")).toBe(true);
            await reconnect(index);
            expect(openedOn()).toEqual([`#device=${device}`, `#t=${TOKEN}`]);
        });

        it("opens the one a signed-in player arrived with, once, and lets it go when Orbit has looked it up", async () => {
            const index = await join();
            expect(mocks.modalIframeSet).toHaveBeenCalledTimes(1);
            const url = new URL((mocks.modalIframeSet.mock.calls[0][0] as { src: string }).src);
            expect(url.searchParams.get("redirect")).toBe("/admin/invitations/email");
            // The token rides after the #, which no server sees
            expect(url.hash).toBe(`#t=${TOKEN}`);
            expect(url.search).not.toContain(TOKEN);
            expect(stored.has("emailInvite")).toBe(true);

            signInPageIsThere();
            pageIsThere();
            lookedUp();
            expect(stored.has("emailInvite")).toBe(false);
            await reconnect(index);
            expect(openedOn()).toEqual([`#t=${TOKEN}`]);
        });

        it("opens it again when the connection dropped during a long lookup, until that one is done", async () => {
            const index = await join();
            signInPageIsThere();
            pageIsThere();
            const first = revision();
            await vi.advanceTimersByTimeAsync(60_000);
            await reconnect(index);
            expect(openedOn()).toEqual([`#t=${TOKEN}`, `#t=${TOKEN}`]);

            signInPageIsThere();
            pageIsThere();
            // The answer of the frame that is gone, or one from no visit at all
            lookedUp(first);
            lookedUp("");
            expect(revision()).not.toBe(first);
            expect(stored.has("emailInvite")).toBe(true);

            lookedUp();
            expect(stored.has("emailInvite")).toBe(false);
            await reconnect(index);
            expect(openedOn()).toHaveLength(2);
        });

        it("does not keep opening it in an Orbit that never says it looked it up", async () => {
            const index = await join();
            signInPageIsThere();
            pageIsThere(["navigate"]);
            expect(stored.has("emailInvite")).toBe(false);
            await reconnect(index);
            expect(openedOn()).toEqual([`#t=${TOKEN}`]);
        });

        it.each([
            ["before Orbit's sign-in page showed", () => {}],
            ["while Orbit signed in", () => signInPageIsThere()],
            [
                "just as Orbit's page came",
                () => {
                    signInPageIsThere();
                    pageIsThere();
                },
            ],
            // Orbit was open on something else, which was still loading
            ["after a last word from the page before", () => pageIsThere()],
        ])("opens it again when the connection dropped %s", async (_when, before) => {
            const index = await join();
            before();
            await vi.advanceTimersByTimeAsync(2000);
            await reconnect(index);
            expect(openedOn()).toEqual([`#t=${TOKEN}`, `#t=${TOKEN}`]);
        });

        it("does not open it again once the player closed it", async () => {
            let onVisibility: ((visible: boolean) => void) | undefined;
            mocks.modalVisibilitySubscribe.mockImplementation(((callback: (visible: boolean) => void) => {
                onVisibility = callback;
                return vi.fn();
            }) as unknown as () => ReturnType<typeof vi.fn>);
            const index = await join();
            onVisibility?.(false);
            expect(stored.has("emailInvite")).toBe(false);
            await reconnect(index);
            expect(openedOn()).toEqual([`#t=${TOKEN}`]);
        });

        it("keeps it for the next time when Orbit is sent to another page before it looked it up", async () => {
            const index = await join();
            signInPageIsThere();
            pageIsThere();
            index.openOrbitPage("/admin/settings");
            expect((mocks.modalIframeSet.mock.lastCall?.[0] as { src: string }).src).toContain("settings");
            signInPageIsThere();
            pageIsThere();
            expect(stored.has("emailInvite")).toBe(true);
            await reconnect(index);
            expect(openedOn()).toEqual([`#t=${TOKEN}`, `#t=${TOKEN}`]);
        });

        it.each([
            ["a first join", false],
            ["a reconnect, where Orbit comes back as it was", true],
        ])(
            "does not open one that another tab opened while this one waited for the room, on %s",
            async (_when, again) => {
                const mine = stored.get("emailInvite") ?? "";
                const index = await freshIndex();
                if (again) {
                    stored.clear();
                    index.default.init({}, makeOptions());
                    await vi.advanceTimersByTimeAsync(3000);
                    index.openOrbitPage("/admin/settings");
                    index.default.destroy();
                    stored.set("emailInvite", mine);
                    mocks.modalIframeSet.mockClear();
                }
                mocks.gameLoaded.set(false);
                index.default.init({}, { ...(makeOptions() as object), reconnecting: again });
                await vi.advanceTimersByTimeAsync(3000);
                stored.delete("emailInvite");
                stored.set("emailInviteOpened", `[${mine}]`);
                mocks.gameLoaded.set(true);
                await vi.advanceTimersByTimeAsync(3000);
                expect(openedOn()).toEqual([]);
                const sources = mocks.modalIframeSet.mock.calls.filter(([event]) => event !== null);
                expect(sources).toHaveLength(again ? 1 : 0);
            }
        );

        it("leaves one opened in another tab while this one waited for the room", async () => {
            const newer = "n".repeat(43);
            mocks.gameLoaded.set(false);
            await join();
            expect(mocks.modalIframeSet).not.toHaveBeenCalled();

            stored.set("emailInvite", waiting(newer));
            mocks.gameLoaded.set(true);
            await vi.advanceTimersByTimeAsync(3000);
            expect(openedOn()).toEqual([`#t=${TOKEN}`]);
            signInPageIsThere();
            pageIsThere();
            lookedUp();
            expect(stored.get("emailInvite")).toContain(newer);
            expect(stored.get("emailInviteOpened")).toContain(TOKEN);
        });
    });

    it("opens the link page for a device's square a signed-in player arrived with, once", async () => {
        const stored = new Map([["deviceLink", JSON.stringify({ secret: "s".repeat(43), at: Date.now() })]]);
        vi.stubGlobal("sessionStorage", {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => stored.set(key, value),
            removeItem: (key: string) => stored.delete(key),
        });
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        await vi.advanceTimersByTimeAsync(3000);

        expect(mocks.modalIframeSet).toHaveBeenCalledTimes(1);
        const opened = mocks.modalIframeSet.mock.calls[0][0] as { src: string };
        const url = new URL(opened.src);
        expect(url.searchParams.get("redirect")).toBe("/admin/devices/link");
        // The secret rides after the #, which no server sees
        expect(url.hash).toBe(`#device=${"s".repeat(43)}`);
        expect(url.search).not.toContain("s".repeat(43));
        // Kept until Orbit says it is up
        expect(stored.has("deviceLink")).toBe(true);
    });

    it("still opens it in the session after a connection lost before the room showed", async () => {
        const stored = new Map([["deviceLink", JSON.stringify({ secret: "s".repeat(43), at: Date.now() })]]);
        vi.stubGlobal("sessionStorage", {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => stored.set(key, value),
            removeItem: (key: string) => stored.delete(key),
        });
        const index = await freshIndex();
        index.default.init({}, { ...(makeOptions() as object), reconnecting: true });
        await vi.advanceTimersByTimeAsync(3000);

        expect(mocks.modalIframeSet).toHaveBeenCalledTimes(1);
        const opened = mocks.modalIframeSet.mock.calls[0][0] as { src: string };
        expect(new URL(opened.src).searchParams.get("redirect")).toBe("/admin/devices/link");
    });
});

describe("The Orbit bridge", () => {
    const ADMIN = "https://admin.example.com";
    let frame: { postMessage: ReturnType<typeof vi.fn> };
    let listeners: ((event: MessageEvent<unknown>) => void)[];
    let popStateListeners: ((event: PopStateEvent) => void)[];

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        mocks.isLogged.mockReturnValue(true);
        frame = { postMessage: vi.fn() };
        mocks.frame = frame;
        listeners = [];
        popStateListeners = [];
        mocks.fullScreen.reset();
        vi.stubGlobal("history", makeHistory());
        vi.stubGlobal("window", {
            addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                if (type === "message") listeners.push(listener as (event: MessageEvent<unknown>) => void);
                if (type === "popstate") popStateListeners.push(listener as (event: PopStateEvent) => void);
            }),
            removeEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                listeners = listeners.filter((candidate) => candidate !== listener);
                popStateListeners = popStateListeners.filter((candidate) => candidate !== listener);
            }),
            location: { href: "https://play.example.com/@/room" },
        });
    });

    afterEach(() => {
        mocks.frame = undefined;
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    async function freshIndex() {
        vi.resetModules();
        return (await import("./index")) as unknown as {
            default: AdminModuleLike;
            requestOrbitPage(intent: string, params?: Record<string, string>): boolean;
            openOrbitMembership(userUuid: string): boolean;
            notifyOrbitChanged(topic: string): void;
            openAdminModalFromMenu(): void;
            openOrbitPage(path: string): void;
        };
    }

    function fromOrbit(data: unknown, source: unknown = frame, origin = ADMIN) {
        for (const listener of listeners) listener({ data, source, origin } as MessageEvent<unknown>);
    }

    /** The room revision the game sent Orbit in its last init message. */
    function lastInitRevision(): string {
        const inits = frame.postMessage.mock.calls
            .map((call) => call[0] as { type: string; roomRevision: string })
            .filter((message) => message.type === "orbit-bridge-init");
        return inits[inits.length - 1].roomRevision;
    }

    function waitingDeviceLink() {
        const stored = new Map([["deviceLink", JSON.stringify({ secret: "s".repeat(43), at: Date.now() })]]);
        vi.stubGlobal("sessionStorage", {
            getItem: (key: string) => stored.get(key) ?? null,
            setItem: (key: string, value: string) => stored.set(key, value),
            removeItem: (key: string) => stored.delete(key),
        });
        return stored;
    }

    const openedPages = () =>
        mocks.modalIframeSet.mock.calls
            .map((call) => call[0] as { src: string } | null)
            .filter((event) => event !== null)
            .map((event) => new URL(event.src).searchParams.get("redirect"));

    it("opens a device's link page again after a connection lost before Orbit was up, and then drops it", async () => {
        const stored = waitingDeviceLink();
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        await vi.advanceTimersByTimeAsync(3000);
        expect(openedPages()).toEqual(["/admin/devices/link"]);

        // The room is rebuilt before the frame loaded
        index.default.destroy();
        expect(stored.has("deviceLink")).toBe(true);
        index.default.init({}, { ...(makeOptions() as object), reconnecting: true });
        await vi.advanceTimersByTimeAsync(3000);
        expect(openedPages()).toEqual(["/admin/devices/link", "/admin/devices/link"]);

        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] });
        expect(stored.has("deviceLink")).toBe(false);

        // Once handed over, the next reconnect brings Orbit back as it was, with no secret sent again
        const token = makeAccessTokenJwt();
        mocks.getAuthToken.mockReturnValue(token);
        mocks.modalIframeSet.mockClear();
        index.default.destroy();
        index.default.init({}, { ...(makeOptions(token) as object), reconnecting: true });
        await vi.advanceTimersByTimeAsync(5000);
        const resumed = mocks.modalIframeSet.mock.calls.flatMap((call) =>
            call[0] ? [call[0] as { src: string }] : []
        );
        expect(resumed.map((event) => new URL(event.src).searchParams.get("resume"))).toEqual(["1"]);
        expect(resumed[0].src).not.toContain("s".repeat(43));
    });

    it.each(["closes Orbit", "goes to another page"])(
        "drops a device's link when the person %s before it is up",
        async (left) => {
            let onVisibility: ((visible: boolean) => void) | undefined;
            mocks.modalVisibilitySubscribe.mockImplementation(((callback: (visible: boolean) => void) => {
                onVisibility = callback;
                return vi.fn();
            }) as unknown as () => ReturnType<typeof vi.fn>);
            const stored = waitingDeviceLink();
            const index = await freshIndex();
            index.default.init({}, makeOptions());
            await vi.advanceTimersByTimeAsync(3000);
            expect(stored.has("deviceLink")).toBe(true);

            if (left === "closes Orbit") onVisibility?.(false);
            else index.openOrbitPage("/admin/profile");

            expect(stored.has("deviceLink")).toBe(false);
        }
    );

    it("opens Orbit for a page request, and sends it only once Orbit has signed in and is ready", async () => {
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);

        expect(index.requestOrbitPage("new-universe")).toBe(true);
        expect(mocks.orbitOpened).toHaveBeenLastCalledWith({ source: "link" });
        expect(frame.postMessage).not.toHaveBeenCalled();

        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: ["navigate", "event"] });
        const revision = lastInitRevision();
        expect(revision).toMatch(/^rev-/);

        expect(frame.postMessage).toHaveBeenNthCalledWith(
            1,
            {
                type: "orbit-bridge-init",
                version: 1,
                roomRevision: revision,
                capabilities: [
                    "navigate",
                    "event",
                    "view",
                    "profile",
                    "invite",
                    "message",
                    "open-link",
                    "history",
                    "open-artifact",
                    "open-artifacts-list",
                    "email-invitation",
                ],
                view: "compact",
                maxNameLength: 25,
            },
            ADMIN
        );
        expect(frame.postMessage).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ type: "orbit-navigate", intent: "new-universe", roomRevision: revision }),
            ADMIN
        );
    });

    it("opens a player's profile with the membership sheet when their card's membership button is tapped", async () => {
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);

        expect(index.openOrbitMembership("ali@example.com")).toBe(true);
        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: ["navigate", "event"] });
        expect(frame.postMessage).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({
                type: "orbit-navigate",
                intent: "user-profile",
                params: { userUuid: "ali@example.com", sheet: "membership" },
            }),
            ADMIN
        );
    });

    it("cannot open a player's membership sheet when Orbit cannot be opened", async () => {
        const index = await freshIndex();
        expect(index.openOrbitMembership("ali@example.com")).toBe(false);
    });

    it("ignores a ready message from another window or origin", async () => {
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        index.requestOrbitPage("new-universe");

        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] }, { postMessage: vi.fn() });
        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] }, frame, "https://evil.example.com");

        expect(frame.postMessage).not.toHaveBeenCalled();
    });

    it("starts a new visit on every reconnect, so an earlier Orbit frame's revision no longer applies", async () => {
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        index.openAdminModalFromMenu();
        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] });
        const first = lastInitRevision();

        index.default.destroy();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        index.openAdminModalFromMenu();
        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] });
        const second = lastInitRevision();

        expect(first).toMatch(/^rev-/);
        expect(second).toMatch(/^rev-/);
        expect(second).not.toBe(first);
    });

    it("doesn't wake a closed Orbit for a refresh hint", async () => {
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        index.notifyOrbitChanged("universes");
        expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(true);
        expect(frame.postMessage).not.toHaveBeenCalled();
    });

    it("can't ask for a page before the integration is set up (a guest)", async () => {
        const index = await freshIndex();
        expect(index.requestOrbitPage("new-universe")).toBe(false);
        expect(mocks.modalIframeSet).not.toHaveBeenCalled();
    });

    async function openAndRename(name: string, revision?: string) {
        let onVisibility: ((visible: boolean) => void) | undefined;
        mocks.modalVisibilitySubscribe.mockImplementation(((callback: (visible: boolean) => void) => {
            onVisibility = callback;
            return vi.fn();
        }) as unknown as () => ReturnType<typeof vi.fn>);
        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        index.openAdminModalFromMenu();
        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] });
        fromOrbit({ type: "orbit-profile-changed", version: 1, roomRevision: revision ?? lastInitRevision(), name });
        return () => onVisibility?.(false);
    }

    it("shows a name saved in Orbit once Orbit closes, by rejoining the room as a rename in the game does", async () => {
        mocks.playerName = "Khalid";
        const close = await openAndRename("  Khalid A  ");
        expect(mocks.rejoinCurrentRoom).not.toHaveBeenCalled();
        close();
        expect(mocks.setPlayerName).toHaveBeenCalledWith("Khalid A");
        expect(mocks.rejoinCurrentRoom).toHaveBeenCalledTimes(1);
        // Orbit already has it; the device keeps a copy so it never comes back with an older name (#1192).
        expect(mocks.setLocalName).toHaveBeenCalledWith("Khalid A", true);
    });

    it("doesn't rejoin for the same name, a name the game refuses, or another visit's frame", async () => {
        mocks.playerName = "Khalid";
        (await openAndRename("Khalid"))();
        (await openAndRename("x".repeat(40)))();
        (await openAndRename("Someone", "rev-from-an-earlier-visit-0000"))();
        expect(mocks.setPlayerName).not.toHaveBeenCalled();
        expect(mocks.rejoinCurrentRoom).not.toHaveBeenCalled();
    });

    describe("profile links Orbit asks the game to show", () => {
        const ABOUT = "https://mishari.example/about";
        const LINKEDIN = "https://www.linkedin.com/in/mishari";

        async function openOrbit() {
            const index = await freshIndex();
            index.default.init({}, makeOptions());
            vi.advanceTimersByTime(3000);
            index.openAdminModalFromMenu();
            fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] });
            mocks.modalVisibilitySet.mockClear();
            mocks.profileLinksOpeningHere.mockClear();
            mocks.openProfileLinkHere.mockClear();
            return lastInitRevision();
        }

        const check = (roomRevision: string) => ({
            type: "orbit-check-links",
            version: 1,
            requestId: "links-1",
            roomRevision,
            urls: [ABOUT, LINKEDIN],
        });

        it("says it can, and answers which links open in its window", async () => {
            const revision = await openOrbit();
            const init = frame.postMessage.mock.calls.find((call) => call[0].type === "orbit-bridge-init");
            expect(init?.[0].capabilities).toContain("open-link");

            fromOrbit(check(revision));
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.profileLinksOpeningHere).toHaveBeenCalledWith([ABOUT, LINKEDIN]);
            expect(frame.postMessage).toHaveBeenLastCalledWith(
                { type: "orbit-links", version: 1, requestId: "links-1", roomRevision: revision, openHere: [ABOUT] },
                ADMIN
            );
        });

        it("opens a link in its window and leaves Orbit open behind it", async () => {
            const revision = await openOrbit();
            fromOrbit({ type: "orbit-open-link", version: 1, roomRevision: revision, url: ABOUT });
            expect(mocks.openProfileLinkHere).toHaveBeenCalledWith(ABOUT);
            expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(false);
        });

        it("opens one of your artifacts in its window, from Orbit's Your artifacts, and leaves Orbit behind it", async () => {
            const revision = await openOrbit();
            const init = frame.postMessage.mock.calls.find((call) => call[0].type === "orbit-bridge-init");
            expect(init?.[0].capabilities).toContain("open-artifact");
            mocks.openArtifactFromCard.mockClear();
            const open = {
                type: "orbit-open-artifact",
                version: 1,
                roomRevision: revision,
                id: "11111111-1111-4111-8111-11111111ABCD",
                title: "Tip calculator",
                kind: "app",
                artifactVersion: 3,
                maker: "Scout",
            };
            fromOrbit(open);
            expect(mocks.openArtifactFromCard).toHaveBeenCalledWith(
                {
                    id: "11111111-1111-4111-8111-11111111abcd",
                    version: 3,
                    title: "Tip calculator",
                    kind: "app",
                    maker: "Scout",
                },
                undefined
            );
            expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(false);
            fromOrbit({ ...open, roomRevision: "rev-from-an-earlier-visit-0000" });
            expect(mocks.openArtifactFromCard).toHaveBeenCalledTimes(1);
        });

        it("opens Your artifacts in its window, from Orbit's View all, and leaves Orbit behind it", async () => {
            const revision = await openOrbit();
            const init = frame.postMessage.mock.calls.find((call) => call[0].type === "orbit-bridge-init");
            expect(init?.[0].capabilities).toContain("open-artifacts-list");
            mocks.openYourArtifacts.mockClear();
            fromOrbit({ type: "orbit-open-artifacts-list", version: 1, roomRevision: revision });
            expect(mocks.openYourArtifacts).toHaveBeenCalledTimes(1);
            expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(false);
            fromOrbit({
                type: "orbit-open-artifacts-list",
                version: 1,
                roomRevision: "rev-from-an-earlier-visit-0000",
            });
            expect(mocks.openYourArtifacts).toHaveBeenCalledTimes(1);
        });

        it("ignores both from another visit's frame", async () => {
            await openOrbit();
            fromOrbit(check("rev-from-an-earlier-visit-0000"));
            fromOrbit({
                type: "orbit-open-link",
                version: 1,
                roomRevision: "rev-from-an-earlier-visit-0000",
                url: ABOUT,
            });
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.profileLinksOpeningHere).not.toHaveBeenCalled();
            expect(mocks.openProfileLinkHere).not.toHaveBeenCalled();
        });
    });

    describe("asking the game to invite or message someone", () => {
        async function openOrbit() {
            const index = await freshIndex();
            index.default.init({}, makeOptions());
            vi.advanceTimersByTime(3000);
            index.openAdminModalFromMenu();
            fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] });
            mocks.modalVisibilitySet.mockClear();
            return lastInitRevision();
        }

        const invite = (roomRevision: string, uuid = "uuid-ali") => ({
            type: "orbit-invite-person",
            version: 1,
            roomRevision,
            uuid,
            name: "Ali",
        });
        const message = (roomRevision: string, chatId = "@ali:chat.example.com") => ({
            type: "orbit-message-person",
            version: 1,
            roomRevision,
            uuid: "uuid-ali",
            name: "Ali",
            chatId,
        });

        /** The invite and the chat wait on the room's connection, so they happen a moment after the request. */
        const settle = () => vi.advanceTimersByTimeAsync(0);

        it("invites them and closes Orbit, as a tap on Invite in the People tab does", async () => {
            const revision = await openOrbit();
            fromOrbit(invite(revision));
            await settle();
            expect(mocks.ring).toHaveBeenCalledWith("uuid-ali", "Ali");
            expect(mocks.modalVisibilitySet).toHaveBeenCalledWith(false);
        });

        it("opens their chat and closes Orbit", async () => {
            const revision = await openOrbit();
            fromOrbit(message(revision));
            await settle();
            expect(mocks.openDirectChatRoom).toHaveBeenCalledWith("@ali:chat.example.com");
            expect(mocks.modalVisibilitySet).toHaveBeenCalledWith(false);
        });

        describe("after a name saved in Orbit, which rejoins the room as Orbit closes", () => {
            const order: string[] = [];
            let connect: (connected: boolean) => void;

            async function renameThenOpen() {
                order.length = 0;
                mocks.playerName = "Khalid";
                let onVisibility: ((visible: boolean) => void) | undefined;
                mocks.modalVisibilitySubscribe.mockImplementation(((callback: (visible: boolean) => void) => {
                    onVisibility = callback;
                    return vi.fn();
                }) as unknown as () => ReturnType<typeof vi.fn>);
                // Closing Orbit sets the store to hidden, which tells the module Orbit closed (and applies the new name).
                mocks.modalVisibilitySet.mockImplementation(((visible: boolean) => {
                    order.push(`modal ${visible ? "shown" : "hidden"}`);
                    if (!visible) onVisibility?.(false);
                }) as unknown as () => void);
                mocks.rejoinCurrentRoom.mockImplementation(() => {
                    order.push("rejoin");
                });
                // The old connection is gone after the rejoin; the new one arrives when `connect` is called.
                mocks.whenConnected.mockImplementationOnce(
                    () =>
                        new Promise<boolean>((resolve) => {
                            order.push("waiting for the new connection");
                            connect = resolve;
                        })
                );
                mocks.ring.mockImplementation(() => {
                    order.push("ring");
                    return Promise.resolve(true);
                });
                mocks.openDirectChatRoom.mockImplementation(() => {
                    order.push("open chat");
                    return Promise.resolve();
                });
                const revision = await openOrbit();
                fromOrbit({ type: "orbit-profile-changed", version: 1, roomRevision: revision, name: "Khalid A" });
                return revision;
            }

            it("rings only once the new connection is up, not on the one the rejoin closed", async () => {
                const revision = await renameThenOpen();
                fromOrbit(invite(revision));
                await settle();
                expect(order.slice(-3)).toEqual(["modal hidden", "rejoin", "waiting for the new connection"]);
                expect(mocks.ring).not.toHaveBeenCalled();

                connect(true);
                await settle();
                expect(order.at(-1)).toBe("ring");
                expect(mocks.ring).toHaveBeenCalledWith("uuid-ali", "Ali");
            });

            it("still tries the invite after the wait times out, and ring reports the failure itself", async () => {
                const revision = await renameThenOpen();
                fromOrbit(invite(revision));
                await settle();
                expect(mocks.ring).not.toHaveBeenCalled();

                // No connection within the wait: `ring` fails by itself (and shows its "failed" toast).
                connect(false);
                await settle();
                expect(order.at(-1)).toBe("ring");
                expect(mocks.ring).toHaveBeenCalledWith("uuid-ali", "Ali");
            });

            it("still opens their chat after the wait times out, as the chat connection survives a rejoin", async () => {
                const revision = await renameThenOpen();
                fromOrbit(message(revision));
                await settle();
                expect(mocks.openDirectChatRoom).not.toHaveBeenCalled();

                connect(false);
                await settle();
                expect(order.at(-1)).toBe("open chat");
            });

            it("opens their chat once the new connection is up", async () => {
                const revision = await renameThenOpen();
                fromOrbit(message(revision));
                await settle();
                expect(mocks.openDirectChatRoom).not.toHaveBeenCalled();

                connect(true);
                await settle();
                expect(order.at(-1)).toBe("open chat");
            });
        });

        it("ignores a request from another window, origin or visit, and a malformed one", async () => {
            const revision = await openOrbit();
            fromOrbit(invite(revision), { postMessage: vi.fn() });
            fromOrbit(invite(revision), frame, "https://evil.example.com");
            fromOrbit(invite("rev-from-an-earlier-visit-0000"));
            fromOrbit(message(revision, "not a matrix id"));
            fromOrbit({ ...invite(revision), uuid: "" });
            fromOrbit({ ...invite(revision), version: 2 });
            await settle();
            expect(mocks.ring).not.toHaveBeenCalled();
            expect(mocks.openDirectChatRoom).not.toHaveBeenCalled();
            expect(mocks.modalVisibilitySet).not.toHaveBeenCalled();
        });

        it("never invites yourself or someone you blocked, and never opens a chat with yourself", async () => {
            const revision = await openOrbit();
            fromOrbit(invite(revision, "uuid-me"));
            mocks.isBlackListed.mockReturnValueOnce(true);
            fromOrbit(invite(revision));
            fromOrbit(message(revision, "@me:chat.example.com"));
            await settle();
            expect(mocks.ring).not.toHaveBeenCalled();
            expect(mocks.openDirectChatRoom).not.toHaveBeenCalled();
        });
    });

    // Opens Orbit from a button, closes it, and returns what has focus then. `byKeyboard` is what :focus-visible says
    // of the button when Orbit opens (a click or tap leaves it false; Enter or Space on the button makes it true).
    async function focusAfterOrbitCloses(
        byKeyboard: boolean
    ): Promise<{ button: HTMLElement; focused: Element | null }> {
        let onVisibility: ((visible: boolean) => void) | undefined;
        mocks.modalVisibilitySubscribe.mockImplementation(((callback: (visible: boolean) => void) => {
            onVisibility = callback;
            return vi.fn();
        }) as unknown as () => ReturnType<typeof vi.fn>);
        const button = document.createElement("button");
        document.body.append(button);
        button.focus();
        const matches = button.matches.bind(button);
        button.matches = (selector: string) => (selector === ":focus-visible" ? byKeyboard : matches(selector));

        const index = await freshIndex();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        index.openAdminModalFromMenu();
        (document.activeElement as HTMLElement | null)?.blur();

        onVisibility?.(false);
        return { button, focused: document.activeElement };
    }

    it("gives focus back to the control the keyboard used to open Orbit when Orbit closes", async () => {
        const { button, focused } = await focusAfterOrbitCloses(true);
        expect(focused).toBe(button);
        button.remove();
    });

    it("leaves the focus free when a click or tap opened Orbit, so Enter opens Express and not Orbit again", async () => {
        const { button, focused } = await focusAfterOrbitCloses(false);
        expect(focused).not.toBe(button);
        button.remove();
    });
});

describe("Orbit and the Back button (1C)", () => {
    const ADMIN = "https://admin.example.com";
    let frame: { postMessage: ReturnType<typeof vi.fn> };
    let listeners: ((event: MessageEvent<unknown>) => void)[];
    let popStateListeners: ((event: PopStateEvent) => void)[];
    let onVisibility: ((visible: boolean) => void) | undefined;
    let fakeHistory: ReturnType<typeof makeHistory>;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        mocks.isLogged.mockReturnValue(true);
        frame = { postMessage: vi.fn() };
        mocks.frame = frame;
        listeners = [];
        popStateListeners = [];
        onVisibility = undefined;
        mocks.modalVisibilitySubscribe.mockImplementation(((callback: (visible: boolean) => void) => {
            onVisibility = callback;
            return vi.fn();
        }) as unknown as () => ReturnType<typeof vi.fn>);
        mocks.fullScreen.reset();
        fakeHistory = makeHistory();
        vi.stubGlobal("history", fakeHistory);
        vi.stubGlobal("window", {
            addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                if (type === "message") listeners.push(listener as (event: MessageEvent<unknown>) => void);
                if (type === "popstate") popStateListeners.push(listener as (event: PopStateEvent) => void);
            }),
            removeEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                listeners = listeners.filter((candidate) => candidate !== listener);
                popStateListeners = popStateListeners.filter((candidate) => candidate !== listener);
            }),
            location: { href: "https://play.example.com/@/room" },
        });
    });

    afterEach(() => {
        mocks.frame = undefined;
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    type Index = {
        default: AdminModuleLike;
        openAdminModalFromMenu(): void;
        openOrbitPage(path: string): void;
        requestOrbitPage(intent: string): boolean;
    };

    async function openedIndex(): Promise<Index> {
        vi.resetModules();
        const index = (await import("./index")) as unknown as Index;
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        index.openAdminModalFromMenu();
        return index;
    }

    function fromOrbit(data: unknown) {
        for (const listener of listeners)
            listener({ data, source: frame, origin: ADMIN } as unknown as MessageEvent<unknown>);
    }

    function backPressed() {
        fakeHistory.back();
        for (const listener of popStateListeners) listener({ state: fakeHistory.state } as PopStateEvent);
    }

    /** What the game does when the modal goes (the X, Escape, WA.ui.modal.closeModal): the visibility store flips. */
    function modalClosedByGame() {
        onVisibility?.(false);
    }

    it("adds one history entry when Orbit opens, forgets held movement, and starts compact", async () => {
        await openedIndex();
        expect(fakeHistory.pushState).toHaveBeenCalledTimes(1);
        expect(fakeHistory.state).toEqual({ orbit: true, orbitVisit: expect.any(String) });
        expect(mocks.clearHeldMovement).toHaveBeenCalledTimes(1);
        expect(mocks.fullScreen.set).toHaveBeenCalledWith(false);
    });

    it("closes Orbit on Back and stays in the room", async () => {
        await openedIndex();
        backPressed();
        expect(mocks.modalVisibilitySet).toHaveBeenCalledWith(false);
        // The entry Back took away isn't taken away again.
        expect(fakeHistory.back).toHaveBeenCalledTimes(1);
    });

    it("closes a new opening when Back reaches an older Orbit marker, then skips that stale marker", async () => {
        // A child iframe navigation can consume the close-time history.back(), leaving its parent's marker behind.
        fakeHistory.pushState({ orbit: true, orbitVisit: "an-earlier-opening" });
        await openedIndex();
        expect(fakeHistory.state).not.toEqual({ orbit: true, orbitVisit: "an-earlier-opening" });
        mocks.modalVisibilitySet.mockClear();

        backPressed();

        expect(mocks.modalVisibilitySet).toHaveBeenCalledWith(false);
        expect(fakeHistory.back).toHaveBeenCalledTimes(2);
        expect(fakeHistory.state).toBeNull();
    });

    it("does not close for a popstate still within the current opening", async () => {
        await openedIndex();
        mocks.modalVisibilitySet.mockClear();

        for (const listener of popStateListeners) listener({ state: fakeHistory.state } as PopStateEvent);

        expect(mocks.modalVisibilitySet).not.toHaveBeenCalled();
        expect(fakeHistory.back).not.toHaveBeenCalled();
    });

    it("takes its entry out of the history when Orbit is closed any other way", async () => {
        await openedIndex();
        modalClosedByGame();
        expect(fakeHistory.go).toHaveBeenCalledWith(-1);
        expect(fakeHistory.state).toBeNull();
        // Opening again adds a fresh entry.
        mocks.modalVisibilitySubscribe.mockClear();
    });

    it("steps over an entry left behind by an earlier visit", async () => {
        const index = await openedIndex();
        index.default.destroy();
        // The room changed with Orbit open: the entry stays, and Back on it is stepped over.
        expect(fakeHistory.back).not.toHaveBeenCalled();
        index.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        mocks.modalVisibilitySet.mockClear();
        for (const listener of popStateListeners) listener({ state: { orbit: true } } as PopStateEvent);
        expect(fakeHistory.back).toHaveBeenCalledTimes(1);
        // Stepping over it neither opens nor closes Orbit.
        expect(mocks.modalVisibilitySet).not.toHaveBeenCalled();
    });

    async function holds(): Promise<boolean> {
        const { orbitHoldsHistoryStore } = await import("../../Stores/OrbitHistoryStore");
        return get(orbitHoldsHistoryStore);
    }

    it("holds the top of the history while open, and after closing until the step back lands", async () => {
        await openedIndex();
        expect(await holds()).toBe(true);
        modalClosedByGame();
        // The chat waits: a step it added now would be walked back with Orbit's.
        expect(await holds()).toBe(true);
        for (const listener of popStateListeners) listener({ state: fakeHistory.state } as PopStateEvent);
        expect(await holds()).toBe(false);
    });

    it("lets go once the walk back ends, even when the room never shows", async () => {
        await openedIndex();
        modalClosedByGame();
        vi.advanceTimersByTime(100);
        expect(await holds()).toBe(true);
        vi.advanceTimersByTime(1000);
        expect(await holds()).toBe(false);
    });

    it("lets go at once when Back closed Orbit", async () => {
        await openedIndex();
        backPressed();
        expect(await holds()).toBe(false);
    });

    it("lets go when the room changes with Orbit open", async () => {
        const index = await openedIndex();
        index.default.destroy();
        expect(await holds()).toBe(false);
    });

    /** A page Orbit loads in its frame: a step with the same state for the page around it. */
    function orbitPageLoaded() {
        fakeHistory.pushState(fakeHistory.state);
    }

    /** The page hears a popstate only when a move changes its own state, as with a frame's steps in a browser. */
    function hearMoves() {
        fakeHistory.onTraverse = (before, after) => {
            if (before === after) return;
            for (const listener of popStateListeners) listener({ state: after } as PopStateEvent);
        };
    }

    function orbitSays(step: number) {
        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: [] });
        const init = frame.postMessage.mock.calls.find((call) => call[0].type === "orbit-bridge-init");
        fromOrbit({ type: "orbit-history", version: 1, roomRevision: init?.[0].roomRevision, step });
    }

    it("closing walks back over the steps Orbit's pages added, in one go", async () => {
        hearMoves();
        await openedIndex();
        orbitPageLoaded();
        orbitPageLoaded();
        orbitSays(2);
        modalClosedByGame();
        expect(fakeHistory.go).toHaveBeenCalledWith(-3);
        expect(fakeHistory.index).toBe(0);
        expect(await holds()).toBe(false);
        vi.advanceTimersByTime(1000);
        expect(fakeHistory.back).not.toHaveBeenCalled();
    });

    it("with the room first in the history, keeps stepping back until it shows (an Orbit that says nothing)", async () => {
        hearMoves();
        await openedIndex();
        orbitPageLoaded();
        orbitPageLoaded();
        modalClosedByGame();
        expect(fakeHistory.go).toHaveBeenCalledWith(-1);
        expect(fakeHistory.index).toBe(2);
        expect(await holds()).toBe(true);
        vi.advanceTimersByTime(150);
        vi.advanceTimersByTime(150);
        expect(fakeHistory.index).toBe(0);
        expect(await holds()).toBe(false);
        vi.advanceTimersByTime(1000);
        expect(fakeHistory.back).toHaveBeenCalledTimes(2);
    });

    it("with something before the room, goes back only as far as Orbit said", async () => {
        hearMoves();
        fakeHistory.pushState({ somewhereElse: true });
        await openedIndex();
        orbitPageLoaded();
        orbitPageLoaded();
        orbitSays(1);
        modalClosedByGame();
        expect(fakeHistory.go).toHaveBeenCalledWith(-2);
        vi.advanceTimersByTime(1000);
        // One page's step stays behind rather than risk going past the room.
        expect(fakeHistory.back).not.toHaveBeenCalled();
        expect(fakeHistory.index).toBe(2);
        expect(await holds()).toBe(false);
    });

    it("after Back inside Orbit, goes back only over the steps below the page it is on", async () => {
        hearMoves();
        fakeHistory.pushState({ somewhereElse: true });
        await openedIndex();
        orbitPageLoaded();
        orbitPageLoaded();
        orbitPageLoaded();
        orbitSays(3);
        fakeHistory.back();
        // Orbit hears its own popstate and says the step it is on now, not the most it reached.
        orbitSays(2);
        modalClosedByGame();
        expect(fakeHistory.go).toHaveBeenCalledWith(-3);
        expect(fakeHistory.index).toBe(1);
    });

    it("never walks back more steps than the history holds", async () => {
        hearMoves();
        fakeHistory.pushState({ somewhereElse: true });
        await openedIndex();
        orbitPageLoaded();
        orbitSays(50);
        modalClosedByGame();
        expect(fakeHistory.go).toHaveBeenCalledWith(-2);
        expect(fakeHistory.index).toBe(1);
    });

    it("ignores Orbit's number for another visit", async () => {
        hearMoves();
        fakeHistory.pushState({ somewhereElse: true });
        await openedIndex();
        orbitPageLoaded();
        fromOrbit({ type: "orbit-history", version: 1, roomRevision: "rev-another-visit-0000", step: 1 });
        modalClosedByGame();
        expect(fakeHistory.go).toHaveBeenCalledWith(-1);
    });

    it("tells Orbit which view it is in when the game's maximise button changes it", async () => {
        await openedIndex();
        fromOrbit({ type: "orbit-bridge-ready", version: 1, capabilities: ["navigate", "event", "view"] });
        expect(frame.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ type: "orbit-bridge-init", view: "compact" }),
            ADMIN
        );

        mocks.fullScreen.update((full) => !full);
        expect(frame.postMessage).toHaveBeenLastCalledWith({ type: "orbit-view", version: 1, view: "full" }, ADMIN);
        mocks.fullScreen.update((full) => !full);
        expect(frame.postMessage).toHaveBeenLastCalledWith({ type: "orbit-view", version: 1, view: "compact" }, ADMIN);
    });

    it("never changes the view because the frame asked", async () => {
        await openedIndex();
        fromOrbit({ type: "orbit-view-request", version: 1, view: "full" });
        expect(mocks.fullScreen.value).toBe(false);
    });

    it("keeps one history entry and the launcher when switching Orbit to another page", async () => {
        const index = await openedIndex();
        index.openOrbitPage("/admin/profile");
        expect(fakeHistory.pushState).toHaveBeenCalledTimes(1);
        expect(fakeHistory.back).not.toHaveBeenCalled();
        expect(fakeHistory.state).toEqual({ orbit: true, orbitVisit: expect.any(String) });
    });

    it("keeps the live frame window and full-screen view when changing Orbit pages", async () => {
        const index = await openedIndex();
        mocks.fullScreen.set(true);
        mocks.modalIframeWindowSet.mockClear();
        mocks.modalVisibilitySet.mockClear();

        index.openOrbitPage("/admin/profile");

        // Svelte batches visibility changes in one turn: false -> true never remounts Modal. The existing WindowProxy
        // must remain registered for the replacement page's sign-in handshake and bridge ready message.
        expect(mocks.modalIframeWindowSet).not.toHaveBeenCalledWith(null);
        expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(false);
        expect(mocks.fullScreen.value).toBe(true);
    });
});

describe("Signing Orbit in when the OIDC access token has run out", () => {
    const ADMIN = "https://admin.example.com";
    let frame: { postMessage: ReturnType<typeof vi.fn> };
    let listeners: ((event: MessageEvent<unknown>) => void)[];
    let onlineListeners: (() => void)[];
    let online: boolean;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        mocks.pusherGet.mockReset();
        mocks.isLogged.mockReturnValue(true);
        mocks.getAuthToken.mockReturnValue("game-token");
        frame = { postMessage: vi.fn() };
        mocks.frame = frame;
        listeners = [];
        onlineListeners = [];
        online = true;
        vi.stubGlobal("navigator", {
            get onLine() {
                return online;
            },
        });
        vi.stubGlobal("window", {
            addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                if (type === "message") listeners.push(listener as (event: MessageEvent<unknown>) => void);
                if (type === "online") onlineListeners.push(listener as () => void);
            }),
            removeEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                listeners = listeners.filter((candidate) => candidate !== listener);
                onlineListeners = onlineListeners.filter((candidate) => candidate !== listener);
            }),
            location: { href: "https://play.example.com/@/room" },
        });
    });

    /** What the game told Orbit, without the "still getting it" words. */
    const answers = () =>
        frame.postMessage.mock.calls
            .map(([message]) => message as { type: string })
            .filter((message) => message.type !== "orbit-auth-wait-v2");

    /** A /me request that never got an answer, as axios reports it (no connection, a timeout). */
    const noAnswer = () => Object.assign(new Error("Network Error"), { isAxiosError: true });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    const nowSeconds = () => Math.floor(Date.now() / 1000);

    /** A /me answer as the pusher sends it, which the real MeResponse parser accepts. */
    function meAnswer(authToken: string) {
        return {
            data: {
                status: "ok",
                authToken,
                userUuid: "user-1",
                isCharacterTexturesValid: true,
                isCompanionTextureValid: true,
            },
        };
    }

    /** A /me answer the test releases when it wants to. */
    function pendingMe() {
        let resolve: (value: unknown) => void = () => {};
        mocks.pusherGet.mockImplementationOnce(
            () =>
                new Promise((done) => {
                    resolve = done;
                })
        );
        return (authToken: string) => resolve(meAnswer(authToken));
    }

    function orbitSends(refresh?: boolean) {
        const data = {
            type: "orbit-auth-ready-v2",
            version: 2,
            nonce: "n".repeat(16),
            ...(refresh ? { refresh } : {}),
        };
        for (const listener of listeners)
            listener({ data, source: frame, origin: ADMIN } as unknown as MessageEvent<unknown>);
    }

    async function openedWith(gameToken: string) {
        vi.resetModules();
        const index = (await import("./index")) as { default: AdminModuleLike };
        // The game keeps the same token it hands the module, and whatever a renewal saves.
        mocks.getAuthToken.mockReturnValue(gameToken);
        mocks.setAuthToken.mockImplementation((token: string) => mocks.getAuthToken.mockReturnValue(token));
        index.default.init({}, makeOptions(gameToken));
        vi.advanceTimersByTime(3000);
        return index;
    }

    async function orbitAsks(refresh?: boolean) {
        orbitSends(refresh);
        // The answer comes after the (possible) renewal.
        await vi.runAllTimersAsync();
    }

    it("answers with the token it has while that token is still good", async () => {
        const good = makeOidcToken(nowSeconds() + 3600);
        await openedWith(makeAccessTokenJwt(good));
        await orbitAsks();
        expect(mocks.pusherGet).not.toHaveBeenCalled();
        expect(frame.postMessage).toHaveBeenCalledWith(
            { type: "orbit-auth-token-v2", version: 2, nonce: "n".repeat(16), accessToken: good },
            ADMIN
        );
    });

    it("renews an expired token through /me before answering, and keeps the renewed one", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        const renewedGameToken = makeAccessTokenJwt(renewed);
        mocks.pusherGet.mockResolvedValue(meAnswer(renewedGameToken));
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.pusherGet).toHaveBeenCalledWith("me", {
            timeout: 10_000,
            params: { token: makeAccessTokenJwt(expired), playUri: "https://play.example.com/@/room" },
        });
        expect(mocks.setAuthToken).toHaveBeenCalledWith(renewedGameToken);
        expect(frame.postMessage).toHaveBeenCalledWith(expect.objectContaining({ accessToken: renewed }), ADMIN);

        // The next time Orbit asks, the renewed token is the one it has, with no second trip to /me.
        mocks.pusherGet.mockClear();
        frame.postMessage.mockClear();
        await orbitAsks();
        expect(mocks.pusherGet).not.toHaveBeenCalled();
        expect(frame.postMessage).toHaveBeenCalledWith(expect.objectContaining({ accessToken: renewed }), ADMIN);
    });

    it("renews when Orbit says the token was refused, even if it doesn't look expired", async () => {
        const opaque = makeOidcToken();
        const renewed = makeOidcToken(nowSeconds() + 3600);
        mocks.pusherGet.mockResolvedValue(meAnswer(makeAccessTokenJwt(renewed)));
        await openedWith(makeAccessTokenJwt(opaque));
        await orbitAsks(true);
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        // The pusher is told to renew even though the provider may still accept the old token.
        expect(mocks.pusherGet).toHaveBeenCalledWith("me", {
            timeout: 10_000,
            params: { token: makeAccessTokenJwt(opaque), playUri: "https://play.example.com/@/room", refresh: "true" },
        });
        expect(frame.postMessage).toHaveBeenCalledWith(expect.objectContaining({ accessToken: renewed }), ADMIN);
    });

    it("tells Orbit at once that it is working on it, and again each time it waits to try again", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        mocks.pusherGet.mockRejectedValueOnce(noAnswer());
        const release = pendingMe();
        await openedWith(makeAccessTokenJwt(expired));
        orbitSends();
        expect(frame.postMessage).toHaveBeenCalledWith(
            { type: "orbit-auth-wait-v2", version: 2, nonce: "n".repeat(16) },
            ADMIN
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(frame.postMessage).toHaveBeenCalledTimes(2);
        // The second try, a second later.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(mocks.pusherGet).toHaveBeenCalledTimes(2);
        release(makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600)));
        await vi.runAllTimersAsync();
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-token-v2" })]);
    });

    it("never hands Orbit a token that ran out: it tries again while /me gets no answer, then says it can't", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        mocks.pusherGet.mockRejectedValue(noAnswer());
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.setAuthToken).not.toHaveBeenCalled();
        // 1, 2, 4 and 8 seconds, then every 15, for a minute.
        expect(mocks.pusherGet.mock.calls.length).toBeGreaterThanOrEqual(7);
        expect(answers()).toEqual([{ type: "orbit-auth-failed-v2", version: 2, nonce: "n".repeat(16) }]);
    });

    it("signs Orbit in by itself once /me answers again", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        mocks.pusherGet
            .mockRejectedValueOnce(noAnswer())
            .mockRejectedValueOnce(Object.assign(noAnswer(), { response: { status: 502 } }))
            .mockResolvedValueOnce(meAnswer(makeAccessTokenJwt(renewed)));
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(3);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-token-v2", accessToken: renewed })]);
    });

    it("says it can't at once when the play server refuses the renewal", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        mocks.pusherGet.mockRejectedValue(Object.assign(noAnswer(), { response: { status: 401 } }));
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-failed-v2" })]);
    });

    it("waits for the connection while offline, without giving up, and renews as soon as it is back", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        mocks.pusherGet.mockRejectedValue(noAnswer());
        online = false;
        await openedWith(makeAccessTokenJwt(expired));
        orbitSends();
        // Five minutes offline: nothing given up, Orbit told every so often that the game is waiting.
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(answers()).toEqual([]);
        expect(frame.postMessage.mock.calls.length).toBeGreaterThan(10);

        mocks.pusherGet.mockResolvedValue(meAnswer(makeAccessTokenJwt(renewed)));
        online = true;
        for (const listener of [...onlineListeners]) listener();
        await vi.advanceTimersByTimeAsync(0);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-token-v2", accessToken: renewed })]);
    });

    it("hands over a token about to run out when /me answers with it unchanged", async () => {
        const nearlyOut = makeOidcToken(nowSeconds() + 30);
        const gameToken = makeAccessTokenJwt(nearlyOut);
        mocks.pusherGet.mockResolvedValue(meAnswer(gameToken));
        await openedWith(gameToken);
        await orbitAsks();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-token-v2", accessToken: nearlyOut })]);
    });

    /** A /me answer about the room with no token in it, as when the play server couldn't reach Orbit. */
    function roomError(code: string, type: "error" | "retry" = "error") {
        return {
            data: {
                status: "error",
                type,
                code,
                title: "Connection error",
                subtitle: "Something wrong happened while connecting!",
                details: "timeout",
                image: "",
                ...(type === "retry" ? { buttonTitle: "Retry", timeToRetry: 10_000, canRetryManual: true } : {}),
            },
        };
    }

    it("tries again when the play server couldn't reach Orbit, instead of saying it can't", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        mocks.pusherGet
            .mockResolvedValueOnce(roomError("ROOM_ACCESS_ERROR"))
            .mockResolvedValueOnce(meAnswer(makeAccessTokenJwt(renewed)));
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(2);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-token-v2", accessToken: renewed })]);
    });

    it("hands over a token about to run out when /me answers about the room without renewing it", async () => {
        const nearlyOut = makeOidcToken(nowSeconds() + 30);
        mocks.pusherGet.mockResolvedValue(roomError("ROOM_ACCESS_DENIED"));
        await openedWith(makeAccessTokenJwt(nearlyOut));
        await orbitAsks();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-token-v2", accessToken: nearlyOut })]);
    });

    it("says it can't when /me answers about the room and the token already ran out", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        mocks.pusherGet.mockResolvedValue(roomError("ROOM_ACCESS_DENIED"));
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-failed-v2" })]);
    });

    it("hands over a token that is still good even when the browser wrongly says it is offline", async () => {
        const good = makeOidcToken(nowSeconds() + 3600);
        online = false;
        await openedWith(makeAccessTokenJwt(good));
        await orbitAsks();
        expect(mocks.pusherGet).not.toHaveBeenCalled();
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-token-v2", accessToken: good })]);
    });

    it("stops trying for a request Orbit replaced with a new one", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        mocks.pusherGet.mockRejectedValueOnce(noAnswer()).mockResolvedValue(meAnswer(makeAccessTokenJwt(renewed)));
        await openedWith(makeAccessTokenJwt(expired));
        orbitSends();
        await vi.advanceTimersByTimeAsync(0);
        orbitSends();
        await vi.runAllTimersAsync();
        expect(answers()).toHaveLength(1);
    });

    it("keeps the renewed token a room that refuses the player sends along with its refusal", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        const renewedGameToken = makeAccessTokenJwt(renewed);
        mocks.pusherGet.mockResolvedValue({
            data: {
                status: "error",
                type: "error",
                title: "Members only",
                subtitle: "This place is only open to its members",
                code: "MEMBERS_ONLY",
                details: "Ask one of its admins to invite you, then come back.",
                authToken: renewedGameToken,
            },
        });
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.setAuthToken).toHaveBeenCalledWith(renewedGameToken);
        expect(frame.postMessage).toHaveBeenCalledWith(expect.objectContaining({ accessToken: renewed }), ADMIN);
    });

    describe("when joining a room", () => {
        async function gameTokenToJoinWith(gameToken: string) {
            vi.resetModules();
            const module = await import("./orbitAccessToken");
            return module.gameTokenToJoinWith(gameToken, "https://play.example.com/@/other-room", () => true);
        }

        it("renews an expired token first and joins with the renewed one", async () => {
            const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
            const renewed = makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600));
            mocks.getAuthToken.mockReturnValue(expired);
            mocks.setAuthToken.mockImplementation((token: string) => mocks.getAuthToken.mockReturnValue(token));
            mocks.pusherGet.mockResolvedValue(meAnswer(renewed));
            expect(await gameTokenToJoinWith(expired)).toBe(renewed);
            expect(mocks.pusherGet).toHaveBeenCalledWith("me", {
                timeout: 10_000,
                params: { token: expired, playUri: "https://play.example.com/@/other-room" },
            });
        });

        it("joins with the token Orbit's frame renewed meanwhile, with no trip to /me", async () => {
            const old = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
            const newer = makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600));
            mocks.getAuthToken.mockReturnValue(newer);
            expect(await gameTokenToJoinWith(old)).toBe(newer);
            expect(mocks.pusherGet).not.toHaveBeenCalled();
        });

        it("leaves a token that is still good, and a guest's token, as they are", async () => {
            const good = makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600));
            mocks.getAuthToken.mockReturnValue(good);
            expect(await gameTokenToJoinWith(good)).toBe(good);
            mocks.getAuthToken.mockReturnValue("guest-token");
            expect(await gameTokenToJoinWith("guest-token")).toBe("guest-token");
            expect(mocks.pusherGet).not.toHaveBeenCalled();
        });

        it("joins with the renewed token when it shares a renewal another caller started", async () => {
            const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
            const renewed = makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600));
            mocks.getAuthToken.mockReturnValue(expired);
            mocks.setAuthToken.mockImplementation((token: string) => mocks.getAuthToken.mockReturnValue(token));
            vi.resetModules();
            const module = await import("./orbitAccessToken");
            const release = pendingMe();
            // Orbit's frame starts the renewal; the room join arrives while it runs.
            const frame = module.freshOrbitAccessToken({ userAccessToken: expired, roomId: "room" }, false, () => true);
            const joined = module.gameTokenToJoinWith(expired, "other-room", () => true);
            release(renewed);
            await frame;
            expect(await joined).toBe(renewed);
            expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        });

        it("keeps the renewal for the next room when the room that started it was left meanwhile", async () => {
            const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
            const renewed = makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600));
            mocks.getAuthToken.mockReturnValue(expired);
            mocks.setAuthToken.mockImplementation((token: string) => mocks.getAuthToken.mockReturnValue(token));
            vi.resetModules();
            const module = await import("./orbitAccessToken");
            const release = pendingMe();
            let firstRoomIsCurrent = true;
            const firstRoom = module.gameTokenToJoinWith(expired, "first-room", () => firstRoomIsCurrent);
            // The player moves on while the renewal runs; the next room waits on the same renewal.
            const nextRoom = module.gameTokenToJoinWith(expired, "next-room", () => true);
            firstRoomIsCurrent = false;
            release(renewed);
            await firstRoom;
            expect(await nextRoom).toBe(renewed);
            expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        });

        it("joins with the token it has when /me can't renew", async () => {
            const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
            mocks.getAuthToken.mockReturnValue(expired);
            mocks.pusherGet.mockRejectedValue(new Error("pusher down"));
            expect(await gameTokenToJoinWith(expired)).toBe(expired);
        });

        it("joins with the token it has when /me never answers", async () => {
            const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
            mocks.getAuthToken.mockReturnValue(expired);
            // Like axios: a request that gets no answer fails once its `timeout` has passed.
            mocks.pusherGet.mockImplementation(
                (_url: string, config: { timeout?: number }) =>
                    new Promise((_resolve, reject) => {
                        if (config.timeout) setTimeout(() => reject(new Error("timeout exceeded")), config.timeout);
                    })
            );
            vi.resetModules();
            const module = await import("./orbitAccessToken");
            const joined = module.gameTokenToJoinWith(expired, "https://play.example.com/@/other-room", () => true);
            await vi.advanceTimersByTimeAsync(10_000);
            expect(await joined).toBe(expired);
        });
    });

    it("keeps nothing from a /me answer that doesn't match the pusher's schema, and says it can't", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        mocks.pusherGet.mockResolvedValue({
            data: { status: "ok", authToken: makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600)) },
        });
        await openedWith(makeAccessTokenJwt(expired));
        await orbitAsks();
        expect(mocks.setAuthToken).not.toHaveBeenCalled();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        expect(answers()).toEqual([expect.objectContaining({ type: "orbit-auth-failed-v2" })]);
    });

    it("shares one /me renewal between Orbit requests that overlap", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        const release = pendingMe();
        await openedWith(makeAccessTokenJwt(expired));
        orbitSends(true);
        orbitSends();
        await vi.runAllTimersAsync();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);

        release(makeAccessTokenJwt(renewed));
        await vi.runAllTimersAsync();
        expect(mocks.setAuthToken).toHaveBeenCalledTimes(1);
        // Only the newest request is answered: Orbit has stopped listening for the one it replaced.
        expect(answers()).toEqual([expect.objectContaining({ accessToken: renewed })]);
    });

    it("starts a forced renewal rather than joining an unforced one already running", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const release = pendingMe();
        pendingMe();
        await openedWith(makeAccessTokenJwt(expired));
        orbitSends();
        orbitSends(true);
        await vi.runAllTimersAsync();
        expect(mocks.pusherGet).toHaveBeenCalledTimes(2);
        expect(mocks.pusherGet.mock.calls[1][1]).toEqual(
            expect.objectContaining({ params: expect.objectContaining({ refresh: "true" }) })
        );
        release(makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600)));
        await vi.runAllTimersAsync();
    });

    it("keeps nothing, and answers nothing, when /me comes back after Orbit's integration was torn down", async () => {
        const release = pendingMe();
        const index = await openedWith(makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10)));
        orbitSends();
        await vi.runAllTimersAsync();
        index.default.destroy();

        release(makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600)));
        await vi.runAllTimersAsync();
        expect(mocks.setAuthToken).not.toHaveBeenCalled();
        expect(answers()).toEqual([]);
    });

    it("doesn't bring a token back when /me comes back after the player signed out", async () => {
        const release = pendingMe();
        await openedWith(makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10)));
        orbitSends();
        await vi.runAllTimersAsync();
        // Logging out clears the stored token before redirecting.
        mocks.getAuthToken.mockReturnValue(null);

        release(makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600)));
        await vi.runAllTimersAsync();
        expect(mocks.setAuthToken).not.toHaveBeenCalled();
        expect(answers()).not.toContainEqual(expect.objectContaining({ type: "orbit-auth-token-v2" }));
    });

    it("keeps the newer token another tab saved while this tab's renewal was on its way", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const fromOtherTab = makeOidcToken(nowSeconds() + 7200);
        const late = makeOidcToken(nowSeconds() + 3600);
        const release = pendingMe();
        await openedWith(makeAccessTokenJwt(expired));
        orbitSends();
        await vi.runAllTimersAsync();
        // Another tab renewed first and saved its token in the shared store.
        const otherTabToken = makeAccessTokenJwt(fromOtherTab);
        mocks.getAuthToken.mockReturnValue(otherTabToken);

        release(makeAccessTokenJwt(late));
        await vi.runAllTimersAsync();
        // The late answer is not written over it, and Orbit is signed in with the stored one.
        expect(mocks.setAuthToken).not.toHaveBeenCalled();
        expect(mocks.getAuthToken()).toBe(otherTabToken);
        expect(frame.postMessage).toHaveBeenCalledWith(expect.objectContaining({ accessToken: fromOtherTab }), ADMIN);
        expect(frame.postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ accessToken: late }), ADMIN);
    });

    it("joins a room with the newer token another tab saved while the renewal was on its way", async () => {
        const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
        const otherTabToken = makeAccessTokenJwt(makeOidcToken(nowSeconds() + 7200));
        const late = makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600));
        mocks.getAuthToken.mockReturnValue(expired);
        mocks.setAuthToken.mockImplementation((token: string) => mocks.getAuthToken.mockReturnValue(token));
        vi.resetModules();
        const module = await import("./orbitAccessToken");
        const release = pendingMe();
        const joined = module.gameTokenToJoinWith(expired, "other-room", () => true);
        mocks.getAuthToken.mockReturnValue(otherTabToken);
        release(late);
        expect(await joined).toBe(otherTabToken);
        expect(mocks.setAuthToken).not.toHaveBeenCalled();
    });

    it("hands every caller sharing the renewal the newer token another tab saved, each with its own holder", async () => {
        const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds() - 10));
        const fromOtherTab = makeOidcToken(nowSeconds() + 7200);
        const otherTabToken = makeAccessTokenJwt(fromOtherTab);
        mocks.getAuthToken.mockReturnValue(expired);
        mocks.setAuthToken.mockImplementation((token: string) => mocks.getAuthToken.mockReturnValue(token));
        vi.resetModules();
        const module = await import("./orbitAccessToken");
        const release = pendingMe();
        // Orbit's frame and the bot editor each hold the game token in their own object, and share one renewal
        const orbit = { userAccessToken: expired, roomId: "room" };
        const botEditor = { userAccessToken: expired, roomId: "room" };
        const orbitAnswer = module.freshOrbitAccessToken(orbit, false, () => true);
        const botEditorAnswer = module.freshOrbitAccessToken(botEditor, false, () => true);
        mocks.getAuthToken.mockReturnValue(otherTabToken);
        release(makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600)));

        expect(await orbitAnswer).toBe(fromOtherTab);
        expect(await botEditorAnswer).toBe(fromOtherTab);
        expect(orbit.userAccessToken).toBe(otherTabToken);
        expect(botEditor.userAccessToken).toBe(otherTabToken);
        expect(mocks.pusherGet).toHaveBeenCalledTimes(1);
        expect(mocks.setAuthToken).not.toHaveBeenCalled();
    });

    it("starts from the game's newest token when the bot editor already renewed it", async () => {
        const expired = makeOidcToken(nowSeconds() - 10);
        const renewed = makeOidcToken(nowSeconds() + 3600);
        await openedWith(makeAccessTokenJwt(expired));
        mocks.getAuthToken.mockReturnValue(makeAccessTokenJwt(renewed));
        await orbitAsks();
        expect(mocks.pusherGet).not.toHaveBeenCalled();
        expect(frame.postMessage).toHaveBeenCalledWith(expect.objectContaining({ accessToken: renewed }), ADMIN);
    });

    it("says nothing to a window that isn't Orbit's frame", async () => {
        await openedWith(makeAccessTokenJwt(makeOidcToken(nowSeconds() + 3600)));
        const stranger = { postMessage: vi.fn() };
        for (const listener of listeners) {
            listener({
                data: { type: "orbit-auth-ready-v2", version: 2, nonce: "n".repeat(16) },
                source: stranger,
                origin: ADMIN,
            } as unknown as MessageEvent<unknown>);
        }
        await vi.runAllTimersAsync();
        expect(stranger.postMessage).not.toHaveBeenCalled();
        expect(frame.postMessage).not.toHaveBeenCalled();
    });
});

describe("Orbit opens again after a reconnect", () => {
    const ADMIN = "https://admin.example.com";
    let frame: { postMessage: ReturnType<typeof vi.fn> };
    let listeners: ((event: MessageEvent<unknown>) => void)[];

    beforeEach(() => {
        vi.useFakeTimers();
        vi.clearAllMocks();
        mocks.isLogged.mockReturnValue(true);
        mocks.fullScreen.reset();
        mocks.gameLoaded.reset();
        mocks.canvasWidth = 1280;
        mocks.getAuthToken.mockReturnValue("game-token");
        mocks.pusherGet.mockReset();
        frame = { postMessage: vi.fn() };
        mocks.frame = frame;
        listeners = [];
        vi.stubGlobal("history", makeHistory());
        vi.stubGlobal("window", {
            addEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                if (type === "message") listeners.push(listener as (event: MessageEvent<unknown>) => void);
            }),
            removeEventListener: vi.fn((type: string, listener: (event: Event) => void) => {
                listeners = listeners.filter((candidate) => candidate !== listener);
            }),
            location: { href: "https://play.example.com/@/room" },
        });
    });

    afterEach(() => {
        mocks.frame = undefined;
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    // The game's token is the one stored on the device, as it is after a real join.
    const reconnected = (userAccessToken = makeAccessTokenJwt()) => {
        mocks.getAuthToken.mockReturnValue(userAccessToken);
        return { ...(makeOptions(userAccessToken) as object), reconnecting: true };
    };

    function resumeOpenings() {
        return mocks.modalIframeSet.mock.calls
            .map((call) => call[0] as { src: string } | null)
            .filter((event): event is { src: string } => event !== null && event.src.includes("resume=1"));
    }

    /** Orbit open in a room, the connection dropped: the room is rebuilt (destroy) and joined again (init). */
    async function dropWithOrbitOpen(options: { open?: boolean } = {}) {
        const exports = await freshExports();
        exports.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        if (options.open !== false) exports.openAdminModalFromMenu();
        mocks.modalIframeSet.mockClear();
        mocks.modalVisibilitySet.mockClear();
        mocks.orbitOpened.mockClear();
        exports.default.destroy();
        return exports;
    }

    it("opens Orbit again, signing in on the page it was on, when it was open at the drop", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(5000);

        const openings = resumeOpenings();
        expect(openings).toHaveLength(1);
        const url = new URL(openings[0].src);
        expect(url.pathname).toBe("/admin/login");
        expect(url.searchParams.get("playUri")).toBe("https://play.example.com/@/room");
        expect(url.searchParams.get("redirect")).toBeNull();
        expect(mocks.modalVisibilitySet).toHaveBeenCalledWith(true);
        expect(mocks.orbitOpened).toHaveBeenCalledTimes(1);
        expect(mocks.orbitOpened).toHaveBeenCalledWith({ source: "resume" });
    });

    it.each([false, true])(
        "opens a waiting email invitation, once, when the connection dropped before the room showed (Orbit open: %s)",
        async (open) => {
            const token = "t".repeat(43);
            const stored = new Map<string, string>();
            vi.stubGlobal("window", { ...window, localStorage: asStorage(stored) });
            const exports = await dropWithOrbitOpen({ open });
            stored.set("emailInvite", JSON.stringify({ token, at: Date.now() }));
            exports.default.init({}, reconnected());
            await vi.advanceTimersByTimeAsync(10_000);

            const openings = mocks.modalIframeSet.mock.calls
                .map((call) => call[0] as { src: string } | null)
                .filter((event) => event !== null)
                .map((event) => new URL(event.src));
            expect(openings.map((url) => url.hash)).toEqual([`#t=${token}`]);
            expect(resumeOpenings()).toHaveLength(0);
        }
    );

    it("keeps Orbit closed when it was closed at the drop (negative control)", async () => {
        const exports = await dropWithOrbitOpen({ open: false });
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(10_000);

        expect(mocks.adminDashboardActivatedSet).toHaveBeenLastCalledWith(true);
        expectOrbitNotOpened();
    });

    it("keeps Orbit closed after a change of room, though it was open", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, makeOptions());
        await vi.advanceTimersByTimeAsync(10_000);

        expect(mocks.adminDashboardActivatedSet).toHaveBeenLastCalledWith(true);
        expect(resumeOpenings()).toHaveLength(0);
        expect(mocks.orbitOpened).not.toHaveBeenCalled();
    });

    it("does not carry a request over a change of room into a later reconnect", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        exports.default.destroy();
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(10_000);

        expect(resumeOpenings()).toHaveLength(0);
    });

    it("does not open Orbit in another room than the one it was open in", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, { ...reconnected(), roomId: "https://play.example.com/@/other" });
        await vi.advanceTimersByTimeAsync(10_000);

        expect(resumeOpenings()).toHaveLength(0);
    });

    it("waits for the room to be back in and shown before opening", async () => {
        const exports = await dropWithOrbitOpen();
        mocks.gameLoaded.set(false);
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(10_000);
        expect(resumeOpenings()).toHaveLength(0);

        mocks.gameLoaded.set(true);
        await vi.advanceTimersByTimeAsync(1000);
        expect(resumeOpenings()).toHaveLength(1);
    });

    it("waits for the page to be on screen when the person left again", async () => {
        const exports = await dropWithOrbitOpen();
        const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(10_000);
        expect(resumeOpenings()).toHaveLength(0);

        visibility.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
        await vi.advanceTimersByTimeAsync(1000);
        visibility.mockRestore();
        expect(resumeOpenings()).toHaveLength(1);
    });

    it("opens once when the module's two start-up timers both run", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(10_000);

        expect(mocks.orbitOpened).toHaveBeenCalledTimes(1);
    });

    it("keeps the request when the connection drops again before Orbit has opened", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(1200);
        expect(resumeOpenings()).toHaveLength(0);
        exports.default.destroy();
        await vi.advanceTimersByTimeAsync(5000);
        expect(resumeOpenings()).toHaveLength(0);

        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(5000);
        expect(resumeOpenings()).toHaveLength(1);
    });

    it("opens again a second time when the connection drops while the reopened Orbit is open", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(5000);
        expect(resumeOpenings()).toHaveLength(1);

        exports.default.destroy();
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(5000);
        expect(resumeOpenings()).toHaveLength(2);
    });

    it("does not open Orbit a second time when the person opened it by hand while it waited", async () => {
        const exports = await dropWithOrbitOpen();
        exports.default.init({}, reconnected());
        vi.advanceTimersByTime(1200);
        exports.openAdminModalFromMenu();
        await vi.advanceTimersByTimeAsync(10_000);

        expect(resumeOpenings()).toHaveLength(0);
        expect(mocks.orbitOpened).toHaveBeenCalledTimes(1);
        expect(mocks.orbitOpened).toHaveBeenCalledWith({ source: "button" });
    });

    it("stays closed when the sign-in cannot be renewed", async () => {
        const exports = await dropWithOrbitOpen();
        const expired = makeAccessTokenJwt(makeOidcToken(Math.floor(Date.now() / 1000) - 10));
        mocks.getAuthToken.mockReturnValue(expired);
        mocks.pusherGet.mockRejectedValue(new Error("pusher down"));
        exports.default.init({}, reconnected(expired));
        await vi.advanceTimersByTimeAsync(10_000);

        expect(resumeOpenings()).toHaveLength(0);
        expect(mocks.orbitOpened).not.toHaveBeenCalled();
    });

    it("tries the renewal again when it got no answer, and opens once it works", async () => {
        const exports = await dropWithOrbitOpen();
        const nowSeconds = Math.floor(Date.now() / 1000);
        const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds - 10));
        const renewed = makeAccessTokenJwt(makeOidcToken(nowSeconds + 3600));
        mocks.getAuthToken.mockReturnValue(expired);
        mocks.pusherGet.mockReset();
        mocks.pusherGet.mockRejectedValueOnce(Object.assign(new Error("Network Error"), { isAxiosError: true }));
        mocks.pusherGet.mockResolvedValue({
            data: {
                status: "ok",
                authToken: renewed,
                userUuid: "user-1",
                isCharacterTexturesValid: true,
                isCompanionTextureValid: true,
            },
        });
        exports.default.init({}, reconnected(expired));
        await vi.advanceTimersByTimeAsync(10_000);

        expect(mocks.pusherGet).toHaveBeenCalledTimes(2);
        expect(resumeOpenings()).toHaveLength(1);
    });

    it("opens with a renewed sign-in when the old one had run out", async () => {
        const exports = await dropWithOrbitOpen();
        const nowSeconds = Math.floor(Date.now() / 1000);
        const expired = makeAccessTokenJwt(makeOidcToken(nowSeconds - 10));
        const renewed = makeAccessTokenJwt(makeOidcToken(nowSeconds + 3600));
        mocks.getAuthToken.mockReturnValue(expired);
        mocks.pusherGet.mockResolvedValue({
            data: {
                status: "ok",
                authToken: renewed,
                userUuid: "user-1",
                isCharacterTexturesValid: true,
                isCompanionTextureValid: true,
            },
        });
        exports.default.init({}, reconnected(expired));
        await vi.advanceTimersByTimeAsync(10_000);

        expect(resumeOpenings()).toHaveLength(1);
    });

    it("opens the full-screen view again when the game is still wide", async () => {
        const exports = await freshExports();
        exports.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        exports.openAdminModalFromMenu();
        mocks.fullScreen.set(true);
        exports.default.destroy();
        mocks.fullScreen.set.mockClear();
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(5000);

        expect(resumeOpenings()).toHaveLength(1);
        expect(mocks.fullScreen.set).toHaveBeenLastCalledWith(true);
    });

    it("opens the compact view when the game became too narrow for the full-screen one", async () => {
        const exports = await freshExports();
        exports.default.init({}, makeOptions());
        vi.advanceTimersByTime(3000);
        exports.openAdminModalFromMenu();
        mocks.fullScreen.set(true);
        exports.default.destroy();
        mocks.fullScreen.set.mockClear();
        mocks.canvasWidth = 700;
        exports.default.init({}, reconnected());
        await vi.advanceTimersByTimeAsync(5000);

        expect(resumeOpenings()).toHaveLength(1);
        expect(mocks.fullScreen.set).not.toHaveBeenCalledWith(true);
    });

    describe("when Orbit cannot sign in again", () => {
        it("closes the reopened Orbit again after a while, without asking anything of the person", async () => {
            const exports = await dropWithOrbitOpen();
            exports.default.init({}, reconnected());
            await vi.advanceTimersByTimeAsync(5000);
            expect(resumeOpenings()).toHaveLength(1);
            mocks.modalVisibilitySet.mockClear();

            await vi.advanceTimersByTimeAsync(21_000);
            expect(mocks.modalVisibilitySet).toHaveBeenCalledWith(false);
        });

        it("keeps Orbit open once it has signed in (its bridge is ready)", async () => {
            const exports = await dropWithOrbitOpen();
            exports.default.init({}, reconnected());
            await vi.advanceTimersByTimeAsync(5000);
            for (const listener of listeners) {
                listener({
                    data: { type: "orbit-bridge-ready", version: 1, capabilities: [] },
                    source: frame,
                    origin: ADMIN,
                } as unknown as MessageEvent<unknown>);
            }
            mocks.modalVisibilitySet.mockClear();

            await vi.advanceTimersByTimeAsync(60_000);
            expect(mocks.modalVisibilitySet).not.toHaveBeenCalledWith(false);
        });
    });
});
