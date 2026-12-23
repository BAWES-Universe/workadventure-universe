/**
 * A friend link is <game>/u/<code>. The pusher sends it on to the game as "#friend=<code>", and the game shows the
 * card of whoever the code belongs to. The code is made by the admin and holds no account id or email.
 */
export const FRIEND_CODE_PATTERN = /^[a-z0-9-]{4,64}$/;

/** Where "/u/<code>" sends a browser. */
export function friendLinkTarget(code: string): string {
    return FRIEND_CODE_PATTERN.test(code) ? `/#friend=${code}` : "/";
}

/** The code in a pasted friend link; undefined when the text is not one. */
export function friendCodeIn(text: string): string | undefined {
    return /(?:\/u\/|#friend=)([a-z0-9-]{4,64})\/?$/.exec(text.trim())?.[1];
}
