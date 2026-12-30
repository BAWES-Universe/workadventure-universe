/**
 * The most text a person may keep, in characters, the same figures as Orbit's daily publishing routes: a private learning
 * note is caption-sized, 2,200 characters (the Instagram post and reel caption limit), and the reason shown beside a pin on
 * a public profile is a short post, 280 characters (the X post limit for free accounts); source: Buffer, "Character limits
 * for each social network". The server repeats both caps, so a modified client cannot send more.
 */
export const NOTE_MAX = 2200;
export const WHY_MAX = 280;
