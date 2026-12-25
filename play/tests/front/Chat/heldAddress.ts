/** The address the page in an artifact's frame is given: the one frame inside its holder page. */
export function heldAddress(frame: Element | null | undefined): string | null | undefined {
    const holder = frame?.getAttribute("srcdoc");
    if (holder === null || holder === undefined) return holder;
    return new DOMParser().parseFromString(holder, "text/html").getElementById("page")?.getAttribute("src");
}
