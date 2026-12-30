import DOMPurify from "dompurify";
import { WORD_PAGE_POLICY } from "./wordDocument";

const clean = DOMPurify(window);
const picture = /^data:image\/(?:png|jpe?g|gif|webp|bmp|svg\+xml);base64,[a-z\d+/=]+$/i;

/** Only blob URLs minted for this slide by the renderer are ever read here. Never resolve a path from the deck. */
async function dataImage(url: string): Promise<string> {
    if (!url.startsWith("blob:")) return "";
    const blob = await (await fetch(url)).blob();
    if (!blob.type.startsWith("image/")) return "";
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
            resolve(typeof reader.result === "string" && picture.test(reader.result) ? reader.result : "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}

/** Keep charts and pictures when the original view is disposed. The cleaned copy goes into an empty sandbox. */
export async function snapshotSlide(element: HTMLElement, media: Map<string, string>): Promise<string> {
    const local = new Map<string, string>();
    for (const url of media.values()) {
        if (!local.has(url)) local.set(url, await dataImage(url));
    }
    const copy = element.cloneNode(true) as HTMLElement;
    const canvases = element.querySelectorAll("canvas");
    copy.querySelectorAll("canvas").forEach((canvas, index) => {
        const source = canvases[index];
        const image = document.createElement("img");
        image.style.cssText = canvas.style.cssText;
        image.width = source.width;
        image.height = source.height;
        image.alt = source.getAttribute("aria-label") ?? "";
        image.src = source.toDataURL("image/png");
        canvas.replaceWith(image);
    });
    const fragment: DocumentFragment = clean.sanitize(copy.outerHTML, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: { html: true, svg: true, svgFilters: true },
        FORBID_TAGS: [
            "script",
            "style",
            "link",
            "meta",
            "base",
            "iframe",
            "object",
            "embed",
            "form",
            "input",
            "button",
            "textarea",
            "select",
            "video",
            "audio",
            "source",
            "track",
            "map",
            "area",
            "foreignObject",
            "animate",
            "animateMotion",
            "animateTransform",
            "set",
            "use",
        ],
        FORBID_ATTR: [
            "srcset",
            "poster",
            "background",
            "action",
            "formaction",
            "target",
            "ping",
            "download",
            "tabindex",
        ],
        ALLOW_DATA_ATTR: false,
        // Preserve the renderer's local blob references only until the checks below.
        ADD_DATA_URI_TAGS: ["image"],
        ALLOWED_URI_REGEXP: /^(?:blob:|data:image\/|#|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
    });
    for (const node of Array.from(fragment.querySelectorAll("*"))) {
        for (const attr of Array.from(node.attributes)) {
            if (["src", "href"].includes(attr.localName)) {
                const value = local.get(attr.value) ?? attr.value;
                const tag = node.localName.toLowerCase();
                if (
                    ((tag === "img" && attr.localName === "src") || (tag === "image" && attr.localName === "href")) &&
                    picture.test(value)
                ) {
                    attr.value = value;
                } else node.removeAttributeNode(attr);
            } else if (/url\s*\(/i.test(attr.value)) {
                attr.value = attr.value.replace(/url\s*\(\s*["']?([^"')]+)["']?\s*\)/gi, (_, url: string) => {
                    const value = local.get(url) ?? url;
                    return /^#[\w-]+$/.test(value) || picture.test(value) ? `url("${value}")` : "none";
                });
            }
        }
    }
    const template = document.createElement("template");
    template.content.append(fragment);
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${WORD_PAGE_POLICY}; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;overflow:hidden;background:white}a{color:inherit;text-decoration:none}</style></head><body>${template.innerHTML}</body></html>`;
}
