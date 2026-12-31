/**
 * What Orbit says of a spoken turn's ticket. Kept apart from the code that runs a turn, with no imports of its own: the Orbit
 * client needs these, and the voice worker's type check follows every import from there.
 */

/** Universe AI's own speaking voice, for a Brick with no voice of its own turned on. */
export interface DefaultVoice {
    providerId: string;
    adapter: string;
    model: string;
    voiceId: string;
}

/** POST /api/devices/turns/redeem. */
export interface RedeemedTurn {
    person: { uuid: string; name: string; matrixUserId: string | null };
    botId: string;
    deviceId: string;
    turnId: string;
    contentHash: string;
    seconds: number;
    defaultVoice: DefaultVoice | null;
}
