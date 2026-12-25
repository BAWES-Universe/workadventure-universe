import { ArtifactRequestError, fetchArtifactCode, type ArtifactChat } from "./ArtifactApi";
import type { ArtifactKind } from "./artifactCard";

/*
 * The picture of a page on its chat card. A card draws with no tap, for everyone who scrolls to it, so the page is
 * drawn as a still: none of its scripts run (a script could tell its author who is looking, or hold up the whole game)
 * and nothing it holds may reach another site. It runs only when somebody opens it.
 */

/** A page or a drawing is drawn on its card; a mini app is made by its scripts, so it has the plain card. */
const DRAWN: readonly ArtifactKind[] = ["page", "svg"];

/** A larger page is not fetched just because its card scrolled by; it still opens from the card. */
export const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
/** More elements than this and laying the still out could be felt in the game. */
export const PREVIEW_MAX_ELEMENTS = 5000;
/** How long an answer is kept: a page its owner has since made private stops being drawn after this. */
export const PREVIEW_KEPT_MS = 5 * 60 * 1000;

export function isDrawnKind(kind: ArtifactKind | undefined): boolean {
    return kind !== undefined && DRAWN.includes(kind);
}

/** What a card needs to know about its version beyond what the chat said. */
export interface CardPreview {
    /** When this version was made. */
    updatedAt: string | undefined;
    /** The document the card's frame is given; none when the page is not drawn in the chat. */
    still: string | undefined;
}

/** One question per version and chat, however often its card scrolls by. */
const kept = new Map<string, { at: number; answer: Promise<CardPreview | undefined> }>();

/**
 * Asks for the version's text, as the Code view does, so scrolling past is not counted as opening it. Undefined when
 * this person may not open it from here, or it could not be asked: the card stays without a picture.
 */
export function cardPreview(
    id: string,
    version: number,
    kind: ArtifactKind | undefined,
    chat: ArtifactChat | undefined
): Promise<CardPreview | undefined> {
    const key = `${id}|${version}|${kind ?? ""}|${chat?.kind ?? ""}|${chat?.ref ?? ""}`;
    const known = kept.get(key);
    if (known && Date.now() - known.at < PREVIEW_KEPT_MS) return known.answer;
    const answer = fetchArtifactCode(id, version, chat)
        .then(({ version: made, content }): CardPreview => {
            // A "Just you" page has no address here, and is not drawn with no tap: it may be on a shared screen.
            const address = isDrawnKind(kind) && made.sizeBytes <= PREVIEW_MAX_BYTES ? made.url : null;
            return {
                updatedAt: made.createdAt,
                still: address ? stillDocument(content, address, kind === "svg") : undefined,
            };
        })
        .catch((error: unknown) => {
            // Not reached: asked again next time. Refused or gone: kept.
            if (!(error instanceof ArtifactRequestError && error.notAvailable)) kept.delete(key);
            return undefined;
        });
    kept.set(key, { at: Date.now(), answer });
    return answer;
}

/* What could run, load another document, move the frame or move on its own has no place in a still. A template can
   hide any of these from the search below, and becomes part of the page again when the frame reads it. */
const REMOVED =
    "script,noscript,template,base,iframe,frame,frameset,object,embed,meta[http-equiv],animate,animateTransform,animateMotion,set";
const FONTS = "https://fonts.googleapis.com/";

/** Takes out what a still must not hold, and says whether there was anything to take. */
function strip(page: Document): boolean {
    const gone = Array.from(page.querySelectorAll(REMOVED));
    // Of the links only the fonts' stylesheet stays: a "preconnect" would reach its site whatever the policy says.
    for (const link of Array.from(page.querySelectorAll("link"))) {
        const sheet = link.getAttribute("rel")?.trim().toLowerCase() === "stylesheet";
        if (!sheet || !link.getAttribute("href")?.startsWith(FONTS)) gone.push(link);
    }
    for (const element of gone) element.remove();
    return gone.length > 0;
}

/** A page built by its scripts is blank or half drawn without them: then the plain card says more. */
function hasSomethingToShow(page: Document): boolean {
    if (page.body.querySelector("img,picture,video")) return true;
    const words = page.body.cloneNode(true) as HTMLElement;
    for (const element of Array.from(words.querySelectorAll("style"))) element.remove();
    return (words.textContent?.trim().length ?? 0) >= 40;
}

/**
 * The page's own text as a still, under a policy that lets in only its own pictures and songs and the fonts Orbit
 * allows. The frame it is given to has an empty sandbox, so nothing in it runs or moves it. Undefined when there is
 * nothing to show, or it can't be made safe.
 */
export function stillDocument(content: string, address: string, drawing: boolean): string | undefined {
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
    const parser = new DOMParser();
    const page = parser.parseFromString(content, "text/html");
    const scripted = page.querySelector("script") !== null;
    strip(page);
    if (page.getElementsByTagName("*").length > PREVIEW_MAX_ELEMENTS) return undefined;
    if (scripted && !hasSomethingToShow(page)) return undefined;
    const clean = page.documentElement.outerHTML;
    // Read again as the frame will read it: markup that turns into something else the second time is not drawn.
    if (strip(parser.parseFromString(`<!doctype html>${clean}`, "text/html"))) return undefined;
    const policy = [
        "default-src 'none'",
        "style-src 'unsafe-inline' https://fonts.googleapis.com",
        "font-src https://fonts.gstatic.com data:",
        `img-src ${folder} data:`,
        `media-src ${folder} data:`,
        "form-action 'none'",
        `base-uri ${folder}`,
    ].join("; ");
    // Animations jump to where they end, so what fades in is there and what spins for ever is still.
    const style =
        "html{overflow:hidden;background:#fff}" +
        "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;" +
        "animation-iteration-count:1!important;transition:none!important}" +
        (drawing ? "body{margin:0}svg{max-width:100%;height:auto}" : "");
    // The policy comes first, so nothing the page holds can get ahead of it.
    return (
        `<!doctype html><meta charset="utf-8">` +
        `<meta http-equiv="Content-Security-Policy" content="${attribute(policy)}">` +
        `<meta http-equiv="x-dns-prefetch-control" content="off">` +
        `<base href="${attribute(base)}">` +
        `<style>${style}</style>` +
        clean
    );
}

function attribute(value: string): string {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** Only for tests. */
export function forgetCardPreviews(): void {
    kept.clear();
}
