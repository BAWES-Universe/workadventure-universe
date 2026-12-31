/**
 * Synthetic workbooks for the spreadsheet tool tests (#2200), built in memory from made-up data, and a second reader of a made
 * file's raw parts that shares no code with the one under test.
 */
import * as XLSX from 'xlsx';
import yauzl from 'yauzl';
import { makeZip } from './office';

export type Rows = Array<Array<string | number | boolean | null>>;

export interface TabSpec {
    name: string;
    rows: Rows;
    /** Run on the sheet object after its rows are in it. */
    with?: (sheet: XLSX.WorkSheet) => void;
    hidden?: boolean;
}

export function workbook(tabs: TabSpec[], options: { date1904?: boolean; rightToLeft?: boolean } = {}): Uint8Array {
    const book = XLSX.utils.book_new();
    for (const tab of tabs) {
        const sheet = XLSX.utils.aoa_to_sheet(tab.rows);
        tab.with?.(sheet);
        XLSX.utils.book_append_sheet(book, sheet, tab.name);
    }
    (book as any).Workbook = {
        Sheets: tabs.map((tab) => ({ Hidden: tab.hidden ? 1 : 0 })),
        WBProps: { date1904: !!options.date1904 },
        ...(options.rightToLeft ? { Views: [{ RTL: true }] } : {}),
    };
    return new Uint8Array(XLSX.write(book, { type: 'buffer', bookType: 'xlsx', cellStyles: true }) as Buffer);
}

/** Every part of a ZIP as text. */
export function partsOf(bytes: Uint8Array): Promise<Map<string, string>> {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(Buffer.from(bytes), { lazyEntries: true }, (error, zip) => {
            if (error || !zip) return reject(error);
            const parts = new Map<string, string>();
            zip.on('end', () => resolve(parts));
            zip.on('entry', (entry) =>
                zip.openReadStream(entry, (failed, stream) => {
                    if (failed || !stream) return reject(failed);
                    const chunks: Buffer[] = [];
                    stream.on('data', (chunk) => chunks.push(chunk));
                    stream.on('end', () => {
                        parts.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
                        zip.readEntry();
                    });
                })
            );
            zip.readEntry();
        });
    });
}

/** The same workbook with some of its parts rewritten, added or left out: how a file a spreadsheet app made is imitated. */
export async function patched(bytes: Uint8Array, patch: (parts: Map<string, string>) => void): Promise<Uint8Array> {
    const parts = await partsOf(bytes);
    patch(parts);
    return makeZip([...parts].map(([name, data]) => ({ name, data })));
}

/** Replace once, failing loudly when the fixture no longer holds what is expected. */
export function swap(parts: Map<string, string>, path: string, from: string | RegExp, to: string): void {
    const before = parts.get(path);
    if (before === undefined) throw new Error(`no part ${path}`);
    const after = before.replace(from, to);
    if (after === before) throw new Error(`nothing to replace in ${path}`);
    parts.set(path, after);
}

const unescape = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export interface SecondTab {
    name: string;
    state: string;
    /** Saved value as written, by address. */
    values: Record<string, string>;
    /** Link address, with its place, by address. */
    links: Record<string, string>;
    xml: string;
}

/** A made file read straight from its parts. */
export async function secondRead(bytes: Uint8Array): Promise<SecondTab[]> {
    const parts = await partsOf(bytes);
    const shared = [...(parts.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((si) =>
        unescape([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(''))
    );
    const book = parts.get('xl/workbook.xml') as string;
    return [...book.matchAll(/<sheet ([^>]*?)\/>/g)].map((match, index) => {
        const attribute = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(match[1])?.[1];
        const xml = parts.get(`xl/worksheets/sheet${index + 1}.xml`) as string;
        const values: Record<string, string> = {};
        for (const cell of xml.matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const raw = /<v(?: [^>]*)?>([\s\S]*?)<\/v>/.exec(cell[3] ?? '')?.[1] ?? (/<v\/>/.test(cell[3] ?? '') ? '' : undefined);
            if (raw === undefined) continue;
            values[cell[1]] = / t="s"/.test(cell[2]) ? shared[Number(raw)] : unescape(raw);
        }
        const relations = new Map(
            [...(parts.get(`xl/worksheets/_rels/sheet${index + 1}.xml.rels`) ?? '').matchAll(/<Relationship ([^>]*?)\/>/g)].map((r) => [
                /Id="([^"]*)"/.exec(r[1])![1],
                unescape(/Target="([^"]*)"/.exec(r[1])![1]),
            ])
        );
        const links: Record<string, string> = {};
        for (const link of xml.matchAll(/<hyperlink ([^>]*?)\/>/g)) {
            const of = (name: string) => new RegExp(`(?:^| )${name}="([^"]*)"`).exec(link[1])?.[1];
            const place = of('location');
            links[of('ref')!] = `${relations.get(of('r:id') ?? '') ?? ''}${place ? `#${unescape(place)}` : ''}`;
        }
        return { name: unescape(attribute('name')!), state: attribute('state') ?? 'visible', values, links, xml };
    });
}

/** A made-up link that looks signed: a long query and a fragment, both of which a retype tends to lose. */
export const signed = (n: number) => `https://files.example.test/orders/item-${n}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=${'0f9a'.repeat(16)}${n}&expires=900#sheet=${n}`;
