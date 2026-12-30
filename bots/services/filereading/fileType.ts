/**
 * What kind of file a link gives, for one whose server does not say: from the file's first bytes and its name.
 */

/** Content types that name no kind of file. */
const UNNAMED_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/download', 'application/x-download', 'application/force-download', 'application/unknown']);

export function namesNoKind(type: string | null | undefined): boolean {
    return UNNAMED_TYPES.has((type ?? '').trim().toLowerCase());
}

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

const TYPE_BY_EXT: Record<string, string> = {
    pdf: 'application/pdf',
    eml: 'message/rfc822',
    docx: DOCX,
    doc: 'application/msword',
    xlsx: XLSX,
    xls: 'application/vnd.ms-excel',
    pptx: PPTX,
    ppsx: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
    ppt: 'application/vnd.ms-powerpoint',
    zip: 'application/zip',
    txt: 'text/plain',
    md: 'text/markdown',
    csv: 'text/csv',
    tsv: 'text/tab-separated-values',
    json: 'application/json',
    xml: 'application/xml',
    html: 'text/html',
    htm: 'text/html',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
};

function extensionOf(name: string): string {
    const dot = name.lastIndexOf('.');
    return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** A saved email opens with header lines and says it is MIME; a text file that only quotes an email does not do both. */
function looksLikeEmail(text: string): boolean {
    if (!/^(?:\uFEFF)?(?:From |(?:Delivered-To|Received|Return-Path|MIME-Version|From|To|Date|Subject|Message-ID|Content-Type|ARC-[\w-]+|DKIM-Signature|X-[\w-]+):)/i.test(text)) return false;
    return /^MIME-Version:/im.test(text) && /^(?:From|Subject|Date):/im.test(text);
}

/**
 * The type of a file from its first bytes, the type its server gave and its name; null when none of them tells.
 * A PDF's own signature wins over any type. Otherwise a type that names a kind stands.
 */
export function fileTypeOf(head: Uint8Array, declared: string | null, name: string): string | null {
    const bytes = Buffer.from(head.buffer, head.byteOffset, head.byteLength);
    if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
    if (!namesNoKind(declared)) return declared as string;
    const byName = TYPE_BY_EXT[extensionOf(name)];
    if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
        // An Office file is a ZIP: its name says which, or else the parts it opens with
        if (byName && (byName === DOCX || byName === XLSX || byName === PPTX || byName.endsWith('.slideshow'))) return byName;
        const start = bytes.toString('latin1');
        if (start.includes('word/')) return DOCX;
        if (start.includes('xl/')) return XLSX;
        if (start.includes('ppt/')) return PPTX;
        return 'application/zip';
    }
    if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
    if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
    if (bytes.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif';
    if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
    if (byName) return byName;
    const text = bytes.toString('utf8');
    if (looksLikeEmail(text)) return 'message/rfc822';
    if (/^\s*<(?:!doctype html|html)[\s>]/i.test(text)) return 'text/html';
    return null;
}
