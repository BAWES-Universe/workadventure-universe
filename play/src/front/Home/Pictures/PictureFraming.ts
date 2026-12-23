/**
 * Which part of a room's picture to show where there is only room for a part of it: the one with the most in it, so a
 * small picture shows the room's furniture, not its bare floor.
 */

export interface Point {
    x: number;
    y: number;
}

export interface PictureFraming {
    width: number;
    height: number;
    /** The middle of the fullest small part, for a picture the size of a button. */
    spot: Point;
    /** The middle of the fullest wide part, for a card. */
    scene: Point;
    /** Where people come in. */
    door: Point;
    /** Painted, not made of small coloured squares: it stays clear when it is made smaller, so more of it is shown. */
    painted: boolean;
    /** How large the picture is beside the room in the game: 0.5 holds four times as much of it as 1. */
    scale: number;
}

/** How large a painted picture is shown where the others are at the game's own size. */
export const PAINTED_SCALE = 0.5;

const CELL_PX = 32;
/** Pixels compared with their neighbours: one in four each way is enough to tell a sofa from a floor. */
const STEP_PX = 4;
const SPOT_CELLS = { columns: 3, rows: 3 };
const SCENE_CELLS = { columns: 9, rows: 4 };
/** Pixels looked at to tell a painting from squares: one in this many, which is no number of theirs in a row. */
const COLOUR_STEP = 97;
/** Squares use the same few colours over and over (about one new one in ten pixels); a painting hardly ever does. */
const PAINTED_FROM = 0.35;
/** A part at the edge has to have this much more in it than one in the middle, where people come in. */
const EDGE_PENALTY = 0.35;

/** How much changes from one pixel to the next, for each square of the picture. */
export function busynessOf(pixels: Uint8ClampedArray, width: number, height: number): number[][] {
    const columns = Math.floor(width / CELL_PX);
    const rows = Math.floor(height / CELL_PX);
    const cells = Array.from({ length: rows }, () => new Array<number>(columns).fill(0));
    const difference = (a: number, b: number) =>
        Math.abs(pixels[a] - pixels[b]) +
        Math.abs(pixels[a + 1] - pixels[b + 1]) +
        Math.abs(pixels[a + 2] - pixels[b + 2]);
    for (let y = 0; y < rows * CELL_PX - STEP_PX; y += STEP_PX) {
        for (let x = 0; x < columns * CELL_PX - STEP_PX; x += STEP_PX) {
            const at = (y * width + x) * 4;
            const beside = at + STEP_PX * 4;
            const under = at + STEP_PX * width * 4;
            cells[Math.floor(y / CELL_PX)][Math.floor(x / CELL_PX)] += difference(at, beside) + difference(at, under);
        }
    }
    return cells;
}

/** The middle, in squares, of the part of this size with the most in it. */
export function fullestPart(cells: number[][], size: { columns: number; rows: number }): Point {
    const rows = cells.length;
    const columns = cells[0]?.length ?? 0;
    const wide = Math.min(size.columns, columns);
    const tall = Math.min(size.rows, rows);
    let best: Point = { x: columns / 2, y: rows / 2 };
    let most = -1;
    for (let row = 0; row + tall <= rows; row++) {
        for (let column = 0; column + wide <= columns; column++) {
            let sum = 0;
            for (let y = row; y < row + tall; y++) {
                for (let x = column; x < column + wide; x++) sum += cells[y][x];
            }
            const middle = { x: column + wide / 2, y: row + tall / 2 };
            const away = Math.hypot((middle.x / columns - 0.5) * 2, (middle.y / rows - 0.5) * 2) / Math.SQRT2;
            const score = sum * (1 - EDGE_PENALTY * away);
            if (score > most) {
                most = score;
                best = middle;
            }
        }
    }
    return best;
}

/** Whether nearly every pixel has a colour of its own. */
export function isPainted(pixels: Uint8ClampedArray): boolean {
    const colours = new Set<number>();
    let seen = 0;
    for (let at = 0; at < pixels.length; at += COLOUR_STEP * 4) {
        if (pixels[at + 3] < 255) continue;
        seen++;
        colours.add((pixels[at] << 16) | (pixels[at + 1] << 8) | pixels[at + 2]);
    }
    return seen > 0 && colours.size / seen >= PAINTED_FROM;
}

export function framingOf(
    pixels: Uint8ClampedArray,
    width: number,
    height: number,
    door: Point = { x: width / 2, y: height / 2 },
    scale = 1
): PictureFraming {
    const cells = busynessOf(pixels, width, height);
    // Only a painting is ever kept smaller than the game shows it.
    const painted = scale < 1 || isPainted(pixels);
    const scene =
        scale > PAINTED_SCALE && painted
            ? { columns: SCENE_CELLS.columns / PAINTED_SCALE, rows: SCENE_CELLS.rows / PAINTED_SCALE }
            : SCENE_CELLS;
    const inPixels = ({ x, y }: Point): Point => ({ x: Math.round(x * CELL_PX), y: Math.round(y * CELL_PX) });
    return {
        width,
        height,
        spot: inPixels(fullestPart(cells, SPOT_CELLS)),
        scene: inPixels(fullestPart(cells, scene)),
        door,
        painted,
        scale,
    };
}

/** The point to show in the middle of a frame for the door to be this far across it, and this high above its bottom. */
export function middleForDoor(
    door: Point,
    frame: { width: number; height: number },
    scale: number,
    { across, feet }: { across: number; feet: number }
): Point {
    return {
        x: door.x + (frame.width * (0.5 - across)) / scale,
        y: door.y - (frame.height / 2 - feet) / scale,
    };
}

/**
 * Where to put a picture so that a point of it is in the middle of a frame, at a scale, without leaving a part of the
 * frame empty: the picture grows if it has to, and stops at its own edges.
 */
export function placeInFrame(
    picture: { width: number; height: number },
    middle: Point,
    frame: { width: number; height: number },
    wantedScale: number
): { left: number; top: number; width: number; height: number } {
    const scale = Math.max(wantedScale, frame.width / picture.width, frame.height / picture.height);
    const width = picture.width * scale;
    const height = picture.height * scale;
    const within = (offset: number, size: number, room: number) => Math.min(0, Math.max(room - size, offset));
    return {
        left: Math.round(within(frame.width / 2 - middle.x * scale, width, frame.width)),
        top: Math.round(within(frame.height / 2 - middle.y * scale, height, frame.height)),
        width: Math.ceil(width),
        height: Math.ceil(height),
    };
}
