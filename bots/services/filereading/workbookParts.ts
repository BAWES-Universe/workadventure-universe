/**
 * A second reader of a workbook's own parts (.xlsx is a ZIP of XML files), beside the spreadsheet library. It has two jobs:
 *
 *  1. say what the file holds cell by cell, so a copy is never built on a reading that silently dropped a cell or a link; and
 *  2. say what a rewrite by the library would lose (colours, dropdowns, formulas...), BEFORE anything is loaded into it.
 *
 * It reads bytes it is given and nothing else: it never follows a link, resolves an external entity or runs a formula. It is only
 * ever run in the parser process, after `meterOfficeFile` has counted what every part unpacks to.
 */
import { listEntries, openZip, readEntryBytes } from './ZipInspector';
import { ReadRefusal } from './types';
import { READ_LIMITS } from './limits';
import type { Loss } from './sheetOpTypes';

export interface RawCell {
    /** The cell's type as written: n (default), s, str, inlineStr, b, e, d. */
    t: string;
    /** The saved value as text: for a shared or inline string, the string itself. Undefined when there is no saved value. */
    v?: string;
    /** It holds a formula. */
    formula: boolean;
    /** Its style's place in the styles list. */
    style: number;
    /** Its words are written in several styles. */
    rich: boolean;
}

export interface RawLink {
    /** One cell or a range. */
    ref: string;
    /** The address it opens, with its place after `#` when it has one. */
    target: string;
}

export interface RawSheet {
    name: string;
    state: 'visible' | 'hidden' | 'veryHidden';
    cells: Map<string, RawCell>;
    links: RawLink[];
    rightToLeft: boolean;
    /** What a rewrite of this tab would lose. */
    losses: Set<Loss>;
    /** The tab's default column width and row height, which a rewrite has to be given back. */
    format?: SheetFormat;
}

export type SheetFormat = Record<string, string>;
/** The attributes of `sheetFormatPr` that decide what a tab looks like. */
const SHEET_FORMAT_ATTRS = ['baseColWidth', 'defaultColWidth', 'defaultRowHeight', 'customHeight', 'zeroHeight', 'thickTop', 'thickBottom'];

export interface RawWorkbook {
    sheets: RawSheet[];
    /** What a rewrite of the whole workbook would lose beyond its tabs. */
    losses: Set<Loss>;
    date1904: boolean;
    /** The font a cell with no style of its own is written in. */
    defaultFont?: DefaultFont;
}

export interface DefaultFont {
    name: string;
    size: string;
}

interface XmlTag {
    name: string;
    attrs: Record<string, string>;
    closing: boolean;
    selfClosing: boolean;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
    if (!text.includes('&')) return text;
    return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (whole, code: string) => {
        if (code[0] !== '#') return ENTITIES[code];
        const point = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return point >= 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole;
    });
}

/** The `_x000D_` form OOXML uses for characters XML can't hold. */
function decodeEscapes(text: string): string {
    return text.includes('_x') ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : text;
}

