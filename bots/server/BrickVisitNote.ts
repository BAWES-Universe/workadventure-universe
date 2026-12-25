/** What a Brick's reply in its owner's chat carries about its visit: the game shows the line, or brings it along. */
export interface BrickVisitNote {
    did: 'left' | 'come';
    brickId: string;
    /** The room it left, for the line. */
    place?: string;
}
