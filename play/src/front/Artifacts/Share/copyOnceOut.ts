/**
 * Copies a link that may only be copied once something has happened. Safari refuses a copy that doesn't start inside the
 * tap, so call this in the tap: the copy starts at once and is handed its text later.
 *
 * The answer is called once, with whether the thing happened. It resolves true when the link is on the clipboard; false
 * when nothing was to be copied, or this browser cannot copy what it is still waiting for (copy it the usual way then).
 */
export function copyOnceOut(link: string): (out: boolean) => Promise<boolean> {
    let settle: (out: boolean) => void = () => undefined;
    let copying = Promise.resolve(false);
    try {
        const text = new Promise<Blob>((resolve, reject) => {
            settle = (out) =>
                out ? resolve(new Blob([link], { type: "text/plain" })) : reject(new Error("Nothing to copy"));
        });
        // The clipboard hears of a refusal; this only keeps it from being reported as nobody's
        text.catch(() => undefined);
        copying = navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).then(
            () => true,
            () => false
        );
    } catch {
        // No such clipboard here
    }
    return (out) => {
        settle(out);
        return out ? copying : Promise.resolve(false);
    };
}
