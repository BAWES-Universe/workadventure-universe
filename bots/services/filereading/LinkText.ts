/**
 * Link addresses found in a file, written as inert text. Nothing here opens, resolves or follows an address: a file's links are
 * only ever shown, never visited, and one that could do harm when opened is named as unsafe instead of shown.
 */

const MAX_TARGET_CHARS = 2048;

export type LinkKind = 'web' | 'mail' | 'phone' | 'inside' | 'relative' | 'unsafe';

export interface DescribedLink {
    kind: LinkKind;
    /** The address as text to show, or empty when it is not shown. */
    text: string;
}

/** Control characters, line breaks and the marks that reorder text can't be in an address that is shown. */
function cleaned(target: string): string {
    return target.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028-\u202E\u2066-\u2069\uFEFF]/g, '').trim();
}

/** How a link target is shown: web, mail and phone addresses as they are; anything that runs or reads something else is named unsafe. */
export function describeLink(rawTarget: string | undefined | null): DescribedLink | null {
    if (!rawTarget) return null;
    const target = cleaned(String(rawTarget));
    if (!target) return null;
    if (target.startsWith('#')) return { kind: 'inside', text: '' };
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1]?.toLowerCase();
    if (!scheme) {
        // A path to another file (a link out of a folder of documents): shown as written, never followed
        return { kind: 'relative', text: target.slice(0, MAX_TARGET_CHARS) };
    }
    if (scheme === 'http' || scheme === 'https') return { kind: 'web', text: target.slice(0, MAX_TARGET_CHARS) };
    if (scheme === 'mailto') return { kind: 'mail', text: target.slice(7).slice(0, MAX_TARGET_CHARS) };
    if (scheme === 'tel') return { kind: 'phone', text: target.slice(4).slice(0, MAX_TARGET_CHARS) };
    return { kind: 'unsafe', text: '' };
}

/** A link written after its words: `words (https://…)`. Nothing is added for a link inside the document, or the words are the address. */
export function withLink(label: string, rawTarget: string | undefined | null): string {
    const link = describeLink(rawTarget);
    if (!link || link.kind === 'inside') return label;
    if (link.kind === 'unsafe') return `${label} (link not shown: not a web address)`;
    if (link.kind === 'relative') return `${label} (link to ${link.text}, not opened)`;
    const words = label.trim().replace(/^mailto:|^tel:/i, '');
    // The scheme and host do not care about case, the rest of an address does: /Reports and /reports can be different pages
    const same = link.kind === 'web' ? sameWebAddress(words, link.text) : words.toLowerCase() === link.text.toLowerCase();
    return same ? label : `${label} (${link.text})`;
}

function sameWebAddress(a: string, b: string): boolean {
    const fold = (address: string) => address.replace(/^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)/i, (head) => head.toLowerCase());
    return fold(a) === fold(b);
}
