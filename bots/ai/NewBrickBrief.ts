/**
 * The brief and the hello of a Brick that another Brick makes for its owner (8 Dec: "when a Brick makes another Brick it
 * gives you a list of things to do with no context"). The Brick that makes it fills in what it knows; the shape of what the
 * new Brick is told, and its first words when the model leaves them out, are fixed here, so every made Brick starts the
 * same way: it knows who made it and when, what the person already told, what it does first and what it shows first.
 *
 * Nothing here runs a model, sends a message or starts a job. The hello is shown in the Brick's empty chat, and the Brick
 * does nothing until the person taps Start or writes.
 */

/** Orbit's cap on a hello (`newBrickSchema.hello`). */
export const HELLO_MAX = 300;
/** What a made Brick may be told in all. */
export const INSTRUCTIONS_MAX = 4000;
export const LINE_MAX = 120;
export const KNOWN_MAX = 1500;
export const FIRST_MAX = 300;
export const SHOW_MAX = 300;
const PERSON_MAX = 60;
const MAKER_MAX = 40;

// The words around the owner's part of the brief: `brickBrief` writes them and `withoutOwnerWords` finds them again
const toldHeading = (person: string): string => `What ${person} already told you:`;
const closing = (person: string): string => `When ${person} says to start, begin with the first step at once. Don't ask again for anything above.`;
const TOLD_HEADING = new RegExp(`(?:^|\\n)[ \\t]*${toldHeading('[^\\n]{1,60}?')}`);
const CLOSING = new RegExp(closing('[^\\n]{1,60}?').replace(/\./g, '\\.'), 'g');

const oneLine = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const block = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** What the Brick that makes another one says about the job, as the make_brick and suggest_brick tools take it. */
export interface BrickJob {
    /** One short line on what it does for them ("Keeps your mum's recipes"). */
    line: string;
    /** How it should go about it, written to the new Brick as "you". */
    instructions: string;
    /** What the person already told the maker, or decided, that the new Brick needs. */
    known: string;
    /** The first thing it will do, one short line. */
    first: string;
    /** What it will show the person first, and where. */
    show: string;
}

export interface BrickBriefContext {
    /** The Brick that made it, by its name now. */
    maker: string;
    /** The person, by the name the chat knows them by; empty when it is not known. */
    person: string;
    /** When it was made. */
    madeAt: Date;
}

/** "8 December 2026": a day and no clock, so the same words read the same on any server. */
const day = (at: Date): string => at.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * What the new Brick is told, always in this shape. The first line is Universe's own: the maker, the day, and that this
 * person asked. The rest is what the maker wrote, each part under its own heading. The whole is never longer than a Brick
 * may be told: the maker's "how to go about it" gives way first.
 */
export function brickBrief(job: BrickJob, context: BrickBriefContext): string {
    const person = oneLine(context.person, PERSON_MAX) || 'the person';
    const maker = oneLine(context.maker, MAKER_MAX) || 'Another Brick';
    const head = `${maker} made you on ${day(context.madeAt)}, when ${person} asked for you in their chat with it.`;
    const tail = closing(person);
    const parts = [
        `Your job: ${oneLine(job.line, LINE_MAX)}`,
        `${toldHeading(person)} ${block(job.known, KNOWN_MAX)}`,
        `Do first: ${oneLine(job.first, FIRST_MAX)}`,
        `Show ${person} first: ${oneLine(job.show, SHOW_MAX)}`,
    ];
    const heading = 'How to go about it:';
    // Everything but the instructions is counted first; the instructions get what is left
    const fixed = [head, parts[0], heading, ...parts.slice(1), tail].join('\n\n');
    const room = Math.max(0, INSTRUCTIONS_MAX - fixed.length - 1);
    const how = block(job.instructions, room);
    return [head, parts[0], `${heading} ${how}`, ...parts.slice(1), tail].join('\n\n').slice(0, INSTRUCTIONS_MAX);
}

/**
 * A Brick's instructions as anyone but its owner's own chat gets them: the brief without what the owner told the maker,
 * the first steps and the line on starting, which are all between the "already told you" heading and the closing line.
 * What the owner added after the closing line stays. With that line gone (an edited brief), everything from the heading
 * on is left out. Instructions without the heading come back as they are.
 */
export function withoutOwnerWords(instructions: string): string {
    const told = TOLD_HEADING.exec(instructions);
    if (!told) return instructions;
    // The last closing line: the owner's part is free text and could repeat it
    const end = [...instructions.slice(told.index).matchAll(CLOSING)].pop();
    const after = end ? instructions.slice(told.index + end.index + end[0].length) : '';
    return `${instructions.slice(0, told.index).trimEnd()}${after}`;
}

/**
 * The first words of the new Brick when the maker wrote none that can be used: fixed words and the maker's own fields,
 * never the generic hello every Brick has. Cut to Orbit's cap, with the first step giving way before the rest.
 */
export function brickFallbackHello(job: Pick<BrickJob, 'line' | 'first'>, context: { name: string; maker: string; person: string }): string {
    const person = oneLine(context.person, PERSON_MAX);
    const name = oneLine(context.name, MAKER_MAX);
    const maker = oneLine(context.maker, MAKER_MAX) || 'Another Brick';
    const greeting = person ? `Hi ${person}, I'm ${name}.` : `Hi, I'm ${name}.`;
    const end = " Tap Start and I'll begin.";
    const cut = (value: string, max: number): string => (value.length > max ? `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…` : value);
    // "Tap Start and I'll begin." always stays. The job line gives way first, then the first step, so the hello still says what it is for
    const fixed = `${greeting} ${maker} made me to help with: .`.length + end.length + ' First: .'.length;
    const line = cut(oneLine(job.line, LINE_MAX), Math.max(12, HELLO_MAX - fixed - 60));
    const lead = `${greeting} ${maker} made me to help with: ${line}.`;
    const first = oneLine(job.first, FIRST_MAX).replace(/[.!]+$/, '');
    const room = HELLO_MAX - lead.length - end.length - ' First: .'.length;
    if (room < 12) return `${lead}${end}`.slice(0, HELLO_MAX);
    return `${lead} First: ${cut(first, room)}.${end}`;
}

/** The hello the maker wrote when it is there, otherwise the fixed one. */
export function brickHelloFor(written: unknown, job: Pick<BrickJob, 'line' | 'first'>, context: { name: string; maker: string; person: string }): string {
    return oneLine(written, HELLO_MAX) || brickFallbackHello(job, context);
}
