import type { BrickSprite } from "./brickSprite";
import { faceTexture } from "./brickSprite";

/**
 * What a Brick's tile shows at one moment (Living Bricks). All geometry is in the pixels of the original 32 × 32 frame:
 * the whole body moves as one piece and is never rotated or scaled, so its edges stay crisp. The caller chooses the
 * moment from the reply's own signals; the age alone never makes a mood, a tool or a success up.
 */
export type BrickKind =
    | "rest"
    | "search"
    | "read"
    | "write"
    | "waiting"
    | "talk"
    | "concern"
    | "upset"
    | "up"
    | "hop"
    | "confetti";

export interface BrickPose {
    /** Whole pixels to the right, for the body. */
    x: number;
    /** Whole pixels up from the ground. */
    h: number;
    face: string;
    dx: number;
    dy: number;
    blink: boolean;
    prop?: PropPose;
    fx: Confetti[];
}

export type PropPose =
    | { name: "lens"; x: number; y: number }
    | { name: "book"; flip: number }
    | { name: "pen"; x: number; y: number; trace: number };

export interface Confetti {
    x: number;
    y: number;
    color: number;
    wide: boolean;
}

export interface PerformInput {
    kind: BrickKind;
    age?: number;
    /** The face the person's mood gives the Brick: puzzled, worried, unimpressed, annoyed, cheeky, waving, happy. */
    face?: string;
    /** A small tile: a lower hop and no particles. */
    small?: boolean;
    blink?: boolean;
}

/** How long each one-shot lasts, in seconds. After that the Brick is back at rest. */
export const ONE_SHOT_SECONDS: Partial<Record<BrickKind, number>> = {
    concern: 2,
    upset: 2,
    up: 0.88,
    hop: 1.34,
    confetti: 1.34,
};

// The fans use different trajectories so they stay readable on a small tile.
const CONFETTI_ARCS: ReadonlyArray<readonly [number, number, number]> = [
    [-18, 32, 0],
    [19, 26, 0],
    [-24, 22, 0.01],
    [15, 31, 0.01],
    [-16, 24, 0.04],
    [21, 18, 0.02],
    [-20, 15, 0.03],
    [16, 13, 0.02],
    [-24, 9, 0.05],
    [21, 8, 0.08],
    [-16, 6, 0.08],
    [15, 5, 0.06],
];
const CONFETTI_COLOURS = ["#fc86ae", "#7aebcc", "#80cdff", "#bc9afa", "#ffda6b"];

export function performBrick({ kind, age = 0, face = "", small = false, blink = false }: PerformInput): BrickPose {
    const t = Math.max(0, age);
    const p: BrickPose = { x: 0, h: 0, face: "original", dx: 0, dy: 0, blink: false, fx: [] };
    if (kind === "rest") {
        p.blink = blink;
    } else if (kind === "search") {
        // The eyes lead the lens as it scans a broad U across the top of the tile
        const u = t % 2.4;
        const scan = Math.cos((Math.PI * 2 * (u - 0.3)) / 2.4);
        p.dx = Math.round(-2 * Math.cos((Math.PI * 2 * (u - 0.16)) / 2.4));
        p.dy = -1;
        p.face = "focus";
        p.prop = { name: "lens", x: Math.round(-15 * scan), y: -27 + Math.round(5 * scan * scan) };
    } else if (kind === "read") {
        const u = t % 0.96;
        p.face = "focus";
        p.dx = Math.round(-2 + 4 * Math.min(1, u / 0.6));
        p.dy = u < 0.38 ? 0 : 1;
        p.blink = u >= 0.84 && u < 0.93;
        p.prop = { name: "book", flip: u < 0.64 ? 0 : 1 + Math.floor((u - 0.64) / 0.08) };
    } else if (kind === "write") {
        const u = t % 1.16;
        const trace = Math.round(9 * Math.min(1, u / 0.9));
        p.face = "focus";
        p.dx = u < 0.39 ? 1 : 2;
        p.dy = 1;
        p.prop = { name: "pen", x: 3 + trace, y: u > 0.92 ? -3 : Math.round(Math.cos(u * 21)), trace };
    } else if (kind === "waiting") {
        // Looks up at the person, and holds
        p.face = "waiting";
        p.dy = t < 0.08 ? 0 : t < 0.16 ? -1 : -2;
    } else if (kind === "talk") {
        p.face = "open";
        p.dy = -1;
    } else if (kind === "concern" && t < ONE_SHOT_SECONDS.concern!) {
        p.face = "worried";
        p.dy = t < 0.16 ? -1 : 0;
        p.blink = t >= 1.86 && t < 1.97;
    } else if (kind === "upset" && t < ONE_SHOT_SECONDS.upset!) {
        p.face = ["puzzled", "worried", "unimpressed", "annoyed"].includes(face) ? face : "worried";
        p.blink = t >= 1.86 && t < 1.97;
    } else if (kind === "up" && t < ONE_SHOT_SECONDS.up!) {
        // The signature: the eyes lift first and settle
        p.face = "open";
        p.dy = t < 0.08 ? 0 : t < 0.16 ? -1 : t < 0.63 ? -2 : t < 0.73 ? -1 : 0;
    } else if ((kind === "hop" || kind === "confetti") && t < ONE_SHOT_SECONDS.hop!) {
        // Anticipation, one ballistic arc, then soft eyes at touchdown
        const phase = Math.max(0, Math.min(1, (t - 0.14) / 0.6));
        p.h = Math.round((small ? 7 : 10) * 4 * phase * (1 - phase));
        p.face =
            t < 0.14
                ? "squeeze"
                : t >= 0.74 && t < 0.85
                ? "blink"
                : face === "waving" || face === "cheeky"
                ? face
                : "happy";
        if (t >= 1.19) p.face = "open";
        if (kind === "confetti" && !small) {
            for (let i = 0; i < CONFETTI_ARCS.length; i++) {
                const [to, height, delay] = CONFETTI_ARCS[i];
                const u = (t - 0.2 - delay) / 0.91;
                if (u <= 0 || u >= 1) continue;
                const side = Math.sign(to);
                const x = side * Math.round(12 + (Math.abs(to) - 12) * (1 - (1 - u) ** 5));
                const y = Math.round(-8 - height * 4 * u * (1 - u) + 5 * u);
                p.fx.push({ x, y, color: i % 5, wide: (Math.floor(u * 7) + i) % 2 === 1 });
            }
        }
    }
    return p;
}

