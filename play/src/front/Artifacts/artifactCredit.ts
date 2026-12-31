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

// "Brick" as a word of its own, or starting one inside "BigBossBrick". Not the end of "Kubrick". No lookbehind:
// older Safari cannot read it.
const SAYS_BRICK = /(?:^|[^\p{L}])(?:bricks?|(?:ال)?بريك)(?!\p{L})/iu;
const JOINED_BRICK = /\p{Ll}Bricks?(?!\p{L})/u;

/**
 * A Brick's name as a credit says it: "Midas Brick", so people know Midas is a Brick. A name that already says so is
 * left as it is. Orbit keeps the same rule on its own pages and link previews.
 */
export function brickCalled(name: string): string {
    const said = name.trim();
    return !said || SAYS_BRICK.test(said) || JOINED_BRICK.test(said) ? said : `${said} Brick`;
}

export function artifactCredit({ maker: name, owner, yours }: ArtifactMakers, words: ArtifactCreditWords): string {
    const maker = brickCalled(name);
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
