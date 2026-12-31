/**
 * Synthetic files for the reader tests: ZIPs, Word files and workbooks built in memory from made-up text. No real document is
 * ever used in a test.
 */
import { deflateRawSync } from 'zlib';

function crc32(data: Buffer): number {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc ^= byte;
        for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipItem {
    name: string;
    data: string | Buffer;
    /** Overrides the size the headers state, to make a lying archive. */
    declaredSize?: number;
    /** Stored, not deflated. */
    stored?: boolean;
    /** The general purpose bit flag (bit 0: encrypted). */
    flags?: number;
    /** The "version made by" and external attributes, for a Unix link or folder. */
    unixMode?: number;
}

/** A ZIP built in memory. */
export function makeZip(entries: ZipItem[]): Uint8Array {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const entry of entries) {
        const raw = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
        const compressed = entry.stored ? raw : deflateRawSync(raw);
        const name = Buffer.from(entry.name, 'utf8');
        const size = entry.declaredSize ?? raw.length;
        const crc = crc32(raw);
        const method = entry.stored ? 0 : 8;
        const flags = (entry.flags ?? 0) | 0x800;

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(flags, 6);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(size, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, compressed);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(entry.unixMode !== undefined ? (3 << 8) | 20 : 20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(flags, 8);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(size, 24);
        central.writeUInt16LE(name.length, 28);
        if (entry.unixMode !== undefined) central.writeUInt32LE((entry.unixMode << 16) >>> 0, 38);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);

        offset += local.length + name.length + compressed.length;
    }
    const centralDir = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralDir.length, 12);
    end.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...locals, centralDir, end]));
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A Word file whose body is the given WordprocessingML, with the given link relationships (id → address). */
export function makeDocx(bodyXml: string, links: Record<string, string> = {}, extraParts: ZipItem[] = []): Uint8Array {
    const rels = Object.entries(links)
        .map(([id, target]) => `<Relationship Id="${id}" Type="${R_NS}/hyperlink" Target="${target}" TargetMode="External"/>`)
        .join('');
    return makeZip([
        {
            name: '[Content_Types].xml',
            data:
                '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
                '<Default Extension="xml" ContentType="application/xml"/>' +
                '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        },
        {
            name: '_rels/.rels',
            data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R_NS}/officeDocument" Target="word/document.xml"/></Relationships>`,
        },
        {
            name: 'word/_rels/document.xml.rels',
            data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
        },
        { name: 'word/document.xml', data: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${bodyXml}</w:body></w:document>` },
        ...extraParts,
    ]);
}

export function para(text: string): string {
    return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

export function linkPara(before: string, label: string, linkId: string, after = ''): string {
    return `<w:p><w:r><w:t xml:space="preserve">${before}</w:t></w:r><w:hyperlink r:id="${linkId}"><w:r><w:t>${label}</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve">${after}</w:t></w:r></w:p>`;
}

/** The bytes of a legacy Office file (an OLE container header), which is also what a locked Office file looks like. */
export function oleBytes(): Uint8Array {
    const bytes = new Uint8Array(2048);
    bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    return bytes;
}

/** A one-page PDF with the given line of text (built by hand, so no PDF library is needed to make it). */
export function makePdf(text: string): Uint8Array {
    const objs: string[] = [];
    const add = (body: string) => objs.push(body);
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>');
    const stream = `BT /F1 18 Tf 20 100 Td (${text}) Tj ET`;
    add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objs.forEach((body, i) => {
        offsets.push(out.length);
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return new Uint8Array(Buffer.from(out, 'latin1'));
}

/** A PDF of one page per text, each 300 by 400 points, in a font the file names and does not carry. */
export function makePagedPdf(texts: string[]): Uint8Array {
    const font = 3 + texts.length * 2;
    const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${texts.map((_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${texts.length} >>`];
    texts.forEach((text, i) => {
        const stream = `BT /F1 24 Tf 20 200 Td (${text}) Tj ET`;
        objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${font} 0 R >> >> >>`);
        objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    });
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objs.forEach((body, i) => {
        offsets.push(out.length);
        out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return new Uint8Array(Buffer.from(out, 'latin1'));
}

/** A workbook that is password-protected: an OLE container that holds an encrypted package, as Excel writes one (agile encryption, 4.4). */
export function lockedWorkbook(): Uint8Array {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { CFB } = require('xlsx');
    const cfb = CFB.utils.cfb_new();
    CFB.utils.cfb_add(cfb, 'EncryptionInfo', Buffer.concat([Buffer.from([4, 0, 4, 0]), Buffer.alloc(60)]));
    CFB.utils.cfb_add(cfb, 'EncryptedPackage', Buffer.alloc(4096, 1));
    return new Uint8Array(CFB.write(cfb, { type: 'buffer' }));
}

/** A zlib stream of `size` spaces in one Flate block (a real compressor would end a block long before that). */
export function oneBlock(size: number, ended = true): Buffer {
    const out: number[] = [0x78, 0x9c];
    let held = 0;
    let bits = 0;
    const put = (value: number, length: number) => {
        held |= value << bits;
        bits += length;
        while (bits >= 8) {
            out.push(held & 0xff);
            held >>>= 8;
            bits -= 8;
        }
    };
    // A Huffman code goes in from its first bit
    const code = (value: number, length: number) => {
        for (let i = length - 1; i >= 0; i--) put((value >> i) & 1, 1);
    };
    put(1, 1); // the last block
    put(1, 2); // with the fixed codes
    code(0x30 + 0x20, 8); // one space
    for (let i = 0; i < Math.ceil(size / 258); i++) {
        code(0xc5, 8); // 258 more
        code(0, 5); // of the byte before
    }
    if (ended) code(0, 7);
    put(0, 7);
    return Buffer.from(out);
}
