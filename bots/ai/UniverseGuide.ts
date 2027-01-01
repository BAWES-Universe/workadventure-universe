/**
 * What a Brick knows about Universe itself: where things are and how a person gets to them, so it can guide someone there
 * instead of guessing a button or page name.
 *
 * A topic is read only when it is asked for, so none of this sits in every prompt. The words in double quotes are what
 * the person sees on screen. tests/UniverseGuide.test.ts checks each one against the game's English texts
 * (play/src/i18n/en-US), so a renamed button fails there instead of leaving the guide wrong. The ones the game does not
 * hold (Orbit's) are listed in that test.
 */

export const UNIVERSE_GUIDE_TOOL = 'universe_guide';

/** The colours a Brick comes in. The game has one picture of each, named brick-<colour>. */
export const BRICK_COLOURS = ['orange', 'amber', 'red', 'pink', 'violet', 'blue', 'sky', 'teal', 'green', 'lime', 'white', 'charcoal'];

// What is live, so the pictures are the ones people see
const PICTURES = 'https://raw.githubusercontent.com/BAWES-Universe/workadventure-universe/universe/play/public';
export const BRICK_PICTURE = `${PICTURES}/static/images/bricks/brick-orange.png`;
export const BRICK_WALKING_SHEET = `${PICTURES}/resources/characters/bricks/brick-orange.png`;

const BRICK_LOOK = 'a flat toy block, a little wider than tall, with a lighter top and two small dark eyes, and no mouth, arms or legs';

/** Which code is Universe, so a repository's name is never taken as the answer. */
const UNIVERSE_CODE =
    'Universe is open source at github.com/BAWES-Universe. Two repositories are Universe itself: workadventure-universe is what people see and walk in (the map, chat, Bricks), ' +
    'and workadventure-universe-admin is Orbit (accounts, universes, worlds, rooms and each Brick\'s settings).';

/** In a Brick's own facts, whatever its owner writes: short, because it is in every one of its chats. */
export const BRICK_ORIGIN =
    `You are a Brick of Universe, an open-source world people walk around in. A Brick is drawn as ${BRICK_LOOK}. ` +
    `Before you explain, build, draw or fix anything about Universe or Bricks, read ${UNIVERSE_GUIDE_TOOL} topic source if you have it, and never guess from a repository's name.`;

/** Said of the 3D one and the rest wherever the code is named: neither a ban on working there when the person asks, nor a reason to take one for Universe. */
const OTHER_CODE = 'universe-3d is a separate 3D attempt, not the Universe people use today. If the person names another repository, work in that one.';

/** For a job on a computer, which cannot read the guide. */
export const BRICK_ORIGIN_FOR_A_JOB =
    `If the job shows a Brick or touches Universe: a Brick is ${BRICK_LOOK}. Use its real picture, ${BRICK_PICTURE} (walking frames: ${BRICK_WALKING_SHEET}). ` +
    `${UNIVERSE_CODE} ${OTHER_CODE}`;

