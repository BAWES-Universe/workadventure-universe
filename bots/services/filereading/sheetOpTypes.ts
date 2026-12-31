/**
 * What the spreadsheet tools ask of the parser process and what it answers (#2200). Code moves the cells: a request names a tab, a
 * column or cell addresses with typed values, never rows of text, and an answer is either files that were reopened and compared, or
 * why nothing was made.
 */
import type { TabReceipt } from '../../ai/MakeFileTool';

export type CellChange = {
    /** The tab; left out when the workbook has one tab with anything on it. */
    tab?: string;
    /** The address, like B7. */
    cell: string;
    /** What the new value is. `clear` removes it; `text` with an empty value is an empty text. */
    type: 'text' | 'number' | 'yes_no' | 'date' | 'clear';
    value?: string;
};

export type SheetOp = { /** The source file's name without its extension, for naming what is made. */ base: string } & (
    | { op: 'copy'; tabs?: string[]; name?: string }
    | { op: 'split'; tab?: string; column?: string; headerRow?: number }
    | { op: 'edit'; changes: CellChange[]; valuesOnly: boolean }
);

/** What a rewrite of a workbook would not carry over. */
export type Loss =
    | 'colours'
    | 'formatting'
    | 'dropdowns'
    | 'formulas'
    | 'conditionalColours'
    | 'frozenRows'
    | 'namedRanges'
    | 'charts'
    | 'pictures'
    | 'macros'
    | 'outsideLinks'
    | 'pivotTables'
    | 'tableStyles'
    | 'protection'
    | 'printSettings'
    | 'filters'
    | 'grouping'
    | 'direction'
    | 'otherSettings';

export type DeclineReason =
    | 'old_format'
    | 'locked'
    | 'no_such_tab'
    | 'hidden_tab'
    | 'empty_tab'
    | 'formula_without_value'
    | 'link_formula'
    | 'unreliable_read'
    | 'merged_rows'
    | 'unclear_key'
    | 'bad_header_row'
    | 'too_many_parts'
    | 'too_many_cells'
    | 'too_many_tabs'
    | 'too_big'
    | 'bad_cell'
    | 'duplicate_cell'
    | 'merged_cell'
    | 'bad_value'
    | 'number_would_change'
    | 'mismatch';

export interface Problem {
    reason: DeclineReason;
    /** The tab or part limit used by this job, even if Orbit has refreshed it since. */
    limit?: number;
    tab?: string;
    cell?: string;
    /** The row they said holds the column names. */
    row?: number;
}

export interface TabFacts extends TabReceipt {
    /** Cells that hold a web address, clickable or typed, each counted once. */
    addressCells: number;
}

export interface SheetFile {
    name: string;
    /** The file's bytes. */
    base64: string;
    /** Counted from the file after it was reopened; a hidden tab is never counted. */
    tabs: TabFacts[];
}

export interface SheetFacts {
    /** Every value and link target was compared with the source and matched. */
    links: number;
    /** Formulas written as the values they were saved with. */
    savedFormulas: number;
    /** What the source has that the new file does not keep. */
    notCarried: Loss[];
    /** Hidden tabs that were left out. */
    hiddenTabsLeftOut: number;
    /** Split: the column it was split by, data rows, rows left out. */
    column?: string;
    rows?: number;
    blankRows?: number;
    repeatedHeaders?: number;
    /** Split: the part holding the rows with no value in the column. */
    blankPart?: { name: string; rows: number };
    /** The tab has no row of column names: it was split by the column's letter, and every row counts as data. */
    noHeadings?: true;
    /** Split: which tab and column it was, so a set sent in part is told from another split of the same file. */
    splitOf?: string;
    /** Split: rows above the column names, copied into every file. */
    titleRows?: number;
    /** Split: the tab's hidden columns, which are in every file, and hidden rows, which are in their files. */
    hiddenColumns?: boolean;
    hiddenRows?: boolean;
    /** Links that point to a tab that is not in the new file. */
    linksToLeftOut?: number;
    /** Split: values that differ only in spaces, letter case or kind (the number 7 and the text "7"), kept apart. */
    lookAlikes?: Array<[string, string]>;
    /** Edit: the cells changed, those that already held the asked value, and those whose link was kept or removed. */
    changed?: Array<{ tab: string; cell: string }>;
    already?: Array<{ tab: string; cell: string }>;
    linksKept?: string[];
    linksRemoved?: string[];
}

export type SheetOpResult =
    | { status: 'ok'; digest: string; files: SheetFile[]; facts: SheetFacts }
    /** Something only the person can say. */
    | { status: 'ask'; about: 'tab'; options: string[] }
    // `letters`: the tab has no row of column names, and the choices are column letters
    | { status: 'ask'; about: 'column'; options: string[]; letters?: true }
    /** More than one row could hold the column names: each with its number in the sheet and what it says. */
    | { status: 'ask'; about: 'row'; options: Array<{ row: number; names: string[] }>; none?: true }
    | { status: 'declined'; problems: Problem[]; /** Tabs that could be done on their own. */ otherTabs: string[]; /** Tab names that exist, for a name that didn't. */ tabs?: string[] }
    /** A change that would lose something: nothing was written. */
    | { status: 'unsafe'; losses: Loss[]; valuesCopyPossible: boolean }
    | { status: 'unchanged'; already: Array<{ tab: string; cell: string }> };

