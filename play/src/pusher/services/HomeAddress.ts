/**
 * Opening Universe's own address ("/") in a browser: Orbit answers with a redirect to the start room, whose address then
 * looks like any link to a room. The mark says which of the two it was: signed-in members who open Universe land on
 * their chats, looking in that room, while a link to a room still takes them into it (play/src/front/Home/HomeStart.ts,
 * which reads the mark and drops it from the address).
 */
export const HOME_PARAMETER = "home";

/** Where "/" sends the browser, marked. Any other page's redirect, and one to another site, is left as it is. */
export function markedAsHome(pageUrl: string, redirectUrl: string): string {
    try {
        const page = new URL(pageUrl);
        const redirect = new URL(redirectUrl, page);
        if (page.pathname !== "/" || redirect.host !== page.host || redirect.pathname === "/") return redirectUrl;
        redirect.searchParams.set(HOME_PARAMETER, "1");
        return redirect.href;
    } catch {
        return redirectUrl;
    }
}

/** The page's address as Orbit and the page's own tags know it, without the mark. */
export function withoutHomeMark(pageUrl: string): string {
    try {
        const page = new URL(pageUrl);
        if (!page.searchParams.has(HOME_PARAMETER)) return pageUrl;
        page.searchParams.delete(HOME_PARAMETER);
        return page.href;
    } catch {
        return pageUrl;
    }
}
