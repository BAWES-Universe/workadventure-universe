/**
 * What a bot knows about Universe itself: where things are and how a person gets to them, so it can guide someone there
 * instead of guessing a button or page name.
 *
 * A topic is read only when it is asked for, so none of this sits in every prompt. The words in double quotes are what
 * the person sees on screen. tests/UniverseGuide.test.ts checks each one against the game's English texts
 * (play/src/i18n/en-US), so a renamed button fails there instead of leaving the guide wrong. The ones the game does not
 * hold (Orbit's) are listed in that test.
 */

export const UNIVERSE_GUIDE_TOOL = 'universe_guide';

const TOPICS = {
    overview:
        'Universe is a place you walk around in. A universe holds worlds, a world holds rooms, and a room is a map with people and bots on it. ' +
        'You talk by walking up to someone. The bar of buttons has the chat, your own menu (your avatar), and "Orbit". ' +
        'Orbit opens beside the map and holds everything that is not the map itself: your profile, your universes and what is out there.',
    places:
        'See the other rooms of the world you are in and go to one with the planet button, "Explore". ' +
        'To find more places, open "Orbit" and its menu (top left): "Universes", "Worlds" and "Rooms" are under Discover. ' +
        'To make your own: in Orbit\'s menu open "Your universes". "New universe" makes a universe, "Create a world" adds a world to it, and "Create a room" adds a room, from a ready-made map or your own. Only the owner of a universe adds worlds to it.',
    invite:
        'Press "Invite" at the bottom of the chats, or "Share" in the bar of buttons. It gives the invite link with "Copy link" and "Share". ' +
        'Anyone with the link walks straight into the room, with no download and no account. Turn on "Arrive next to me" to have them appear beside you. ' +
        'To make someone a member of a world, its owner or admin uses "Invite member" on that world in "Orbit".',
    people:
        'The chats have a "People" tab with who is in this room and who is elsewhere. Open someone\'s card, or the three dots beside their name, to message them or "Add friend". ' +
        'Friend requests wait for "Accept" or "Not now". Friends can see where you are in Universe.',
    meeting:
        'Walk up to someone and a bubble forms: you hear and see each other. Walk away to leave. ' +
        'The camera and microphone buttons are in the bar. The arrow beside the camera button has "Devices" and "Background", where "Blur" blurs what is behind you. ' +
        'Screen sharing is in the bar too. Your own menu sets your status: "Busy", "Do not disturb" or "Back in a moment".',
    chats:
        'The chat button opens your chats. "New message" writes to someone, "New group" starts a group and "Find a group" finds one. ' +
        'The nearby chat is seen only by the people who are there when you send.',
    bricks:
        'A Brick is a person\'s own helper. Open the chats and press "Bricks" for the list; "New Brick" makes one and lets you pick its look. ' +
        'A Brick\'s page changes its name and description right there, and its picture opens its looks. Below are "Mind", "Personality", "Voice", "Behavior", "Computer", "Apps", "Goals and tasks", "Memory", "Files", "Permissions" and "Companion". ' +
        'Changes save on their own. "Bring along" takes a Brick with you on the map. "Delete Brick" is at the bottom.',
    apps:
        'Apps connect email, calendar, GitHub and many more. Connect one once, then choose which Bricks may use it. ' +
        'The "Apps" row on the Bricks page lists them. On a Brick\'s page, "Apps" sets what that Brick may do with each one: "Do" without asking, "Ask" first, or "Ignore". ' +
        'In a text chat you may link there as [Apps](#apps).',
    goals:
        'A Brick can keep a goal, keep watch, do something on a schedule or remind you; say it to it in its chat, in your own words. ' +
        'The "Goals and tasks" row on the Bricks page, and on each Brick\'s page, shows them, with "Pause", "Resume", "Change" and "Run now". ' +
        'In a text chat you may link there as [Goals and tasks](#goals).',
    memory:
        'A Brick\'s page has "Memory": what it remembers about you, which only you see. "Forget" removes one thing and "Forget everything" starts fresh. Saying “forget that” in its chat works too.',
    computer:
        'A Brick can have its own computer for jobs on websites and files. Its page has "Computer", where you can "Watch", "Take over" or "Stop".',
    pages_and_files:
        'A Brick makes pages, mini apps, documents and drawings in chat; they are kept in "Your artifacts", where you choose who can open each one. ' +
        'Files it made and files you sent it are under "Files" on its page.',
    profile:
        'Your own menu (your avatar in the bar) has "Edit your name", "Customize your avatar" and "Add companion". ' +
        'Your profile as others see it is on "You" in "Orbit", and you edit it there.',
    usage_and_keys:
        'The "Usage" row on the Bricks page shows what your Bricks used, and "Ask for more" is there. ' +
        'To use your own AI key, open "Orbit", then "AI keys" in its menu.',
    settings:
        'Your own menu has "All settings" ("General", "Sound and video", "Notifications", "Keyboard"), "Edit cam / mic", "Report an issue" and "Log out".',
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
        'When you have a tool that does it, do it for them. When you do not, give the steps and never say you did it. ' +
        'What this does not cover, you do not know: say so rather than guess a button or a page.'
    );
}

export function universeGuideDefinition() {
    return {
        type: 'function',
        function: {
            name: UNIVERSE_GUIDE_TOOL,
            description:
                'How Universe itself works and where things are on screen. Call it silently before you answer any "how do I", "where is" or "can I" question about Universe, or guide someone to a screen. Never guess a button or page name.',
            parameters: {
                type: 'object',
                properties: {
                    topic: {
                        type: 'string',
                        enum: UNIVERSE_GUIDE_TOPICS,
                        description:
                            'What it is about: places (universes, worlds, rooms), invite, people (friends), meeting (talking, camera, microphone, background, screen, status), chats, bricks, apps, goals (reminders), memory, computer, pages_and_files, profile (name, avatar), usage_and_keys, settings (notifications, report a problem, sign out), or overview.',
                    },
                },
                required: ['topic'],
            },
        },
    };
}
