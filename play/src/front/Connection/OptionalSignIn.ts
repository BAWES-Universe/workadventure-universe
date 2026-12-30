/**
 * To the sign-in page from a room the player may also enter without signing in: the room stays in the history, so Back
 * from the sign-in page returns to it.
 */
export function goToOptionalSignIn(signIn: URL): void {
    // Back can show this page as it was left, on its way out: it starts over, and lets them in as a guest
    window.addEventListener("pageshow", startOver);
    const go = () => window.location.assign(signIn.toString());
    // Until a page has finished loading, a browser lets the next one take its place in the history
    const loaded = () => setTimeout(go, 0);
    if (document.readyState === "complete") go();
    else window.addEventListener("load", loaded, { once: true });
}

function startOver(event: PageTransitionEvent): void {
    if (!event.persisted) return;
    window.removeEventListener("pageshow", startOver);
    window.location.reload();
}
