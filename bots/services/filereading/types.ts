/**
 * What the file readers take and give back. A reader is a pure function of a file's bytes: it never fetches, never writes,
 * and never follows a link inside the file, so it can run in a parser process of its own (ParserPool) with nothing else around it.
 */

import type { SheetPreview } from './limits';
import type { SheetCheckOp, SheetCheckResult, SheetOp, SheetOpResult } from './sheetOpTypes';

/** The most a job's description (everything but the file) may be in the parser process's input. */
export const MAX_JOB_BYTES = 64 * 1024;

/** Which reader a file goes to. */
export type ReaderKind = 'word' | 'spreadsheet' | 'presentation' | 'archive' | 'pdf' | 'email';

export interface ReadJob {
    kind: ReaderKind;
    /** One preview policy per job, including workbooks in archives and saved emails. */
    sheet?: SheetPreview;
    /** The type the file was sent with; only used to word a refusal (a reader decides by the file's own bytes). */
    mimeType: string;
    /** How much text is kept. */
    maxChars: number;
    /** How long the reader may spend, in milliseconds; it stops early and says so rather than run past it. */
    timeLimitMs: number;
    /** A spreadsheet only: copy, split or change it instead of reading it (#2200). */
    op?: SheetOp;
    /** Orbit's file creation limits when this operation started, carried into the separate reader process. */
    make?: { maxBytes: number; maxCells: number; maxTabs: number };
    /** A spreadsheet only: count it or compare it with its source (#2200). */
    check?: SheetCheckOp;
    /** A ZIP: the sizes Orbit's Limits page sets; the reader's own (READ_LIMITS.zip) for any that is not given. */
    zip?: ZipSizeLimits;
}

/** The most a ZIP may unpack to: all of it together, and one file inside. */
export interface ZipSizeLimits {
    maxTotalBytes?: number;
    maxMemberBytes?: number;
}

/** Why a read ended as it did, when it was not a plain success. Nothing here is ever a file's name or text. */
export type ReadOutcome =
    /** The reader is busy: asking again in a moment may work. */
    | 'busy'
    /** The reader ran out of time. */
    | 'timeout'
    /** The reader hit its memory limit, or a size bound on what the file unpacks to. */
    | 'safety_limit'
    /** The reader stopped without an answer (a crash). */
    | 'crashed'
    /** The format can't be read here (an old .doc, a locked file, ZIP reading switched off). */
    | 'unsupported'
    /** The file is not what its type says, or it is damaged. */
    | 'invalid'
    /** Whoever asked is gone (a Forget): nothing is kept. */
    | 'cancelled';

export interface ReadMetadata {
    pageCount?: number;
    rowCount?: number;
    sheetCount?: number;
    slideCount?: number;
    /** A ZIP: how many entries it holds, and how many had their text extracted. */
    entryCount?: number;
    entriesRead?: number;
}

/** What a reader gives: the same shape FileParser gives a caller, without the link and type it was asked for. */
export interface ReadOutput {
    type: 'document';
    text?: string;
    summary: string;
    truncated?: boolean;
    /** The whole text's length in characters, when the reader knows it and `text` is only part of it. */
    totalChars?: number;
    metadata?: ReadMetadata;
    outcome?: ReadOutcome;
    /** Set by a reader that read the file and found no text in it: a caller reads this, never the words of `text` (a file's own words can look like a diagnostic). */
    noText?: boolean;
    /** What a spreadsheet operation made, or why it made nothing. */
    op?: SheetOpResult;
    /** What a spreadsheet check counted or found. */
    check?: SheetCheckResult;
}

/** A refusal with a reason a person can be told; the reader's caller turns it into a plain line. */
export class ReadRefusal extends Error {
    constructor(
        public readonly outcome: ReadOutcome,
        message: string
    ) {
        super(message);
        this.name = 'ReadRefusal';
    }
}

/** The labels a refusal or failure line uses for each reader. */
export const READER_LABEL: Record<ReaderKind, string> = {
    word: 'Word file',
    spreadsheet: 'spreadsheet',
    presentation: 'PowerPoint file',
    archive: 'ZIP file',
    pdf: 'PDF',
    email: 'email',
};
