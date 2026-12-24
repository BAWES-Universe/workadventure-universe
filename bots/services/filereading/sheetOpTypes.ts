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
