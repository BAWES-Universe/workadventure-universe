/**
 * Who a page is by (game #1816): the person who asked for it, with the Brick that made it. Most people's Brick is called
 * "Brick", so the Brick's name alone read as the reader's own.
 */
export interface ArtifactMakers {
    /** The Brick that made it, by name. */
    maker: string;
    /** The person who asked for it; none for a guest's, or when the server does not say. */
    owner?: string | null;
    /** Whether that person is the one reading. */
    yours?: boolean;
}

/** The words this needs, as `$LL.chat.artifacts` has them. */
export interface ArtifactCreditWords {
    by: (values: { maker: string }) => string;
    byPersonWith: (values: { person: string; maker: string }) => string;
    byYouWith: (values: { maker: string }) => string;
}

export function artifactCredit({ maker, owner, yours }: ArtifactMakers, words: ArtifactCreditWords): string {
    if (yours) return words.byYouWith({ maker });
    const person = personNameToShow(owner);
    return person ? words.byPersonWith({ person, maker }) : words.by({ maker });
}

/**
 * The person's name as others may read it: none for one that reads as an email address (an account that never picked a
 * name can carry its sign-in one). Orbit keeps the same rule on the page a link opens.
 */
export function personNameToShow(owner: string | null | undefined): string | undefined {
    const name = owner?.trim();
    return name && !/\S@\S+\.\S/.test(name) ? name : undefined;
}

/**
 * What the page a link opens reads, for the Share choice to quote: that page is in English whatever the owner's language.
 */
export function linkPageCredit(person: string, maker: string): string {
    return `By ${person} with ${maker}`;
}
