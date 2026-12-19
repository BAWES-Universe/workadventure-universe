import { isBotUser } from "../UserProvider/ChatUserMapper";

/**
 * The line under "{bot} joined the discussion" that says how to talk to a bot in a bubble with others: start with @{bot}, or reply to its
 * message. It is for a bubble of two or more people with the bot (with one person alone, everything is for the bot), and said once per bot
 * per stay in the bubble. This is the pure part: which bots need it now.
 */

type SpaceUser = { spaceUserId: string; name: string; tags?: string[]; uuid?: string };

/**
 * The bots in the space that should be told about now: more than one person is here (this person counts, bots do not) and the bot was
 * not told about yet. `told` is the ids of the bots already told about in this stay: this adds the ones it returns.
 */
export function botsToTipAbout(users: Iterable<SpaceUser>, mySpaceUserId: string, told: Set<string>): SpaceUser[] {
    const bots: SpaceUser[] = [];
    let people = 0;
    for (const user of users) {
        if (isBotUser(user)) {
            if (user.spaceUserId !== mySpaceUserId) bots.push(user);
        } else {
            people++;
        }
    }
    if (people < 2) return [];
    const fresh = bots.filter((bot) => !told.has(bot.spaceUserId));
    for (const bot of fresh) told.add(bot.spaceUserId);
    return fresh;
}
