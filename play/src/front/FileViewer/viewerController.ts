import type { Readable } from "svelte/store";

export interface ViewerPages {
    /** The page in view, counted from 1. */
    page: number;
    count: number;
}

export interface ViewerSearch {
    /** Looks for the text and jumps to the first match. */
    find(query: string): void;
    /** Jumps to the next match (or the previous one). */
    next(backwards: boolean): void;
    /** Clears the highlights. */
    clear(): void;
    /** The match in view and how many there are, or undefined before a search. */
    matches: Readable<{ current: number; total: number } | undefined>;
}

/**
 * What a reader (PDF, picture, and later the others) offers the viewer's toolbar. A reader fills in only what it can
 * do: the toolbar shows a button for each thing present.
 */
export interface ViewerController {
    pages?: Readable<ViewerPages>;
    /** Zoom in percent, as shown between the minus and plus buttons. */
    zoomPercent?: Readable<number>;
    zoomIn?: () => void;
    zoomOut?: () => void;
    fitWidth?: () => void;
    rotate?: () => void;
    /** Prints the file. Resolves when the print dialog has been handed the pages. */
    print?: () => Promise<void>;
    search?: ViewerSearch;
    /** The page list, shown or hidden. Only readers with pages have one. */
    pageList?: { shown: Readable<boolean>; toggle: () => void };
}

/**
 * Where a reader had the file when it was put away (its heavy reader is let go while other files are in front), so
 * the same reader looks the same when it is brought back. A reader fills in what it has.
 */
export interface ViewerView {
    /** How big the file is drawn: a number, or a preset such as "auto" or "page-width". */
    zoom?: number | string;
    /** How far the file is scrolled, in pixels, or as a share of the file's height for a reader that re-fits itself. */
    scrollX?: number;
    scrollY?: number;
    /** A PDF's page to open at (from 1): set when a file is opened at a place, never by a reader put away. */
    page?: number;
    /** The sheet in view, for a workbook. */
    sheet?: number;
    /** The tab to open at, as the file numbers its tabs (from 1, hidden ones counted). */
    tab?: number;
    /** The slide in view, counted from one. */
    slide?: number;
    /** How far the pages are turned (0, 90, 180 or 270), and whether the list of small pages is shown, for a PDF. */
    rotation?: number;
    thumbs?: boolean;
}
