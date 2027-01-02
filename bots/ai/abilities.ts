/**
 * What a Brick may do in each place a person talks to it (one Brick everywhere). Every ability that differs by place is listed here for
 * every place: a missing entry fails the build, and each "no" says why and since when. Who may use it (the owner, a visitor, a guest) is
 * decided where it runs, the same way in every place.
 */

/** Where a reply is given. `nearbyAlone`: on the map, to the one person who wrote, with nobody else there to read it. */
export type Place = 'dm' | 'nearbyAlone' | 'nearby';

export type Ability =
    | 'reminders'
    | 'memory'
    | 'replyCards'
    | 'computer'
    | 'offerFile'
    | 'instantApps'
    | 'makeBricks'
    | 'answerLength'
    | 'connectApps'
    | 'report'
    | 'fileReviews';

type Rule = true | { no: string; since: string };

/** Not decided against: the map chat cannot show what the private chat shows for it yet. */
const NO_CARD = { no: 'The nearby chat cannot draw its card or panel yet', since: '2026-12-31' };
/** Other people read the reply. */
const OTHERS_READ = { no: 'It is the person\'s own and others would read it', since: '2026-12-31' };

export const ABILITIES: Record<Ability, Record<Place, Rule>> = {
    reminders: { dm: true, nearbyAlone: true, nearby: OTHERS_READ },
    memory: { dm: true, nearbyAlone: true, nearby: OTHERS_READ },
    replyCards: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    computer: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    offerFile: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    instantApps: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    makeBricks: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    answerLength: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    connectApps: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    report: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
    fileReviews: { dm: true, nearbyAlone: NO_CARD, nearby: NO_CARD },
};

export function may(ability: Ability, place: Place): boolean {
    return ABILITIES[ability][place] === true;
}
