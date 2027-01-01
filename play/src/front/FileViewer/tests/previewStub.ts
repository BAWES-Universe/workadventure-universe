/** The small pictures on screen, newest last, for a test to speak for: there is no canvas in jsdom to draw them. */
export const faces: {
    name: string;
    href: () => string | undefined;
    say: (event: "near" | "far" | "ready", detail?: { picture?: string }) => void;
}[] = [];
/** The names of the files that are too large to be read unasked. */
export const large = new Set<string>();
