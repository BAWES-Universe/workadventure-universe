// The screen viewer (noVNC) is loaded only when a Brick's screen opens. Its files are copied from node_modules at build time (see
// vite.config.mts) and served by the game itself, never fetched from a CDN. They load as they are, rather than being bundled: the
// package uses a top-level await, which the bundler's legacy pass for older phones cannot read.

/** The part of noVNC's viewer this game uses. */
export interface RfbConnection {
    viewOnly: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    focusOnClick: boolean;
    background: string;
    /** A key of the computer's keyboard. Without `down` it is pressed and let go. Does nothing while the screen is view only. */
    sendKey(keysym: number, code: string | null, down?: boolean): void;
    addEventListener(type: "connect" | "disconnect" | "securityfailure", listener: (event: Event) => void): void;
    removeEventListener(type: "connect" | "disconnect" | "securityfailure", listener: (event: Event) => void): void;
    disconnect(): void;
}

/** The part of a WebSocket the screen's own connection uses, so the page can also send its own (text) messages on the same socket. */
export interface ScreenSocket {
    readonly readyState: number;
    send(data: string): void;
}

/** The viewer takes a web address, or a socket the page opened itself (noVNC attaches to it, and the page keeps sending its own text messages on it). */
export type RfbConstructor = new (
    target: HTMLElement,
    urlOrSocket: string | (ScreenSocket & WebSocket),
    options?: { wsProtocols?: string[] }
) => RfbConnection;

/** Where the build copies the files noVNC reads at run time. */
export const NOVNC_ASSETS_PATH = "/static/novnc/";

let loading: Promise<RfbConstructor> | undefined;

export function loadNoVnc(): Promise<RfbConstructor> {
    loading ??= (
        import(
            /* @vite-ignore */ new URL(NOVNC_ASSETS_PATH + "core/rfb.js", window.location.origin).toString()
        ) as Promise<{ default: RfbConstructor }>
    )
        .then((module) => module.default)
        .catch((error) => {
            // A failed load (offline for a moment) is tried again the next time a screen opens.
            loading = undefined;
            throw error;
        });
    return loading;
}