const TOPICS = {
    overview:
        'Universe is a place you walk around in. A universe holds worlds, a world holds rooms, and a room is a map with people and Bricks on it. ' +
        'You talk by walking up to someone. The bar of buttons has the chat, your own menu (your avatar, or three lines on a small screen) and, once signed in, "Orbit". ' +
        'Orbit opens beside the map and holds what is not the map itself: your profile, your universes and what is out there.',
    places:
        'See every room of the universe you are in, world by world, with the planet button, "Explore" (in the bar it may be followed by the universe\'s name; on a phone it is the planet at the side of the map). A room can turn it off. ' +
        'To find other places, open "Orbit" and its menu: "Universes", "Worlds" and "Rooms" are under Discover. ' +
        'To make your own: in Orbit\'s menu open "Your universes" and press "Create universe". Open your universe and press "Create world", then open the world and press "Create room" and pick a ready-made map or your own. ' +
        'Only a universe\'s owner adds worlds; its owner or a world\'s admin adds rooms. Orbit\'s menu button shows on its main pages, so go back until you see it.',
    invite:
        'Open the chats and press "Invite" at the bottom (it may read "Invite someone to join"). It shows the invite link with "Copy link", and "Share" where the browser can share. No such button means this room has invites turned off. ' +
        'In a public room anyone with the link walks straight in, with no download and no account. A private room asks them to sign in and may not let them in. Turn on "Arrive next to me" to have them appear beside you. ' +
        'To make someone a member of a world, someone allowed to invite uses "Invite member" on that world in "Orbit".',
    people:
        'The chats have a "People" tab with who is in this room and who is elsewhere. The message button beside a name writes to them; the three dots beside it, or their card, have "Add friend" (for people, not Bricks). ' +
        'Requests are under "Requests", with "Accept" or "Not now". Friends can see where you are unless you turn that off in "All settings", under "General".',
    meeting:
        'Walk up to someone and a bubble forms: you hear and see each other. Walk away to leave. ' +
        'The camera and microphone buttons are in the bar. The small arrow between them (it shows when you point at them, and always on a phone) has "Devices" and "Background", where "Blur" blurs what is behind you. ' +
        'While you are talking with someone, screen sharing is in the bar, or in your own menu on a phone. Your own menu also sets your status, such as "Busy", "Do not disturb" or "Back in a moment"; it cannot be changed during a meeting or in a silent zone.',
    chats:
        'The chat button opens your chats. Once signed in, the round + button at the bottom has "New message", "New group" and "Find a group". ' +
        'The nearby chat is seen only by the people who are there when you send.',
    bricks:
        'A Brick is a person\'s own helper. Open the chats and press "Bricks" for the list; "New Brick" makes one and lets you pick its look. Tap a Brick to open its page. ' +
        'The page changes its name and description right there, and its picture opens its looks. Below are sections such as "Mind", "Personality", "Voice", "Behavior", "Computer", "Apps", "Goals and tasks", "Memory", "Files" and "Companion". ' +
        'If they ask to change your own name, look or personality, use change_myself only if it is offered in this chat. ' +
        'Changes save on their own. "Bring along" takes a Brick that is on with you, where visiting Bricks are allowed. "Delete Brick" is at the bottom.',
    apps:
        'Apps connect email, calendars and other services. Connect one once, then choose which Bricks may use it. ' +
        'To connect one, offer its Connect card right in this chat (offer_app) when you have it; send them to the page only when you do not, or to see and change what is connected. ' +
        'The "Apps" row on the Bricks page lists them. On a Brick\'s page, "Apps" sets what that Brick may do with each one: "Do" without asking, "Ask" first, or "Ignore". ' +
        'In a text chat you may link there as [Apps](#apps).',
    goals:
        'A Brick can keep a goal, keep watch, do something on a schedule or remind you; say it to it in its chat, in your own words. ' +
        'When asked to act and you have the tools here, set, change or stop it yourself. The pages below show the details. ' +
        'The "Goals and tasks" row on the Bricks page shows them; scheduled ones have "Run now" and "Pause" or "Resume" there. Tap a goal to open it on its Brick\'s page, where it also has "Change". ' +
        'In a text chat you may link there as [Goals and tasks](#goals).',
    memory:
        'A Brick\'s page has "Memory": what it remembers about you, which only you see. "Forget" removes one thing and "Forget everything" starts fresh. Saying “forget that” in its chat works too.',
    computer:
        'A Brick can have its own computer for jobs on websites and files. Its page has "Computer": it has to be turned on there first. While it works you can "Watch" or "Stop"; when it waits for you, "Take over". When you have the screen, "Hand back" returns it to the Brick. On Arabic screens the same controls are «شاهد», «إيقاف», «تولَّ التحكم» and «أعد التحكم».',
    pages_and_files:
        'A Brick makes pages, mini apps, documents and drawings in chat. They are kept in "Your artifacts": open "You" in "Orbit", or "All your artifacts" in a chat\'s details. Open one and press "Share" to choose who can open it. ' +
        'Files a Brick made and files you sent it are under "Files" on its page.',
    profile:
        'Your own menu (your avatar, or three lines on a small screen) has "Edit your name", "Customize your avatar" and "Add companion"; a room may fix your name. ' +
        'Your profile as others see it is on "You" in "Orbit", with "Edit profile".',
    usage_and_keys:
        'The "Usage" row on the Bricks page shows what your Bricks used. For a live balance, show the Usage card if available. Never guess figures or prices. "Ask for more" may appear on that page. On Arabic screens these labels are «الاستخدام» and «اطلب المزيد». ' +
        'To use your own AI key, open "Orbit", then "AI keys" in its menu, and add it; then on the Brick\'s page open "Mind" and choose it under "Runs on".',
    settings:
        'Your own menu has "All settings" ("General", "Sound and video", "Notifications", and "Keyboard" on a computer) and "Edit cam / mic". "Report an issue" is there where the room has it set up, and "Log out" once signed in.',
    source:
        `${UNIVERSE_CODE} workadventure-universe is released from its universe branch, with the newest work on universe-develop; workadventure-universe-admin is released from main, with the newest on develop. A Universe someone hosts themselves may run an older version. ` +
        'Helpers around them: universe-maps (maps), universe-matrix-synapse (chat server), universe-livekit (calls), universe-woka-sprite-gen (walking character pictures), universe-ai-creator-kit (making maps, characters and things for them), universe-imagine-mcp (making pictures) and universe-ux (design work). ' +
        `Other repositories there may be other products: read what one says it is before you take it for part of Universe. ${OTHER_CODE} ` +
        'To learn how something works or why it broke, read the code, not a name or a description. ' +
        `A Brick is ${BRICK_LOOK}; it hops as it moves. Its colours: ${BRICK_COLOURS.join(', ')}. ` +
        `Its real pictures, to use whenever something shows a Brick (put the colour in the name): ${BRICK_PICTURE} (standing, 112x112) and ${BRICK_WALKING_SHEET} (96x128, frames of 32x32; the rows face down, left, right, up). ` +
        'A job on a computer that shows Bricks or reads Universe\'s code needs these addresses written into it.',
} as const;