/** A tag name without its namespace prefix, except the prefix that says a part is a different language (mc:, x14:). */
function localName(name: string): string {
    const at = name.indexOf(':');
    return at < 0 ? name : name.slice(at + 1);
}

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<(\/?)([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTRIBUTE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Walk a part's tags and text in order. */
function walk(xml: string, onTag: (tag: XmlTag) => void, onText?: (text: string) => void): void {
    const token = new RegExp(TOKEN.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = token.exec(xml)) !== null) {
        if (match[1] !== undefined) {
            onText?.(match[1]);
        } else if (match[3] !== undefined) {
            const attrs: Record<string, string> = {};
            const attribute = new RegExp(ATTRIBUTE.source, 'g');
            let pair: RegExpExecArray | null;
            while ((pair = attribute.exec(match[4])) !== null) {
                // `r:id` is kept under its local name; a namespace declaration is not an attribute of interest
                if (pair[1].startsWith('xmlns')) continue;
                attrs[localName(pair[1])] = decodeEntities(pair[2] ?? pair[3] ?? '');
            }
            onTag({ name: localName(match[3]), attrs, closing: match[2] === '/', selfClosing: match[5] === '/' });
        } else if (match[6] !== undefined) {
            onText?.(decodeEntities(match[6]));
        }
    }
}

const PART_PATTERNS_KEPT: readonly RegExp[] = [
    /^\[Content_Types\]\.xml$/,
    /^_rels\/\.rels$/,
    /^docProps\/(app|core)\.xml$/,
    /^xl\/workbook\.xml$/,
    /^xl\/_rels\/workbook\.xml\.rels$/,
    /^xl\/worksheets\/[^/]+\.xml$/,
    /^xl\/worksheets\/_rels\/[^/]+\.rels$/,
    /^xl\/sharedStrings\.xml$/,
    /^xl\/styles\.xml$/,
    /^xl\/theme\/[^/]+\.xml$/,
    /^xl\/comments\d*\.xml$/,
    /^xl\/comments\/[^/]+\.xml$/,
    /^xl\/drawings\/[^/]+\.vml$/,
    /^xl\/metadata\.xml$/,
];

const PART_LOSSES: ReadonlyArray<[RegExp, Loss]> = [
    [/^xl\/(charts|chartsheets)\//, 'charts'],
    [/^xl\/(media|drawings)\//, 'pictures'],
    [/vbaProject|^xl\/(activeX|ctrlProps|macrosheets|dialogsheets)\//, 'macros'],
    [/^xl\/(externalLinks|queryTables)\/|^xl\/connections\.xml$/, 'outsideLinks'],
    [/^xl\/pivot/, 'pivotTables'],
    [/^xl\/tables\//, 'tableStyles'],
    [/^xl\/calcChain\.xml$/, 'formulas'],
];

/** A drawing whose one element holds nothing at all. */
const NOTHING_DRAWN = /^\uFEFF?\s*(?:<\?xml[^>]*\?>\s*)?<(?:\w+:)?wsDr\b[^>]*?(?:\/>|>\s*<\/(?:\w+:)?wsDr>)\s*$/;

function lossOfPart(path: string): Loss | null {
    if (PART_PATTERNS_KEPT.some((pattern) => pattern.test(path))) return null;
    return PART_LOSSES.find(([pattern]) => pattern.test(path))?.[1] ?? 'otherSettings';
}

/** Elements of a tab that the library writes back as they were (or that hold nothing a person sees). */
const SHEET_ELEMENTS_KEPT = new Set([
    'worksheet', 'sheetPr', 'outlinePr', 'pageSetUpPr', 'dimension', 'sheetViews', 'sheetView', 'selection', 'pane', 'sheetFormatPr', 'cols', 'col',
    'sheetData', 'row', 'c', 'v', 'is', 't', 'r', 'rPr', 'rPh', 'mergeCells', 'mergeCell', 'hyperlinks', 'hyperlink', 'phoneticPr', 'pageMargins',
    'ignoredErrors', 'ignoredError', 'legacyDrawing', 'autoFilter',
    // (inside rPr: the run is already counted as formatting)
    'b', 'i', 'u', 'strike', 'sz', 'color', 'rFont', 'family', 'scheme', 'charset', 'vertAlign', 'outline', 'shadow', 'condense', 'extend',
]);

const SHEET_ELEMENT_LOSSES: Record<string, Loss> = {
    f: 'formulas',
    dataValidations: 'dropdowns',
    dataValidation: 'dropdowns',
    conditionalFormatting: 'conditionalColours',
    tableParts: 'tableStyles',
    tablePart: 'tableStyles',
    drawing: 'pictures',
    picture: 'pictures',
    oleObjects: 'pictures',
    controls: 'macros',
    sheetProtection: 'protection',
    protectedRanges: 'protection',
    pageSetup: 'printSettings',
    headerFooter: 'printSettings',
    printOptions: 'printSettings',
    rowBreaks: 'printSettings',
    colBreaks: 'printSettings',
    filterColumn: 'filters',
    sortState: 'filters',
    tabColor: 'colours',
};

const on = (value: string | undefined): boolean => value === '1' || value === 'true';

/**
 * A tab's view settings that a rewrite gives back as they were, because they say the ordinary thing or nothing a person chose
 * (which cell was in sight). Any other setting, and any other value of one of these, is something a rewrite would lose.
 */
const ORDINARY_VIEW: Record<string, readonly string[] | null> = {
    workbookViewId: null,
    tabSelected: null,
    topLeftCell: null,
    uid: null,
    // (looked at on their own)
    rightToLeft: null,
    showGridLines: null,
    zoomScale: ['100'],
    zoomScaleNormal: ['100', '0'],
    zoomScalePageLayoutView: ['100', '0'],
    zoomScaleSheetLayoutView: ['100', '0'],
    view: ['normal'],
    showFormulas: ['0', 'false'],
    showZeros: ['1', 'true'],
    showRowColHeaders: ['1', 'true'],
    showOutlineSymbols: ['1', 'true'],
    showRuler: ['1', 'true'],
    showWhiteSpace: ['1', 'true'],
    defaultGridColor: ['1', 'true'],
    colorId: ['64'],
    windowProtection: ['0', 'false'],
};

const ordinaryView = (attrs: Record<string, string>): boolean =>
    Object.entries(attrs).every(([name, value]) => Object.prototype.hasOwnProperty.call(ORDINARY_VIEW, name) && (ORDINARY_VIEW[name]?.includes(value) ?? true));
const hasSecret = (attrs: Record<string, string>): boolean => !!(attrs.password || attrs.hashValue || attrs.workbookPassword || attrs.workbookHashValue);

/**
 * Office apps write many of these with nothing set in them (an empty protection, a portrait page at full size). Only a choice a
 * person could have made is something a rewrite would lose. An element not named here always counts.
 */
function chosen(name: string, attrs: Record<string, string>): boolean {
    switch (name) {
        case 'sheetProtection':
            return hasSecret(attrs) || on(attrs.sheet);
        case 'workbookProtection':
            return hasSecret(attrs) || on(attrs.lockStructure) || on(attrs.lockWindows);
        case 'printOptions':
            return on(attrs.headings) || on(attrs.gridLines) || on(attrs.horizontalCentered) || on(attrs.verticalCentered);
        case 'pageSetup':
            return (
                attrs.orientation === 'landscape' ||
                (attrs.scale ?? '100') !== '100' ||
                // Letter and A4 are what an app picks by itself
                !['1', '9'].includes(attrs.paperSize ?? '1') ||
                (attrs.fitToWidth ?? '1') !== '1' ||
                (attrs.fitToHeight ?? '1') !== '1' ||
                (attrs.cellComments ?? 'none') !== 'none' ||
                on(attrs.blackAndWhite) ||
                on(attrs.draft) ||
                (on(attrs.useFirstPageNumber) && (attrs.firstPageNumber ?? '1') !== '1')
            );
        case 'rowBreaks':
        case 'colBreaks':
            return attrs.count !== '0';
        default:
            return true;
    }
}

/** LibreOffice gives every file it converts this header (the tab's name) and footer (the page number), unasked. */
const UNASKED_HEADERS = new Set(['&C&"Times New Roman,Regular"&12&A', '&C&"Times New Roman,Regular"&12Page &P']);

/** A header or footer with words or a code in it that a person could have put there. */
function headerSays(xml: string): boolean {
    return [...xml.matchAll(/<(?:\w+:)?(?:odd|even|first)(?:Header|Footer)(?:\s[^>]*)?>([^<]+)</g)].some((match) => !UNASKED_HEADERS.has(decodeEntities(match[1])));
}

interface Style {
    /** A fill or a text colour. */
    coloured: boolean;
    /** Anything else a person sees: bold, borders, alignment. */
    formatted: boolean;
}

/** What each cell style shows beyond its number format, and the font the others are compared with. */
function readStyles(xml: string): { styles: Style[]; defaultFont?: DefaultFont } {
    const fonts: Array<{ coloured: boolean; formatted: boolean; name?: string; size?: string }> = [];
    const fills: boolean[] = [];
    const borders: boolean[] = [];
    const styles: Style[] = [];
    let section = '';
    let current: Style | null = null;
    walk(xml, (tag) => {
        if (['fonts', 'fills', 'borders', 'cellXfs', 'cellStyleXfs', 'dxfs', 'cellStyles', 'numFmts'].includes(tag.name)) {
            section = tag.closing || tag.selfClosing ? '' : tag.name;
            return;
        }
        if (tag.closing) return;
        if (section === 'fonts') {
            if (tag.name === 'font') fonts.push({ coloured: false, formatted: false });
            const font = fonts[fonts.length - 1];
            if (!font) return;
            // Theme colour 1 is the ordinary text colour
            if (tag.name === 'color' && !(tag.attrs.theme === '1' && !tag.attrs.tint) && !tag.attrs.auto && tag.attrs.indexed !== '8' && tag.attrs.rgb !== 'FF000000') font.coloured = true;
            if (['b', 'i', 'u', 'strike', 'outline', 'shadow'].includes(tag.name) && tag.attrs.val !== '0' && tag.attrs.val !== 'false' && tag.attrs.val !== 'none') font.formatted = true;
            if (tag.name === 'vertAlign' && tag.attrs.val !== 'baseline') font.formatted = true;
            if (tag.name === 'name' || tag.name === 'rFont') font.name = tag.attrs.val;
            if (tag.name === 'sz') font.size = tag.attrs.val;
        } else if (section === 'fills') {
            if (tag.name === 'fill') fills.push(false);
            if (tag.name === 'patternFill' && tag.attrs.patternType && !['none', 'gray125'].includes(tag.attrs.patternType)) fills[fills.length - 1] = true;
            if (tag.name === 'gradientFill') fills[fills.length - 1] = true;
        } else if (section === 'borders') {
            if (tag.name === 'border') borders.push(false);
            if (['left', 'right', 'top', 'bottom', 'diagonal'].includes(tag.name) && tag.attrs.style && tag.attrs.style !== 'none') borders[borders.length - 1] = true;
        } else if (section === 'cellXfs') {
            if (tag.name === 'xf') {
                const font = fonts[Number(tag.attrs.fontId ?? 0)];
                // Another typeface or size than the workbook's own is something a person chose
                const otherFont = !!font && (font.name !== fonts[0]?.name || font.size !== fonts[0]?.size);
                current = {
                    coloured: !!font?.coloured || !!fills[Number(tag.attrs.fillId ?? 0)],
                    formatted: !!font?.formatted || otherFont || !!borders[Number(tag.attrs.borderId ?? 0)],
                };
                styles.push(current);
            }
            if (current && tag.name === 'alignment' && Object.entries(tag.attrs).some(([key, value]) => !(key === 'vertical' && value === 'bottom') && !(key === 'horizontal' && value === 'general') && value !== '0' && value !== 'false')) current.formatted = true;
            // Every cell is "locked" unless someone said otherwise
            if (current && tag.name === 'protection' && (tag.attrs.locked === '0' || tag.attrs.locked === 'false' || on(tag.attrs.hidden))) current.formatted = true;
        }
    });
    const own = fonts[0];
    return { styles, ...(own?.name && own.size ? { defaultFont: { name: own.name, size: own.size } } : {}) };
}

/** The shared strings, in order, and which of them are written in several styles. */
function readSharedStrings(xml: string): Array<{ text: string; rich: boolean }> {
    const strings: Array<{ text: string; rich: boolean }> = [];
    let current: { text: string; rich: boolean } | null = null;
    let inText = false;
    let phonetic = false;
    walk(
        xml,
        (tag) => {
            if (tag.name === 'si') {
                if (tag.closing) current = null;
                else {
                    current = { text: '', rich: false };
                    strings.push(current);
                    if (tag.selfClosing) current = null;
                }
            } else if (tag.name === 'rPh') phonetic = !tag.closing && !tag.selfClosing;
            else if (tag.name === 'r' && !tag.closing && current) current.rich = true;
            else if (tag.name === 't') inText = !tag.closing && !tag.selfClosing;
        },
        (text) => {
            if (inText && !phonetic && current) current.text += text;
        }
    );
    for (const one of strings) one.text = decodeEscapes(one.text);
    return strings;
}

interface Relation {
    type: string;
    target: string;
    external: boolean;
}

function readRelations(xml: string | undefined): Map<string, Relation> {
    const out = new Map<string, Relation>();
    if (!xml) return out;
    walk(xml, (tag) => {
        if (tag.name !== 'Relationship' || tag.closing) return;
        out.set(tag.attrs.Id, { type: (tag.attrs.Type ?? '').split('/').pop() ?? '', target: tag.attrs.Target ?? '', external: tag.attrs.TargetMode === 'External' });
    });
    return out;
}

function partPath(target: string): string {
    const clean = target.replace(/^\/+/, '');
    return clean.startsWith('xl/') ? clean : `xl/${clean.replace(/^\.\//, '')}`;
}

function readSheet(sheet: RawSheet, xml: string, relations: Map<string, Relation>, strings: Array<{ text: string; rich: boolean }>, styles: Style[], nothingDrawn: ReadonlySet<string>): void {
    const usedStyles = new Set<number>();
    let cell: { ref: string; raw: RawCell; value: string; inline: string; hasValue: boolean } | null = null;
    let reading: 'v' | 't' | null = null;
    let phonetic = false;
    let rowNumber = 0;
    let column = 0;
    /** The element already counted as a loss that is being walked through: what it holds is not a second loss. */
    let inside: string | null = null;
    const finish = () => {
        if (!cell) return;
        const { ref, raw } = cell;
        if (raw.t === 's' && cell.hasValue) {
            const shared = strings[Number(cell.value)];
            if (!shared) throw new ReadRefusal('invalid', 'it names a string it does not hold');
            raw.v = shared.text;
            raw.rich = shared.rich;
        } else if (raw.t === 'inlineStr') raw.v = decodeEscapes(cell.inline);
        // A formula nobody has worked out is saved with an empty value by some writers (openpyxl): no value at all, unlike an
        // empty text a formula did give (`t="str"`)
        else if (cell.hasValue && !(raw.formula && raw.t !== 'str' && cell.value === '')) raw.v = raw.t === 'str' ? decodeEscapes(cell.value) : cell.value;
        if (raw.rich) sheet.losses.add('formatting');
        usedStyles.add(raw.style);
        sheet.cells.set(ref, raw);
        cell = null;
    };
    walk(
        xml,
        (tag) => {
            const { name, attrs, closing, selfClosing } = tag;
            if (inside) {
                if (closing && name === inside) inside = null;
            } else if (!closing) {
                const loss = SHEET_ELEMENT_LOSSES[name];
                if (loss) {
                    if (name === 'headerFooter' ? headerSays(xml) : name === 'drawing' ? !nothingDrawn.has(attrs.id) : chosen(name, attrs)) sheet.losses.add(loss);
                    if (!selfClosing) inside = name;
                } else if (!SHEET_ELEMENTS_KEPT.has(name)) sheet.losses.add('otherSettings');
            }
            if (name === 'row' && !closing) {
                rowNumber = attrs.r ? Number(attrs.r) : rowNumber + 1;
                column = 0;
                if (attrs.outlineLevel && attrs.outlineLevel !== '0') sheet.losses.add('grouping');
                if (attrs.s && attrs.customFormat === '1') usedStyles.add(Number(attrs.s));
            } else if (name === 'col' && !closing) {
                if (attrs.outlineLevel && attrs.outlineLevel !== '0') sheet.losses.add('grouping');
                if (attrs.style) usedStyles.add(Number(attrs.style));
            } else if (name === 'c') {
                if (closing) return finish();
                column += 1;
                const ref = attrs.r ?? `${columnLetters(column - 1)}${rowNumber}`;
                cell = { ref, raw: { t: attrs.t ?? 'n', formula: false, style: Number(attrs.s ?? 0), rich: false }, value: '', inline: '', hasValue: false };
                if (selfClosing) finish();
            } else if (name === 'f' && !closing && cell) cell.raw.formula = true;
            else if (name === 'v' && cell) {
                reading = closing || selfClosing ? null : 'v';
                if (!closing) cell.hasValue = true;
            } else if (name === 't' && cell) reading = closing || selfClosing ? null : 't';
            else if (name === 'r' && !closing && cell) cell.raw.rich = true;
            else if (name === 'rPh') phonetic = !closing && !selfClosing;
            else if (name === 'hyperlink' && !closing && attrs.ref) {
                const relation = attrs.id ? relations.get(attrs.id) : undefined;
                const base = relation?.target ?? '';
                const target = attrs.location ? `${base}#${attrs.location}` : base;
                if (target) sheet.links.push({ ref: attrs.ref, target });
            } else if (name === 'sheetView' && !closing) {
                if (attrs.rightToLeft === '1' || attrs.rightToLeft === 'true') sheet.rightToLeft = true;
                if (attrs.showGridLines === '0' || attrs.showGridLines === 'false' || !ordinaryView(attrs)) sheet.losses.add('otherSettings');
            } else if (name === 'sheetFormatPr' && !closing) {
                // Every row not listed is hidden: a rewrite would show them all
                if (on(attrs.zeroHeight)) sheet.losses.add('otherSettings');
                const kept = SHEET_FORMAT_ATTRS.flatMap((one) => (attrs[one] !== undefined && /^(?:\d+(?:\.\d+)?|true|false)$/.test(attrs[one]) && one !== 'zeroHeight' ? [[one, attrs[one]]] : []));
                if (kept.length) sheet.format = Object.fromEntries(kept) as SheetFormat;
            } else if (name === 'pane' && !closing) sheet.losses.add('frozenRows');
            else if (name === 'pageSetUpPr' && !closing && on(attrs.fitToPage)) sheet.losses.add('printSettings');
        },
        (text) => {
            if (!cell || !reading || phonetic) return;
            if (reading === 'v') cell.value += text;
            else cell.inline += text;
        }
    );
    for (const index of usedStyles) {
        if (styles[index]?.coloured) sheet.losses.add('colours');
        else if (styles[index]?.formatted) sheet.losses.add('formatting');
    }
}

export function columnLetters(column: number): string {
    let n = column + 1;
    let out = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}

/** Read a workbook's parts. `data` must already have passed `meterOfficeFile`. */
export async function readRawWorkbook(data: Buffer, deadline: number): Promise<RawWorkbook> {
    const limits = READ_LIMITS.office;
    const zip = await openZip(data);
    const parts = new Map<string, string>();
    const losses = new Set<Loss>();
    /** Drawings with nothing drawn in them, which some apps attach to every tab. */
    const emptyDrawings = new Set<string>();
    try {
        const listing = await listEntries(zip, { maxEntries: limits.maxEntries, deadline });
        if (listing.more) throw new ReadRefusal('safety_limit', 'it holds more parts than is safe to read here');
        for (const entry of listing.entries) {
            if (entry.directory && entry.declaredSize === 0) continue;
            // The printer driver's own data: the page settings a person sees are in the tab, and looked at there
            if (/^xl\/printerSettings\//.test(entry.path)) continue;
            const loss = lossOfPart(entry.path);
            if (/^xl\/drawings\/[^/]+\.xml$/.test(entry.path) && NOTHING_DRAWN.test((await readEntryBytes(zip, entry.entry, { maxEntryBytes: limits.maxEntryBytes, deadline })).toString('utf8'))) {
                emptyDrawings.add(entry.path);
                continue;
            }
            // Written by some apps with nothing in it
            if (entry.path === 'docProps/custom.xml' && !/<(?:\w+:)?property[\s>]/.test((await readEntryBytes(zip, entry.entry, { maxEntryBytes: limits.maxEntryBytes, deadline })).toString('utf8'))) continue;
            if (loss) {
                losses.add(loss);
                continue;
            }
            // A part named twice is read one way by one reader and another way by the next
            if (parts.has(entry.path)) throw new ReadRefusal('invalid', 'it holds the same part twice');
            const bytes = await readEntryBytes(zip, entry.entry, { maxEntryBytes: limits.maxEntryBytes, deadline });
            parts.set(entry.path, bytes.toString('utf8'));
        }
    } finally {
        zip.close();
    }
    const book = parts.get('xl/workbook.xml');
    if (!book) throw new ReadRefusal('unsupported', 'it is not a workbook that can be read here');

    for (const [path, xml] of parts) {
        // A comment box is the only drawing a rewrite puts back
        if (path.endsWith('.vml') && [...xml.matchAll(/ObjectType\s*=\s*["']([^"']*)["']/g)].some((match) => match[1] !== 'Note')) losses.add('pictures');
    }

    const strings = parts.has('xl/sharedStrings.xml') ? readSharedStrings(parts.get('xl/sharedStrings.xml') as string) : [];
    const { styles, defaultFont } = parts.has('xl/styles.xml') ? readStyles(parts.get('xl/styles.xml') as string) : { styles: [] as Style[], defaultFont: undefined };
    const bookRelations = readRelations(parts.get('xl/_rels/workbook.xml.rels'));
    const listed: Array<{ name: string; state: RawSheet['state']; id: string }> = [];
    let date1904 = false;
    let name: { builtIn: string } | null = null;
    walk(book, (tag) => {
        if (tag.closing) {
            if (tag.name === 'definedName') name = null;
            return;
        }
        if (tag.name === 'sheet' && tag.attrs.id) {
            const state = tag.attrs.state === 'hidden' || tag.attrs.state === 'veryHidden' ? tag.attrs.state : 'visible';
            listed.push({ name: tag.attrs.name ?? '', state, id: tag.attrs.id });
        } else if (tag.name === 'workbookPr') date1904 = tag.attrs.date1904 === '1' || tag.attrs.date1904 === 'true';
        else if (tag.name === 'definedName') {
            name = { builtIn: tag.attrs.name ?? '' };
            // A filter's own range comes with the filter; a print range is a print setting
            if (name.builtIn.startsWith('_xlnm.Print')) losses.add('printSettings');
            else if (name.builtIn !== '_xlnm._FilterDatabase') losses.add('namedRanges');
        } else if (tag.name === 'workbookProtection') {
            if (chosen(tag.name, tag.attrs)) losses.add('protection');
        }
        // "Open as read-only" and a password to change it
        else if (tag.name === 'fileSharing') {
            if (on(tag.attrs.readOnlyRecommended) || tag.attrs.reservationPassword || tag.attrs.hashValue) losses.add('protection');
        } else if (tag.name === 'calcPr') {
            // Formulas worked out only when asked, or with the rounded numbers as shown: a rewrite loses both settings
            const manual = !!tag.attrs.calcMode && tag.attrs.calcMode !== 'auto';
            if (manual || tag.attrs.fullPrecision === '0' || tag.attrs.fullPrecision === 'false' || on(tag.attrs.iterate)) losses.add('otherSettings');
        } else if (tag.name === 'workbookView') {
            // The row of tabs or a scroll bar switched off, or the whole window hidden
            const off = (value: string | undefined) => value === '0' || value === 'false';
            if (off(tag.attrs.showSheetTabs) || off(tag.attrs.showHorizontalScroll) || off(tag.attrs.showVerticalScroll) || (!!tag.attrs.visibility && tag.attrs.visibility !== 'visible'))
                losses.add('otherSettings');
        } else if (tag.name === 'externalReference') losses.add('outsideLinks');
        else if (tag.name === 'pivotCache') losses.add('pivotTables');
    });

    const sheets: RawSheet[] = listed.map((one) => {
        const relation = bookRelations.get(one.id);
        const sheet: RawSheet = { name: one.name, state: one.state, cells: new Map(), links: [], rightToLeft: false, losses: new Set() };
        if (!relation || relation.type !== 'worksheet') {
            // A chart or macro tab holds no cells
            sheet.losses.add(relation?.type === 'chartsheet' ? 'charts' : 'otherSettings');
            return sheet;
        }
        const path = partPath(relation.target);
        const xml = parts.get(path);
        if (xml === undefined) throw new ReadRefusal('invalid', 'a tab is missing from it');
        const relationsPath = path.replace(/([^/]+)$/, '_rels/$1.rels');
        const relations = readRelations(parts.get(relationsPath));
        const nothingDrawn = new Set<string>();
        for (const [id, link] of relations) {
            if (link.type === 'drawing' && emptyDrawings.has(partPath(link.target.replace(/^\.\.\//, '')))) {
                relations.delete(id);
                nothingDrawn.add(id);
                continue;
            }
            if (!['hyperlink', 'comments', 'vmlDrawing'].includes(link.type)) sheet.losses.add(link.type === 'drawing' ? 'pictures' : link.type === 'table' ? 'tableStyles' : 'otherSettings');
        }
        readSheet(sheet, xml, relations, strings, styles, nothingDrawn);
        return sheet;
    });
    if (new Set(sheets.map((sheet) => sheet.rightToLeft)).size > 1) losses.add('direction');
    return { sheets, losses, date1904, ...(defaultFont ? { defaultFont } : {}) };
}