/**
 * Check (#2200 step 3): count what a workbook holds, or compare one tab with another, cell by cell. Nothing is written.
 * "The file" is what is being checked; "the source" is what it is checked against.
 */
export interface SheetCheckOp {
    /** The file's tab. Left out: every tab, or the one tab with anything on it. */
    tab?: string;
    /** Compare instead of count. `otherFile` says the source is a second file, whose bytes follow the file's own. */
    against?: { tab?: string; otherFile: boolean };
    /** Match rows by this column's values instead of by their place. */
    key?: string;
    /** The source's column to match by, when it is called something else there. */
    againstKey?: string;
    /** With `key`: the row that holds the column names, once they were asked which. 0: they said there are none. */
    headerRow?: number;
    /** The same for the source, whose column names may be on another row. */
    againstHeaderRow?: number;
    /** Cell addresses that were meant to differ. */
    expected?: string[];
    /** Where the second file's bytes start. Set by the bot server when it puts the two together. */
    secondAt?: number;
}

export interface TabCount {
    name: string;
    /** Rows with anything in them, a heading row included. */
    rows: number;
    /** Cells that hold a web address, clickable or typed, each counted once. */
    addressCells: number;
    /** Those of them that open the address when clicked. */
    clickable: number;
    /** How many different addresses they hold. */
    destinations: number;
    /** Cells whose text only mentions a web address among other words: in none of the numbers above. */
    mentioned: number;
    /** Cells that could not be worked out, so the counts are "at least": the first of them, and how many in all. */
    uncounted: string[];
    uncountedCount: number;
}

/** `added` is only in the file being checked, `removed` only in the source. */
export type Difference =
    | { kind: 'value' | 'link' | 'added' | 'removed'; tab: string; cell: string }
    | { kind: 'value' | 'link'; tab: string; key: string; column: string }
    | { kind: 'row_added' | 'row_removed'; tab: string; key: string }
    | { kind: 'column_added' | 'column_removed'; tab: string; column: string }
    | { kind: 'tab_added' | 'tab_removed'; tab: string };

export interface SheetComparison {
    status: 'compared';
    /** `matched` only when every part of the named scope was compared and nothing differed. */
    verdict: 'matched' | 'expected_edits_only' | 'differences' | 'incomplete';
    /** The two files are the same bytes. */
    identical: boolean;
    /** The tabs compared with each other. */
    pairs: Array<{ file: string; source: string }>;
    /** Every difference found, counted in full; `shown` lists the first of them. */
    total: number;
    shown: Difference[];
    /** What could not be compared: tabs, and cells by address. */
    uncheckedTabs: string[];
    uncheckedCells: Array<{ tab: string; cell: string }>;
    uncheckedCount: number;
    /** Same number, shown differently. Not a difference in value. */
    shownDifferently: Array<{ tab: string; cell: string }>;
    /** How many there are in all; the list holds the first of them. */
    shownDifferentlyCount: number;
    /** Links were among what was compared. */
    links: boolean;
    /** A formula was compared by the value it was saved with. */
    formulas: boolean;
    /** Hidden tabs that were not looked into, when whole files were compared. */
    hiddenTabs: number;
    /** Cells that were meant to differ and don't. */
    expectedSame: Array<{ tab: string; cell: string }>;
    /** Matched by this column's values. */
    keyColumn?: string;
    reordered?: boolean;
    repeatedHeaders?: number;
}

export type SheetCheckResult =
    | { status: 'ask'; about: 'tab'; side: 'file' | 'source'; options: string[] }
    | { status: 'ask'; about: 'column'; side: 'file' | 'source'; tab: string; options: string[]; letters?: true }
    /** More than one row could hold the column names, in the file or the source. */
    | { status: 'ask'; about: 'row'; side: 'file' | 'source'; tab: string; options: Array<{ row: number; names: string[] }>; none?: true }
    | { status: 'declined'; problems: Problem[]; tabs?: string[] }
    /** `tabCount` is every visible tab asked about; `tabs` holds the first of them. */
    | { status: 'counted'; tabs: TabCount[]; tabCount: number; hiddenTabs: number; uncheckedTabs: string[] }
    /** Rows can't be matched by that column. */
    | { status: 'unsupported'; reason: 'duplicate_key' | 'blank_key' | 'duplicate_heading' | 'unclear_key'; side: 'file' | 'source'; tab: string; column: string; value?: string; cell?: string }
    | SheetComparison;
