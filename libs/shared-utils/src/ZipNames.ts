/*
 * How a name inside a ZIP reads. The bot server lists an archive's files with these, and the game finds one of them again by the same
 * rules, so both must read a name the same way.
 */

/** A name's bytes as text: UTF-8 when the archive says so or when they are UTF-8 (macOS does not say so), else byte for byte (latin1). */
export function zipNameText(bytes: Uint8Array, saysUtf8: boolean): string {
    try {
        return new TextDecoder("utf-8", { fatal: !saysUtf8, ignoreBOM: true }).decode(bytes);
    } catch {
        return Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
    }
}

/** One line, no control or reordering characters, no longer than a line of a list. */
/* eslint-disable no-control-regex */
export function oneLineName(name: string, max = 160): string {
    const line = name
        .normalize("NFC")
        .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "?")
        .replace(/\s+/g, " ")
        .trim();
    const shown = line || "unnamed";
    return shown.length > max ? `${shown.slice(0, max - 1)}…` : shown;
}
/* eslint-enable no-control-regex */
