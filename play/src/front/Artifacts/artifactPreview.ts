import { ArtifactRequestError, fetchArtifact, fetchArtifactCode, type ArtifactChat } from "./ArtifactApi";
import { artifactKindOf, type ArtifactKind } from "./artifactCard";

/** The kinds that are drawn in the chat as their card: the ones a browser draws as they are. */
const DRAWN: readonly ArtifactKind[] = ["app", "page", "svg"];

/** A larger page is not fetched just because its card scrolled by; it still opens from the card. */
export const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;

export function isDrawnKind(kind: ArtifactKind | undefined): boolean {
    return kind !== undefined && DRAWN.includes(kind);
}

/** What a card needs to know about its version beyond what the chat said. */
export interface CardPreview {
    kind: ArtifactKind | undefined;
    /** When this version was made. */
    updatedAt: string | undefined;
    /** The document the card's frame is given; none when the page is not drawn in the chat. */
    holder: string | undefined;
    /** Its address works for a short while only, so it is asked for again the next time. */
    shortLived: boolean;
}

/** Kept while the game is open: one question per version and chat, however often its card scrolls by. */
const kept = new Map<string, Promise<CardPreview | undefined>>();

/** Undefined when this person may not open it from here, or it could not be asked: the card stays without a picture. */
export function cardPreview(
    id: string,
    version: number,
    chat: ArtifactChat | undefined
): Promise<CardPreview | undefined> {
    const key = `${id}|${version}|${chat?.kind ?? ""}|${chat?.ref ?? ""}`;
    const known = kept.get(key);
    if (known) return known;
    const asked = draw(id, version, chat)
        .then((preview) => {
            if (preview.shortLived) kept.delete(key);
            return preview;
        })
        .catch((error: unknown) => {
            // Not reached: asked again next time. Refused or gone: kept.
            if (!(error instanceof ArtifactRequestError && error.notAvailable)) kept.delete(key);
            return undefined;
        });
    kept.set(key, asked);
    return asked;
}

async function draw(id: string, version: number, chat: ArtifactChat | undefined): Promise<CardPreview> {
    const { artifact, version: made } = await fetchArtifact(id, chat, version);
    const kind = artifactKindOf(artifact.kind);
    const preview: CardPreview = {
        kind,
        updatedAt: made.createdAt,
        holder: undefined,
        shortLived: made.urlLifeMs !== undefined,
    };
    if (!made.url || !isDrawnKind(kind) || made.sizeBytes > PREVIEW_MAX_BYTES) return preview;
    const { content } = await fetchArtifactCode(id, made.number, chat);
    preview.holder = previewDocument(content, made.url, kind === "svg");
    return preview;
}

/* The code libraries and fonts a mini app may load, as Orbit serves a private one. */
const LIBRARIES = "https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com";

/**
 * What the card's frame is given: the page's own text, shut in as tightly as Orbit serves a private page. It can't
 * call out to other sites (code libraries and fonts aside), its pictures and songs are only its own, and a drawing
 * runs nothing. A chat card draws with no tap, so it must not be a way to send anything anywhere. The page sits in a
 * frame inside a holder, whose policy also stops it moving itself to another site.
 */
export function previewDocument(content: string, address: string, drawing: boolean): string | undefined {
    let folder: string;
    let base: string;
    try {
        const url = new URL(address);
        if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
        // `;` and `,` would end a policy source, so they are written as codes.
        const path = url.pathname.replace(/;/g, "%3B").replace(/,/g, "%2C");
        folder = `${url.origin}${path.slice(0, path.lastIndexOf("/") + 1)}`;
        base = url.href;
    } catch {
        return undefined;
    }
    const policy = `<meta http-equiv="Content-Security-Policy" content="${attribute(
        [
            "default-src 'none'",
            ...(drawing ? [] : [`script-src 'unsafe-inline' ${LIBRARIES}`]),
            "style-src 'unsafe-inline' https://fonts.googleapis.com",
            "font-src https://fonts.gstatic.com data:",
            `img-src ${folder} data: blob:`,
            `media-src ${folder} data: blob:`,
            "connect-src data: blob:",
            "form-action 'none'",
            `base-uri ${folder}`,
        ].join("; ")
    )}">`;
    const style = drawing ? "<style>body{margin:0}svg{max-width:100%;height:auto}</style>" : "";
    // The policy comes first, so nothing the page holds can get ahead of it.
    const page = `<!doctype html><meta charset="utf-8">${policy}<base href="${attribute(base)}">${style}${content}`;
    return (
        `<!doctype html><meta charset="utf-8">${policy}` +
        `<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0;background:#fff}</style>` +
        `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" allow="" tabindex="-1" scrolling="no" ` +
        `srcdoc="${attribute(page)}"></iframe>`
    );
}

function attribute(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** Only for tests. */
export function forgetCardPreviews(): void {
    kept.clear();
}
