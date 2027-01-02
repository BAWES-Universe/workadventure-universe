import { bytesMatchKind, extensionOf, fileKindOf, imageMimeTypeOf } from "../fileKinds";
import { decodeText, indentJson } from "../textFiles";
import { drawImage, imageOf, sheet, textPage, thumbImage } from "./canvas";
import { markdownPage } from "./markdownPage";
import { archive, legacyWords, pdf, slides, table, word } from "./documents";
import type { Conversion, Preview } from "./preview";

export function noteText(ext: string, source: string) {
    const lines = source.replace(/\r?\n[ \t]/g, " ");
    const field = (key: string) => new RegExp("^" + key + "(?:;[^:\r\n]*)?:(.*)$", "im").exec(lines)?.[1]?.trim();
    if (ext === "ics")
        return [
            field("DTSTART")
                ?.replace(/^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d).*)?$/, "$1-$2-$3  $4:$5")
                .replace(/\s+:$/, ""),
            field("SUMMARY"),
        ]
            .filter(Boolean)
            .join("\n");
    if (ext === "vcf") return field("FN") ?? field("N")?.replace(/;/g, " ") ?? "";
    if (ext === "eml") return [field("Subject"), field("From")].filter(Boolean).join("\n");
    if (ext === "json") return indentJson(source);
    if (ext === "rtf") return source.replace(/\\[a-z]+-?\d* ?|[{}]/gi, "").trim();
    return source.trim();
}

async function converted(file: File, convert?: Conversion): Promise<string | undefined> {
    try {
        const blob = await convert?.(file);
        return blob ? await thumbImage(blob) : undefined;
    } catch {
        return undefined;
    }
}

async function inside(file: File, convert?: Conversion): Promise<Preview> {
    if (!file.size) return { reason: "empty" };
    const ext = extensionOf(file.name);
    const kind = fileKindOf(file.name);
    const bytes = await file.arrayBuffer();
    const raw = new Uint8Array(bytes);
    const signature = new TextDecoder("latin1").decode(raw.subarray(0, 64));
    const compound = signature.startsWith("\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1");
    if (compound || signature.startsWith("PK")) {
        const { protectedSlides } = await import("../slides");
        if (protectedSlides(bytes)) return { reason: "password" };
    }
    if (/^html?$/.test(ext)) {
        if (!bytesMatchKind("text", file.name, raw)) return { reason: "damaged" };
        const picture = await converted(file, convert);
        return picture ? { picture } : { reason: "unknown" };
    }
    if (/^(doc|ppt|odt|odp|rtf)$/.test(ext)) {
        const valid =
            ext === "rtf"
                ? signature.startsWith("{\\rtf")
                : ext.startsWith("o")
                ? signature.startsWith("PK")
                : compound;
        if (!valid) return { reason: "damaged" };
        const picture = await converted(file, convert);
        if (picture) return { picture };
        if (ext.startsWith("o")) return archive(bytes, ext);
        const words = ext === "rtf" ? noteText(ext, decodeText(raw).text) : await legacyWords(bytes, ext === "doc");
        return words ? { picture: textPage(words) } : { reason: "missing" };
    }
    if (kind && kind !== "audio" && !bytesMatchKind(kind, file.name, raw)) return { reason: "damaged" };
    if (kind === "pdf") return pdf(bytes);
    if (kind === "word") return word(bytes);
    if (kind === "slides") {
        try {
            return await slides(bytes);
        } catch (error) {
            const reason = (error as { reason?: string }).reason;
            if (reason === "password") return { reason: "password" };
            if (reason === "size" || reason === "invalid") return { reason: "damaged" };
            const picture = await converted(file, convert);
            return picture ? { picture } : { ...(await archive(bytes, ext)), extracted: true };
        }
    }
    if (kind === "excel" || kind === "csv") return table(bytes, kind === "csv");
    if (/^(zip|pages|numbers|key)$/.test(ext)) return archive(bytes, ext);
    if (kind === "audio") return (await import("./media")).audio(file, bytes);
    if (/^(webm|mp4|m4v|mov)$/.test(ext)) {
        if (!signature.startsWith("\x1aE\xdf\xa3") && signature.slice(4, 8) !== "ftyp") return { reason: "damaged" };
        return (await import("./media")).video(file);
    }
    if (/^(stl|obj|glb)$/.test(ext)) return { picture: await (await import("./model")).modelImage(ext, bytes) };
    if (/^(otf|ttf|woff2?)$/.test(ext)) {
        if (!/^(OTTO|wOFF|wOF2)/.test(signature) && !signature.startsWith("\x00\x01\x00\x00"))
            return { reason: "damaged" };
        const font = await new FontFace("FileSample", bytes).load();
        document.fonts.add(font);
        try {
            return {
                picture: textPage(
                    "Aa Bb Cc Dd Ee Ff\nThe quick brown fox\n\nأ ب ت ث ج ح خ\nأبجد هوز حطي كلمن\n\n0123456789",
                    false,
                    "FileSample, sans-serif"
                ),
            };
        } finally {
            document.fonts.delete(font);
        }
    }
    if (kind === "image" || /^(heic|heif|avif|psd)$/.test(ext)) {
        const ctx = sheet();
        if (ext === "psd") {
            if (!signature.startsWith("8BPS")) return { reason: "damaged" };
            const { readPsd } = await import("ag-psd");
            const thumb = readPsd(bytes, {
                skipLayerImageData: true,
                skipCompositeImageData: true,
                useRawThumbnail: true,
            }).imageResources?.thumbnailRaw;
            if (!thumb) return { reason: "missing" };
            await drawImage(ctx, new Blob([thumb.data], { type: "image/jpeg" }));
        } else {
            if (!kind && signature.slice(4, 8) !== "ftyp") return { reason: "damaged" };
            try {
                await drawImage(ctx, file.slice(0, file.size, kind ? imageMimeTypeOf(file.name) : "image/" + ext));
            } catch {
                return { reason: ext === "heic" || ext === "heif" ? "heic" : "damaged" };
            }
        }
        return { picture: imageOf(ctx.canvas) };
    }
    if (kind || /^(ics|vcf|eml|log|markdown)$/.test(ext)) {
        if (!bytesMatchKind("text", file.name, raw)) return { reason: "damaged" };
        const text = noteText(ext, decodeText(raw).text);
        if (!text) return { reason: "damaged" };
        const code = kind === "code" || kind === "json";
        const page = /^(md|markdown)$/.test(ext) ? markdownPage(text) : undefined;
        return { picture: page ?? textPage(text, code, "sans-serif", !code) };
    }
    return { reason: "unknown" };
}

export async function renderFile(file: File, convert?: Conversion): Promise<Preview> {
    try {
        return await inside(file, convert);
    } catch (error) {
        return { reason: /password|encrypted/i.test(String(error)) ? "password" : "damaged" };
    }
}