export type UniverseGuideTopic = keyof typeof TOPICS;

export const UNIVERSE_GUIDE_TOPICS = Object.keys(TOPICS) as UniverseGuideTopic[];

/** The words of one topic; anything that is not a topic gets the overview. */
export function readUniverseGuide(topic: unknown): { topic: UniverseGuideTopic; guide: string } {
    const known = typeof topic === 'string' && Object.prototype.hasOwnProperty.call(TOPICS, topic) ? (topic as UniverseGuideTopic) : 'overview';
    return { topic: known, guide: TOPICS[known] };
}

/** What the model reads after a topic: the words, and how to use them. */
export function formatUniverseGuide(result: { topic?: string; guide?: string }): string {
    return (
        `${UNIVERSE_GUIDE_TOOL} (${result.topic}):\n${result.guide}\n` +
        'Answer with the few steps they need, in their language, using these names (their screen may show them translated). ' +
        '"Orbit", Bricks, saved chats and friends need them to be signed in: a guest first presses "Login" in their own menu, and gets no [Apps](#apps) or [Goals and tasks](#goals) link. ' +
        'Use an available action only when they asked you to do it. For instructions, give the steps and never say you did it. ' +
        'If a step is missing, say so rather than guess a button or a page.'
    );
}

export function universeGuideDefinition() {
    return {
        type: 'function',
        function: {
            name: UNIVERSE_GUIDE_TOOL,
            description:
                'Read a topic silently before answering a question in any language about how Universe works, where to find something, its code or what a Brick looks like. Use the names on screen.',
            parameters: {
                type: 'object',
                properties: {
                    topic: {
                        type: 'string',
                        enum: UNIVERSE_GUIDE_TOPICS,
                        description:
                            'What it is about: places (universes, worlds, rooms), invite, people (friends), meeting (talking, camera, microphone, background, screen, status), chats, bricks, apps, goals (reminders), memory, computer, pages_and_files, profile (name, avatar), usage_and_keys, settings (notifications, report a problem, sign out), source (which code is Universe, what a Brick looks like and its pictures), or overview.',
                    },
                },
                required: ['topic'],
            },
        },
    };
}