/** The canvas is 64 × 48 original pixels: the body at the bottom middle, room above for the prop, the hop and the confetti. */
export const BRICK_CANVAS_WIDTH = 64;
export const BRICK_CANVAS_HEIGHT = 48;
const CENTRE = 32;
const BASELINE = 47;

const PROP_INK: Record<string, string> = {
    k: "#231c39",
    p: "#fff5de",
    w: "#fff",
    r: "#f89991",
    m: "#efa042",
    y: "#ffda65",
    a: "#90e7ff",
    b: "#5caff7",
    v: "#ac8bff",
    d: "#7161c1",
    t: "#a8a2b5",
    s: "#d8d3ec",
};
const LENS = [
    "...kkkkk.......",
    "..kwwwwwk......",
    ".kwbbbaawk.....",
    "kwbaawaaawk....",
    "kwbawaaaawk....",
    "kwbaaaaaawk....",
    "kwaaaaaabwk....",
    "kwaaaaabbwk....",
    ".kwaaabbwkk....",
    "..kwwwwwkvkk...",
    "...kkkkkkwvk...",
    ".........kvvk..",
    "..........kvvk.",
    "...........kvvk",
    "............kdk",
    ".............k.",
];
const BOOK = [
    ".kkkkkk.......kkkkkk.",
    "kppppppkk...kkppppppk",
    "kpttttpppkkkpppttttpk",
    "kpppppppppspppppppppk",
    "kpttttttppsppttttttpk",
    "kpppppppppspppppppppk",
    "kdvvvvvpppspppvvvvvdk",
    ".kkkkkkvvvdvvvkkkkkk.",
    ".......kkkkkkk.......",
];
const PEN = [
    "........kk..",
    ".......krrk.",
    "......kprrrk",
    ".....kywprk.",
    "....kyymwk..",
    "...kyymmk...",
    "..kyymmk....",
    ".kpymmk.....",
    ".kppmk......",
    ".kppk.......",
    "kppk........",
    "kkk.........",
];

function pixelArt(g: CanvasRenderingContext2D, pixels: string[], x: number, y: number): void {
    for (let row = 0; row < pixels.length; row++) {
        for (let col = 0; col < pixels[row].length; col++) {
            const mark = pixels[row][col];
            if (mark === ".") continue;
            g.fillStyle = PROP_INK[mark];
            g.fillRect(x + col, y + row, 1, 1);
        }
    }
}

function drawProp(g: CanvasRenderingContext2D, prop: PropPose): void {
    if (prop.name === "lens") {
        pixelArt(g, LENS, prop.x - 5, prop.y - 5);
    } else if (prop.name === "book") {
        pixelArt(g, BOOK, -10, -3);
        if (prop.flip) {
            const width = [0, 7, 3, 3, 7][prop.flip] ?? 0;
            g.fillStyle = PROP_INK.w;
            g.fillRect(prop.flip > 2 ? 1 - width : 1, -3, width, 6);
            g.fillStyle = PROP_INK.s;
            g.fillRect(prop.flip > 2 ? 1 - width : width, -3, 1, 6);
        }
    } else {
        g.fillStyle = PROP_INK.s;
        g.fillRect(0, 4, 12, 1);
        g.fillStyle = PROP_INK.p;
        g.fillRect(2, 2, 1 + prop.trace, 1);
        pixelArt(g, PEN, prop.x, prop.y - 10);
    }
}

/** Draw one pose, at the original pixel size: the page scales the canvas the same way it scales the portrait. */
export function drawBrick(g: CanvasRenderingContext2D, sprite: BrickSprite, pose: BrickPose): void {
    g.clearRect(0, 0, BRICK_CANVAS_WIDTH, BRICK_CANVAS_HEIGHT);
    g.save();
    g.imageSmoothingEnabled = false;
    g.translate(CENTRE, BASELINE);
    g.drawImage(sprite.shadow, -16, -31);
    g.drawImage(faceTexture(sprite, pose), pose.x - 16, -31 - pose.h);
    if (pose.prop) drawProp(g, pose.prop);
    for (const bit of pose.fx) {
        g.fillStyle = CONFETTI_COLOURS[bit.color];
        g.fillRect(bit.x, bit.y, bit.wide ? 3 : 1, bit.wide ? 1 : 3);
    }
    g.restore();
}
