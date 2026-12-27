import { asksToTryAgain, finalCommand, mentionsResume, mentionsRetry, plainWords, reportsSomeoneElse, restartsFromScratch, retryCommand, retryDescription, saysGoOn, talksOfCarryingOn, heldCondition, STOPPING, CONDITION_START } from './ComputerTryAgain';
import { CANCEL_JOB_TOOL, COMPUTER_JOBS_TOOL, PAUSE_JOB_TOOL, STOP_COMPUTER_TOOL, TELL_JOB_TOOL } from './ComputerControlTools';
import { COMPUTER_TOOL, isComputerTool } from './ComputerTools';
import { NEW_JOB_ASK_NOTE, NEW_JOB_CARD_NOTE, newJobAskSaid, stillRunningLine } from './ComputerTryAgainWords';
import { quotedTitle } from './JobStatusLine';
import type { BotPlayerMemory, ConversationMessage } from '../memory/ConversationMemory';
import { hideSecrets } from '../server/hideSecretsInChat';

export const CARRY_ON_NOTE = 'They wrote about carrying on but did not ask to try the failed job again. No new computer job was started. Pass their words to a waiting job, answer from the record, ask whether to try it again, or offer to start a new job.';
// The person's own words for “not the old job”: an ORDER for a new job, and only one that OPENS its sentence (“Start a new job and continue the booking”, “Forget the old one. Book…”, ابدأ مهمة جديدة…), or that
// ends it (“Book a hotel and continue to checkout as a new task”). A question, a quote, a condition, a refusal, a plan or a mention anywhere earlier in the sentence is no order: “I don't want you to go and
// start a new job, continue the booking”, “Continue the booking. If it fails, start a new job”, “Continue it, as a new task is too expensive”, كمل الحجز مو مهمة جديدة.
const NEW_JOB_CORE = '(?:(?:start|make|open|create|begin|launch|kick off|set up|do|run|give me) (?:me )?(?:a |an |one more )?(?:new|another) (?:computer )?(?:job|task)(?! (?:list|lists|step|steps|item|items|board|app|manager|in my|on my|from my))|start (?:a )?new one|forget (?:the|that) old (?:one|job|task)(?! s)|(?:ابدا|سو|سوي|اعمل|افتح|شغل|ابغي|ابي|اريد) (?:لي )?(?:مهم[ةه]|شغل[ةه]?) (?:جديد[ةه]?|ثاني[ةه])|انسي (?:المهم[ةه] )?القديم[ةه]?)';
const NEW_JOB_OPENS = new RegExp(`^(?:(?:and|then|also|please|so|but|ok|okay|just|go ahead and|i want you to|i need you to|i d like you to|(?:can|could|would|will) you|و|ثم|بعدين|وبعدين|لو سمحت|فضلا) )*${NEW_JOB_CORE}(?: |$)`);
const NEW_JOB_ENDS = /(?:^| )as (?:a |an )?new (?:computer )?(?:job|task)(?: please)?$/;
const REFUSAL = / (?:not|no|never|without|don t|dont|do not|didn t|won t|wouldn t|shouldn t|instead of|rather than|need for|want|think|should|reason|ask|asked|if|would|i ll|myself|ignore|مو|مش|لا|ما|بدون|غير|بلا|اذا|لو) /;

// The order for a new job overrides the carry-on refusal only when it and the carry-on words sit in ONE clause, joined directly (“Start a new job to book a hotel and continue to checkout”, “Continue the
// booking as a new task”, ابدا مهمة جديدة وكمل الحجز). A comma, period, colon, dash or “…” between them (“Start a new job, no, continue the booking”, “Start a new job. Just kidding, continue…”) is a clause
// break: the order is then no order for this work, whatever the words after it say, and the carry-on refusal stands.
const CLAUSE_BREAK = /[,;:،؛…—–]|\.{2,}|\s-\s/;

/** Words about a new job that are no clear order for one (“…, not a new job”, “no new task please”): the person has spoken to it, so the card is not asked on top of their answer. */
const mentionsNewJob = (words: string): boolean => /(?:^| )(?:new|another) (?:computer )?(?:job|task)(?: |$)|مهم[ةه] (?:جديد|ثاني)/.test(words) && !NEW_JOB_OPENS.test(words + ' ');

// An order for a new job is CLEAR only when everything after it is task content or a known safety clause (“don't pay without asking”, “wait for my OK before paying”). Anything else (a retraction, a
// hedge, a timing, a question, “forget about it”, “maybe”, “when the old one finishes”) makes it no clear order: nothing starts on it, and with a job on record the card asks (the card costs little).
const STRICT = /(?:^| )(?:if|unless|only|would|could|should|too|not|never|without|do not|don t|dont|didn t|won t|can t|no|nope|nah|forget|forgot|leave|bother|skip|ignore|kidding|kid|joking|jk|lol|maybe|perhaps|probably|possibly|later|tomorrow|tonight|today|soon|now|yet|when|once|after|before|until|till|or|wait|actually|instead|think|sorry|mistake|stop|cancel|hold|pause|anyway|اذا|لو|ما|لا|بدون|انسي|انسى|بلاش|يمكن|ممكن|بعدين|لاحقا|بكره|بكرة|باجر|الليلة|لما|عندما|بعد|قبل|او|لحظة|استني|استنى|اقصد|غلطت|مزح|امزح|خلاص|مو|old|previous|existing|current|nothing|none|rid|scrap|disregard|belay|nvm|undo|hang|changed|oops|my bad|القديمه|القديمة|القديم|القديمة|خلها|غيرت)(?= |$)/;
const SAFETY = [
    /(?:^| )(?:and |but |just )?(?:don t|do not|never) (?:pay|buy|purchase|book|charge|spend|send|submit|confirm)(?: \S+){0,4} (?:without|before|until|unless) (?:asking me|asking|checking with me|checking|confirming|my (?:ok|okay|approval|confirmation|go ahead|yes)|i (?:say|confirm|approve|ok))(?= |$)/g,
    /(?:^| )(?:and |but )?wait for my (?:ok|okay|approval|confirmation|go ahead|yes)(?: before (?:paying|buying|booking|spending|charging|submitting))?(?= |$)/g,
    /(?:^| )(?:and |but )?ask me before (?:paying|buying|booking|spending|charging|submitting)(?= |$)/g,
    /(?:^| )(?:بس |و)?لا (?:تدفع|تشتري|تحجز|تصرف)(?: \S+){0,3} قبل ما (?:تسالني|تاخذ موافقتي|اوافق|اقول)(?= |$)/g,
    /(?:^| )(?:و)?انتظر موافقتي(?: قبل \S+)?(?= |$)/g,
];
const withoutSafety = (words: string): string => SAFETY.reduce((rest, pattern) => rest.replace(pattern, ' '), ' ' + words + ' ');
const WEAK_FILLER = /(?:^| )(?:please|then|just|so|well|ok|okay|uh|um|ah|طيب|بس|يعني|والله)(?= |$)/g;
const STRONG_FILLER = /(?:^| )(?:no|nope|nah|wait|hmm+|oh|sorry|actually|hold on|i mean|on second thought|lol|لا|لحظة|استني|استنى|اقصد)(?= |$)/g;
const BARE_NEGATION = /^(?:don t|dont|do not|not|never mind|nevermind|kidding|jk|joking|forget it|forget that|cancel that|scratch that|مزح|امزح|غلطت|خلاص)$/;
/** A clause that is only a retraction (“Wait, don't.”, “No.”, “Nope”, “Just kidding”, “jk”, “I mean, don't”, لا لا), however it is dressed. */
function takesItBack(clause: string): boolean {
    const bare = clause.replace(WEAK_FILLER, ' ').replace(/\s+/g, ' ').trim();
    if (!bare) return false;
    const rest = bare.replace(STRONG_FILLER, ' ').replace(/\s+/g, ' ').trim();
    return rest === '' || BARE_NEGATION.test(rest);
}

type Clause = { words: string; question: boolean; blank: boolean; sentence: number };
/** The person's own clauses, in order, with quoted words left out and split at the clause breaks; `question` marks the ones that ended a question. */
function orderClauses(message: string): Clause[] {
    const own = message.replace(/["“”«»][^"“”«»]*["“”«»]/g, ' ');
    const out: Clause[] = [];
    let number = 0;
    for (const sentence of own.split(/(?<=[.!?؟])\s+|\n+/)) {
        const raw = sentence.trim();
        if (!raw) continue;
        number += 1;
        const question = /[?؟]$/.test(raw);
        for (const clause of raw.replace(/[.!?؟]+$/, '').split(CLAUSE_BREAK)) {
            const words = plainWords(clause).trim();
            // A clause with no words but something in it (an emoji: 🤔 🙃 🙅) says something, and nothing says it is task content; a thumbs up or a folded-hands emoji is a courtesy
            const blank = words === '' && /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(clause.replace(COURTESY_EMOJI, ''));
            out.push({ words, question, blank, sentence: number });
        }
    }
    return out;
}

// What may follow an order and leave it CLEAR is an ALLOWLIST (Opus read #16, F1: a list of banned words always misses one more retraction). After the order, everything must be one of
//  (a) a courtesy (thanks, please, ok, cheers, شكرا), (b) a recognised SAFETY clause, or (c) task content: a clause that opens with a task verb (with “and / then / also / to / so” before it), or with “with / for / from /
//  using / including / via” or a number. Anything else (“Scrap that”, “Hang on”, “Eventually”, “🤔”, “خلها”, a name of a thing) makes it no clear order: with a job on record the card asks, which costs one tap.
const COURTESY_EMOJI = /[👍🙏😊🙂❤️👌✅]/gu;
const COURTESY = /(?:^| )(?:thanks|thank you|thx|ty|cheers|please|pls|ok|okay|appreciated|much appreciated|a lot|so much|very much|many thanks|لو سمحت|من فضلك|شكرا|شكرا لك|شكرا جزيلا|مشكور|مشكورين|يعطيك العافيه|يعطيك العافية|الله يعطيك العافيه|الله يعطيك العافية|تسلم)(?= |$)/g;
const TASK_VERBS = [
    'book', 'find', 'search', 'look', 'use', 'pay', 'email', 'mail', 'send', 'open', 'compare', 'fill', 'enter', 'choose', 'pick', 'select', 'add', 'create', 'buy', 'order', 'reserve', 'download', 'upload', 'save',
    'copy', 'write', 'read', 'list', 'research', 'gather', 'collect', 'summarize', 'summarise', 'schedule', 'submit', 'register', 'call', 'check', 'tell', 'show', 'notify', 'message', 'text', 'continue', 'carry',
    'resume', 'finish', 'complete', 'process', 'get', 'make', 'fetch', 'extract', 'translate', 'convert', 'compile', 'prepare', 'draft', 'apply', 'renew', 'visit', 'navigate', 'type', 'click', 'log', 'sign', 'track', 'monitor', 'report',
    'احجز', 'احجزلي', 'تحجز', 'ابحث', 'تبحث', 'دور', 'تدور', 'افتح', 'تفتح', 'ادفع', 'تدفع', 'ارسل', 'ترسل', 'ابعث', 'تبعث', 'اكتب', 'تكتب', 'قارن', 'تقارن', 'اختار', 'تختار', 'ادخل', 'تدخل', 'حمل', 'تحمل',
    'نزل', 'تنزل', 'اشتر', 'تشتري', 'جيب', 'تجيب', 'لاقي', 'تلاقي', 'شوف', 'تشوف', 'رتب', 'ترتب', 'حط', 'تحط', 'استخدم', 'تستخدم', 'املا', 'تملا', 'كمل', 'تكمل', 'استمر', 'تستمر', 'قولي', 'خبرني', 'اعطني', 'لاقيلي',
];
const JOIN = '(?:(?:and|then|also|plus|to|so|in order to|after that|please|ثم|بعدين|وبعدين) )*(?:و)?';
const TASK_OPENS = new RegExp(`^${JOIN}(?:${TASK_VERBS.join('|')})(?= |$)`);
// “with / for / from / using / including / via / a number” only CONTINUE the order's own sentence (“…to book the Hilton, with breakfast for two adults”); a sentence of its own that opens with one
// (“For the record I changed my mind.”, “Using the old one is fine.”, “2 seconds.”) is not task content
const CONTINUES = new RegExp(`^${JOIN}(?:with|for|from|using|including|via|مع|[0-9٠-٩]+)(?= |$)`);
/** Whether a stretch of the person's words, after an order for a new job, is only courtesy, a known safety clause or task content (the allowlist above); it is never a question, a retraction or a hedge. `continues`: it is part of the order's own sentence. */
function isTaskContent(words: string, blank = false, continues = true): boolean {
    if (blank) return false;
    const rest = withoutSafety(words).replace(COURTESY, ' ').replace(/\s+/g, ' ').trim();
    if (rest === '') return true;
    return (TASK_OPENS.test(rest + ' ') || (continues && CONTINUES.test(rest + ' '))) && !STRICT.test(' ' + rest + ' ') && !takesItBack(rest);
}

/** An order given at clause `at`, with `rest` of that clause after it, stands only if the rest and EVERYTHING after it is courtesy, a known safety clause or task content: no question, retraction, hedge or timing, and nothing the list does not know. */
const stands = (clauses: Clause[], at: number, rest: string): boolean =>
    isTaskContent(rest) && clauses.slice(at + 1).every((next) => !next.question && isTaskContent(next.words, next.blank, next.sentence === clauses[at].sentence));

/** Whether the message holds a CLEAR order for a new job: a clause of its own that opens with it (“Start a new job: find flights to Dubai”), not a question, quote or refusal, and not taken back or hedged. */
function ordersNewJob(message: string): boolean {
    const clauses = orderClauses(message);
    return clauses.some(({ words, question }, at) => {
        if (question) return false;
        const opens = NEW_JOB_OPENS.exec(words + ' ');
        if (opens) return stands(clauses, at, words.slice(opens[0].length));
        return NEW_JOB_ENDS.test(words) && !REFUSAL.test(' ' + words.replace(NEW_JOB_ENDS, '') + ' ') && stands(clauses, at, '');
    });
}

function asksForNewJob(message: string): boolean {
    const clauses = orderClauses(message);
    return clauses.some(({ words, question }, at) => {
        if (question || !talksOfCarryingOn(' ' + words + ' ')) return false;
        // The order is followed by what it is for or by the carry-on words, joined by “to” / “and” / و: not by a statement about the order (“Start a new job costs money so continue…”)
        const opens = NEW_JOB_OPENS.exec(words + ' ');
        const after = opens ? words.slice(opens[0].length) : '';
        if (opens && /^(?:(?:to|and|then|for|with|in order to|ثم) |و)/.test(after.trim() + ' ')) return stands(clauses, at, after);
        return NEW_JOB_ENDS.test(words) && !REFUSAL.test(' ' + words.replace(NEW_JOB_ENDS, '') + ' ') && stands(clauses, at, '');
    });
}

export const CONDITIONAL_NOTE = 'They asked to stop, pause or cancel only if something holds. Nothing was stopped, paused or cancelled. Read the job with computer_jobs, say what it shows, and ask whether to do it now.';
export const READ_ONLY_NOTE =
    'This is a question about existing work. Use computer_jobs and the current job record only. Do not start, retry, change jobs, pass on a message or make a substitute artifact.';

// These forms ask for evidence. They are not permission to change the job, even
// when they quote a command. Match the person's words, never file or tool text.
const statusPhrases = [
    / (?:where are we|where are you|where did it stop|where did you stop|how far|how much longer|how long|are we there yet) /,
    / (?:what happened|what went wrong|what stopped|what failed|what did you|what are you doing|what s happening|what s going on) /,
    / (?:any news|any updates?|any progress|update me|what s going on|whats going on|still running|still working|still going|still waiting|status update) /,
    / (?:وين وصلنا|وين وصلت|وين وصل|شنو صار|شنو لقيت|شلون الوضع|شنو الوضع|شصار|وش صار|ايش صار|ما الذي حدث|ما حالة|حالة المهمة) /,
    / (?:هل انتهيت|هل خلص|خلصت|ليش وقف|ليش فشل|كم باقي|في جديد|في تحديث|بعدك شغال|وين الشغل|ما اخر المستجدات) /,
];
const observation = /^(?:whether|if|how (?:is|s|are|did|was)|where (?:is|s)|what (?:is|s|was|does)|did|have|has|is|are|was|when|why|which|هل|متي|ليش|لماذا|كيف|وين) /;
const shortStatus = /^(?:(?:give|show|tell|send) me (?:an? |the )?)?(?:(?:current|job|computer|render|queue|quick) )?(?:updates?|status|progress|eta|done|finished|ready|why|what s new|what is new|تحديث|خلص|ها)(?: please| (?:on|for|of) .+)?$/;
const negated = / (?:don t|dont|do not|never|without|didn t ask you to|stop trying to|لا|بدون|ما ابي) (?:please |just )?(?:try|retry|re try|run|start|continue|resume|restart|cancel|pause|stop|do|تعيد|تكمل|تحاول|تبدا|تشغل|المحاولة) /;
const assent = /^(?:yes|yeah|yep|sure|ok|okay|نعم|اي|ايه|ايوه|تمام)(?: please| لو سمحت)?$/;

/** What the model is told when a turn said out loud (game #2004) asks for computer work that only a tap or a typed line may start or carry on. */
export const SPOKEN_CONSENT_NOTE =
    'Nothing was started or passed on: what is said out loud in a call does not start computer work or try it again. Say that they can type it in the chat, or tap the card when there is one.';
/**
 * The controls that words said out loud do not run by themselves: passing words to a job, which may tell it to send, spend or
 * delete, is always asked about (OwnActions). Carrying a job on and doing one first pass no words, so they run when said, as
 * when typed, except on a job that waits (OwnActions asks then).
 */
export const TYPED_ONLY_CONTROLS: readonly string[] = [TELL_JOB_TOOL];

const interruptTools: readonly string[] = [STOP_COMPUTER_TOOL, CANCEL_JOB_TOOL, PAUSE_JOB_TOOL];

// “Pause it if the upload is complete” is a condition on the job's future, not an order to pause now (`heldCondition`). A condition on how the job is NOW, or a reason for the order, is an order to act now.
function conditionalInterrupt(text: string): boolean {
    return heldCondition(text);
}

function interrupt(command: string): string | undefined {
    return conditionalInterrupt(' ' + command + ' ') ? undefined : interruptVerb(command);
}

function interruptVerb(command: string): string | undefined {
    if (/^(?:pause|hold|(?:[ات]?وقف(?:ه|ها)?|ايقاف)(?: المهمة)? م[ؤو]قتا|علقها|علق)(?: |$)/.test(command) || /^stop (?:it )?for now(?: please)?$/.test(command)) return PAUSE_JOB_TOOL;
    if (/^(?:stop|[ات]?وقف(?:ه|ها)?|ايقاف)(?: |$)/.test(command)) return STOP_COMPUTER_TOOL;
    if (/^(?:cancel|[ات]لغي?(?:ها|ه)?|الغاء)(?: |$)/.test(command)) return CANCEL_JOB_TOOL;
    return;
}

// “Stop it, I'm done”, “Stop it! It's almost done and it's the wrong one”, “Stop now, after the last time it charged me twice”: the order is the first clause and what follows only explains it, so it is
// still a stop. A later order of its own (a retry, new work) wins, and so does a condition on the job's future.
function leadingInterrupt(message: string, command: string): string | undefined {
    const sentence = message.split(/(?<=[.!?؟])\s+|\n+/)[0]?.trim() ?? '';
    if (!sentence || /[?؟]$/.test(sentence)) return;
    // The order ends where a comma, a dash or a reason word begins (“Stop it because the flight is tomorrow”, “Stop it - the flight is at 6pm”): what follows is what it is for, not part of it
    const parts = sentence.split(/[,;:،؛—–]|\s-\s|\s(?=(?:because|since|cause|عشان|علشان|لان\S*)\s)/i).map((part) => plainWords(part).trim()).filter(Boolean);
    const clause = parts[0] ?? '';
    const verb = interruptVerb(clause);
    if (!verb || clause.split(' ').length > 4 || !STOPPING.test(clause)) return;
    // A condition or a time holds the stop only when it belongs to the ORDER: its own clause (“Stop it in 10 minutes”) or a clause that opens with a condition word (“Stop it, if it isn't done by 6pm”).
    // A time word in the reason after it (“Stop it now, I have a meeting at 3”, “Stop it, the flight leaves tomorrow anyway”) is no condition: the stop acts now
    const held = heldCondition(` ${clause} `) || parts.slice(1).some((next) => CONDITION_START.test(next) && heldCondition(` ${clause} ${next} `));
    // (“Stop it. I signed in now.” says the sign-in worked: it is neither a stop nor a retry)
    if (held || retryCommand(command) || asksForWork(command) || / (?:signed in|logged in|fixed|changed (?:the|my) password|سجلت|صلحت|حليت|دخلت|انحلت) /.test(plainWords(message))) return;
    return verb;
}

// Only an explicit action with an object overrides a preceding status question.
// An unknown clause, a second question or another request for progress stays a read.
function asksForWork(command: string): boolean {
    if (statusPhrases.some(pattern => pattern.test(' ' + command + ' '))) return false;
    if (/ (?:updates?|status|progress|eta|how far|what happened|how it|what you|the latest|latest news|where we|where you|حالة المهمة|تحديث|التقدم) /.test(' ' + command + ' ')) return false;
    return /^(?:get me|fetch|find|collect|look up|open|start a new job|search|make(?! sure| certain)|research|compare|book|download|check prices|create|build|write|prepare|send|جيب لي|جيبلي|هات|اجمع|افتح|ابحث|دور|قارن|احجز|نزل|اكتب|جهز|ارسل) .+/.test(command);
}

/**
 * The “Start a new job?” cards that were sent, by chat and title: the card's button and a yes to it (said or typed) start it under
 * one key, so it is one paid job. In memory alone: after a restart each starts under its own, as before.
 */
const newJobCards = new Map<string, { key?: string }>();
const MAX_NEW_JOB_CARDS = 500;
const newJobCardId = (room: string, title: string): string => JSON.stringify([room, hideSecrets(title).replace(/\s+/g, ' ').trim().slice(0, 200)]);

/** A card went out: it is a new offer, also of a title offered before. */
export function rememberNewJobCard(room: string | undefined, title: string): void {
    if (!room || !title.trim()) return;
    const id = newJobCardId(room, title);
    newJobCards.delete(id);
    newJobCards.set(id, {});
    if (newJobCards.size > MAX_NEW_JOB_CARDS) newJobCards.delete(newJobCards.keys().next().value as string);
}

export const newJobCard = (room: string | undefined, title: string): { key?: string } | undefined => (room ? newJobCards.get(newJobCardId(room, title)) : undefined);

// Only the DM delivery callback can tag an offer. Reconstructed history, tool output and pasted text have no tag.
const deliveredOffers = new WeakMap<ConversationMessage, { room: string; task: string; at: number; answeredBy?: string }>();

/** `at`: when the offer reached the person's chat (the delivery callback's own clock); only a yes sent after it can accept it. */
export function rememberComputerOffer(line: ConversationMessage | undefined, room: string | undefined, at = Date.now()): void {
    if (!room || line?.sender !== 'bot' || line.fromReview) return;
    const text = line.message.trim();
    if (/["“”«»`>]|[?؟][\s\S]+[?؟]/.test(text)) return;
    const offer = text.split(/(?:[.!]\s+|\n+)/).at(-1)?.trim() ?? '';
    const task = /^(?:(?:do you )?want me to|shall i|should i|would you like me to) (?:start|run) a new (?:computer )?job to (.+)\?$/i.exec(offer)?.[1]
        ?? /^(?:تبيني|هل تريد ان|هل تريدني ان) (?:أ|ا)بدأ مهمة جديدة (.+)[؟?]$/.exec(offer)?.[1];
    if (task && !asksToTryAgain(task) && !/ (?:retry|try again|again|or|او|عيدها|مرة ثانية) /.test(plainWords(task))) {
        // An offer in words is not the card of an earlier one
        newJobCards.delete(newJobCardId(room, task));
        deliveredOffers.set(line, { room, task, at });
    }
}

/** The card that asks “Start a new job?” was delivered with this line: a typed yes after it (sent after it, as always) starts that job, like the tap. The job is the card's own title. */
export function rememberAskedNewJob(line: ConversationMessage | undefined, room: string | undefined, task: string, at = Date.now()): void {
    // The card's title is the model's own name for a FRESH job (“Retry policy review”): only the person's words can ask to try something again, never a title, so it is no reason to leave the offer out
    if (!room || line?.sender !== 'bot' || line.fromReview || !task.trim()) return;
    deliveredOffers.set(line, { room, task: task.trim(), at });
}

/** The offer the person's newest message could accept, if any. Reading it uses nothing up. */
function pendingOffer(memory: BotPlayerMemory | undefined): { task: string; answeredBy?: string } | undefined {
    const previous = memory?.conversationHistory?.at(-2);
    if (!previous || memory?.conversationHistory.at(-1)?.sender !== 'person' || memory.computerControls?.asks.size) return;
    const offer = deliveredOffers.get(previous);
    if (!offer || offer.room !== memory.dmRoomId) return;
    // The room's queue can hold a yes that was sent while the offer was still being written, and hand it over after the offer went out. Only a yes whose own event time is after the
    // offer's delivery accepts it; when the order cannot be told (no event time), nothing is accepted and the person is asked again
    if (typeof memory.dmEventTs !== 'number' || !Number.isFinite(memory.dmEventTs) || memory.dmEventTs <= offer.at) return;
    // Identical consecutive replies can share one history line. Only a replay of the same DM may reuse its offer.
    if (offer.answeredBy && offer.answeredBy !== memory.dmEventId) return;
    return offer;
}

function acceptedOffer(memory: BotPlayerMemory | undefined): string | undefined {
    const offer = pendingOffer(memory);
    if (!offer) return;
    offer.answeredBy = memory!.dmEventId;
    return offer.task;
}

function browserDestination(words: string): boolean {
    if (!/ (?:show|display|open|put|load|see|render|update|افتح|اعرض|ورني|حط) /.test(words)) return false;
    return / (?:in|into|on|to|inside) (?:(?:the|my|your|this|that|a|an) )?(?:(?:new|another|separate|different|fresh) )?browser /.test(words)
        || / (?:show|open|update|display) (?:me )?(?:the|my|your) browser (?:tab )?$/.test(words)
        || / (?:in|into|on|to|inside) (?!(?:(?:a|an|the) )?(?:new|another|separate|different|fresh|blank) )(?!a tab )[^ ]+(?: (?!in |on |into |to |inside )[^ ]+)* tab /.test(words)
        || / (?:in|on) (?:this|that|the|my|your) tab | (?:in|on) (?:a |the )?tab (?:named|called) .+ /.test(words)
        || / (?:في|علي|داخل) (?:المتصفح|متصفحي|متصفحك|التبويب|تبويب (?!جديد )\S+) /.test(words);
}

// A message that only ASKS (every sentence is a question or a request to be told, none an order for work) is about the work on record, never a start, a stop or a message to a job. A start needs an explicit order.
const INFO_OPENER = /^(?:tell me|let me know|i wonder|wondering|i was wondering|just checking|just wondering|curious|any idea|do you know|i d like to know|i want to know|quick question|whether|if|what|how|where|when|why|which|who|did|does|do you|were|was|is|are|has|have|had|can i|may i|am i|will it|would it|show me what|show me the (?:report|result|results|status|progress|booking|file|files)|هل|متي|ليش|كيف|وين|شنو|ايش|وش|طمني|قولي|قول لي|ابي اعرف|ابغي اعرف|اريد ان اعرف)(?: |$)/;
// “Check the hotel's availability” is work; “Check if the hotel was booked” asks
const INFO_CHECK = /^(?:please |just )?(?:check|see|find out|confirm|شوف|تشوف|ورني|تتاكد|تاكد|ممكن تشوف|تقدر تشوف) (?:.* )?(?:if|whether|that|was|is|were|went|got|has|have|been|done|ready|finished|complete|completed|booked|worked|failed|تم|خلص|جاهز|اذا)(?: |$)/;

// A short remark about the work (“Booking done”, “Report ready”, “The booking went through”, “And the booking”, الحجز تم) asks, with no question mark
const STATUS_REMARK = /^(?!(?:get|make|be|keep|have|set|put|do|go|let|stay|start|run) )(?:(?:and|so|the|i assume|i guess|i think) )*(?:[\p{L}\p{N}]+ ){0,3}(?:done|ready|status|finished|complete|completed|went through|failed|booked|worked|تم|جاهز|جاهزه|خلص|خلصت|خلصان)(?: then| yet| now)?$|^and (?:the )?[\p{L}\p{N}]+$/u;
// “If not, book it” is an order, whatever stands in front of it
const IF_NOT = /^(?:if not|if so|otherwise|else|if it didn t|if it did not|اذا لا|ان لا|لو لا|اذا ما)(?: |$)/;

// A sentence that is only a courtesy (“Thanks.”) is neither an order nor a question: it changes nothing about how the rest is read (CodeRabbit on c28ac7de)
const COURTESY_SENTENCE = /^(?:(?:ok|okay|many) )?(?:thanks|thank you|thx|ty|cheers|much appreciated|appreciated|thanks a lot|thanks so much|thank you so much|please|pls|شكرا|شكرا لك|شكرا جزيلا|مشكور|يعطيك العافيه|يعطيك العافية|تسلم)$/;
function askedOnly(message: string): boolean {
    const sentences = message.split(/(?<=[.!?؟])\s+|\n+/).map((one) => one.trim()).filter(Boolean).filter((one) => !COURTESY_SENTENCE.test(plainWords(one).trim()));
    return sentences.length > 0 && sentences.every((sentence) => {
        const words = plainWords(sentence).trim().replace(/^(?:(?:and|so|also|ok|okay|hey|hi|please|just(?! checking| wondering)|then|و) )+/, '');
        if (!words) return false;
        const asks = /[?؟]["”']?$/.test(sentence);
        const polite = /^(?:(?:can|could|would|will) you|ممكن|تقدر|هل تقدر|هل يمكنك|هل تستطيع)(?: please)? (.*)$/.exec(words);
        const rest = polite ? polite[1]! : words;
        // “Can you plan a trip?” is a request; “Can you tell me whether…?” asks
        if (polite && !INFO_OPENER.test(rest + ' ') && !INFO_CHECK.test(rest + ' ')) return false;
        const order = rest.replace(IF_NOT, '');
        // “Find out if the payment went through” asks, though find is also a work verb; “See if you can book it” or “Check if the hotel has rooms and book one” orders
        const asksToKnow = INFO_CHECK.test(rest + ' ') && !/ (?:and|then|also) (?:book|buy|order|pay|send|search|find|fetch|get|make|create|write|submit|fill|reserve|download|upload|open|start|احجز|ابحث|دور)/.test(' ' + rest + ' ')
            && !/ (?:if|whether|اذا) (?:you|انت) (?:can|could|are able|تقدر)/.test(' ' + rest + ' ');
        if (order !== rest) return false;
        // A bare verb with a question mark (“Find anything?”, “Book the hotel?”) asks before acting; without the mark it is an order
        if (asksForWork(rest) && !asksToKnow && !asks) return false;
        return asksToKnow || asks || INFO_OPENER.test(rest + ' ') || STATUS_REMARK.test(rest) || STATUS_REMARK.test(plainWords(sentence).trim());
    });
}

// A question with an explicit order behind it asks and orders: “Did it book? If not, book it”, “Did it book? Book it if not”, “Find out whether it worked and book a table”.
// The order is what starts; the question alone never does.
const WORK_AFTER = / (?:and|then|also) (?:book|buy|order|pay|send|search|find|fetch|get|make|create|write|submit|fill|reserve|download|upload|open|start|احجز|ابحث|دور)/;
function ordersBehindQuestion(message: string): boolean {
    const sentences = message.split(/(?<=[.!?؟])\s+|\n+/).map((one) => plainWords(one).trim().replace(/^(?:(?:and|so|also|ok|okay|hey|hi|please|then|و) )+/, '')).filter(Boolean);
    const work = (text: string) => !!text && asksForWork(text.includes(' ') ? text : text + ' it');
    return sentences.some((sentence, index) => {
        const order = sentence.replace(IF_NOT, '');
        if (order !== sentence) return index > 0 && work(order);
        const trailing = /^(.*?) (?:if not|otherwise|اذا لا|ان لا)$/.exec(sentence)?.[1];
        if (trailing !== undefined) return index > 0 && work(trailing);
        return INFO_CHECK.test(sentence + ' ') && WORK_AFTER.test(' ' + sentence + ' ');
    });
}

export function statusOnly(message: string, command = finalCommand(message)): boolean {
    const words = plainWords(message);
    const ask = words.trim().replace(/^(?:please |just |hey |can you |could you |would you |do you know |let me know |i want to know |i d like to know |i wonder |tell me |check |see |find out |give me |show me |the |an? |لو سمحت )+/, '');
    if (negated.test(words) || / (?:لاتعيد|لاتحاول|لاتكمل) /.test(words)) return true;
    // (Arabic is lowered to its plain letters first, so انسى is انسي here)
    // “…, never mind”: whatever came before is taken back, so nothing is left to start, carry on or stop
    // A courtesy after the retraction (“Scratch that. Thanks.”) takes nothing back
    const beforeCourtesy = ' ' + words.replace(COURTESY, ' ').replace(/\s+/g, ' ').trim() + ' ';
    if (/ (?:never mind|forget it|forget that|scratch that|انسي|انسيها|انسها|انساها|بلاش) $/.test(beforeCourtesy)) return true;
    if (/^\s*["'“‘«`>]/.test(message) && / (?:retry|try again|start|cancel|stop|pause|resume|كمل|عيدها) /.test(words)) return true;
    if (interrupt(command) || leadingInterrupt(message, command) || retryCommand(command)) return false;
    // Check the fallback before ordinary work. “Search again” must not silently start from scratch.
    // A mention of trying again, continuing or resuming, in any wording the shared list knows, is never consent to a fresh paid start.
    if (mentionsRetry(words) || mentionsResume(words, command) || saysGoOn(command) || (/[?؟]/.test(message) && saysGoOn(ask)) || restartsFromScratch(command) || retryDescription.test(ask)) return true;
    // Someone else's order, quoted or reported in the person's words, is no order from them.
    if (reportsSomeoneElse(command, words)) return true;
    if (ordersBehindQuestion(message)) return false;
    if (asksForWork(command) && /[?؟]/.test(message)) return false;
    // Gulf Arabic inflects the verb itself (وقفت, كملتها, فشلوا). A later explicit command wins above.
    if (/ (?:ليش|هل|وين|لماذا) /.test(words) && / (?:[يتنا]?(?:وقف|كمل|فشل|خلص)|اكتمل)\p{Script=Arabic}* /u.test(words)) return true;
    // …and a bare question with such a verb (“وقفت؟”, “كملتوا؟”) asks about the job the same way, with no opener.
    if (/[?؟]/.test(message) && !command && ask.split(' ').length <= 3 && / (?:[يتنا]?(?:وقف|كمل|فشل|خلص)|اكتمل)\p{Script=Arabic}* /u.test(words)) return true;
    if (/ (?:stopped|stop|pause|cancel|تحاول|[ات]?وقف(?:ه|ها)?|تلغي|ايقاف|التوقف|فشل) /.test(words) &&
        (!command || /[?؟]/.test(message))) return true;
    if (statusPhrases.some(pattern => pattern.test(words)) || shortStatus.test(ask)) return true;
    if (observation.test(ask) && / (?:retry|try again|start|finish|finished|complete|completed|stop|cancel|done|ready|take|taking|wait|fail|failed|went|found|job|computer|render|queue|progress|status|result|results|work|worked|working|going|running|doing|left|يوصل|تخلص|انتهت) /.test(words)) return true;
    return /^(?:why |did it |is it |are you |have you |has it |how s it |how is it |what s the latest|when will it )/.test(ask);
}

/**
 * What `use_computer` is run with once the person accepted an offer: the job and its details are the offered task, word for word; of the model's own arguments only the ones
 * that route the job (`app`, `app_steps`, `app_cannot`, for the order of choosing: answer, App, computer) pass. Its instructions, files and retry arguments never do.
 */
export function acceptedOfferArgs(task: string, args: Record<string, unknown> | null | undefined): Record<string, unknown> {
    const routing: Record<string, unknown> = {};
    if (typeof args?.app === 'string') routing.app = args.app;
    if (typeof args?.app_steps === 'number') routing.app_steps = args.app_steps;
    if (typeof args?.app_cannot === 'string') routing.app_cannot = args.app_cannot;
    return { ...routing, job: task, details: task };
}

/** Take the person's own words before tool rounds, never appended file contents or model arguments. */
export function computerRequest(memory: BotPlayerMemory | undefined, fallback = '', computerOn = true) {
    const message = memory?.conversationHistory?.filter((line) => line.sender === 'person').at(-1)?.message ?? fallback;
    const words = plainWords(message).trim();
    const fresh = !!memory?.newJobAsked;
    const rejected = / (?:stop making|why are you making|don t make|dont make|do not make|no more|instead of) (?:an? |any )?artifacts? /.test(' ' + words + ' ');
    const requestedArtifact = /^(?:please )?(?:make|create|build|edit|change|update) (?:an? |the |my )?artifact\b/.test(words);
    // Words said out loud (game #2004) never start or carry on paid work, whatever they are: speech is misheard and overheard. No word list decides
    // that: a start goes to the "Start a new job?" card and the other controls wait for a typed line, so no spoken word is read as a yes here
    const spoken = memory?.dmSpoken === true;
    const yes = !fresh && !spoken && assent.test(words);
    const command = finalCommand(message);
    // Repeating an artifact request may still use the artifact tools. It cannot authorize a paid computer start.
    const readOnly = !fresh && (rejected || statusOnly(message, command));
    const control = !fresh && !readOnly ? (interrupt(command) ?? leadingInterrupt(message, command)) : undefined;
    // “Pause it if the upload is complete”: the person has not said to stop now. No stop, pause or cancel runs on that sentence; the job is read and they are asked.
    const conditionalControl = !fresh && !control && !!interruptVerb(command) && conditionalInterrupt(' ' + command + ' ');
    // A carry-on word anywhere that is not a retry: no computer job starts (a fresh one could pay for the same work twice), but the turn is no read-only talk, so artifacts and chat go on
    // ...unless the person says it is a NEW job (“Start a new job to book a hotel and continue to checkout”): that is the explicit word for a fresh start, and it leaves the old job alone
    const carryWords = !fresh && !readOnly && !control && !retryCommand(command) && talksOfCarryingOn(' ' + words + ' ') && !asksForNewJob(message);
    const offer = yes && computerOn ? acceptedOffer(memory) : undefined;
    const clearNewJob = fresh || (ordersNewJob(message) && (!talksOfCarryingOn(' ' + words + ' ') || asksForNewJob(message)));
    return {
        computerOn, control, conditionalControl, offer, requestedArtifact,
        reply: memory?.computerConfirmations,
        readOnly,
        // The words only: whether there is something to carry on is settled once the person's jobs are read (`settleCarryOn`); until then it is assumed, the safe side
        carryWords, carriesOn: carryWords,
        // Only questions: read-only once the person's jobs are read and there is work on record to ask about (`settleCarryOn`)
        askWords: !fresh && !readOnly && !control && !retryCommand(command) && askedOnly(message),
        askText: ' ' + words + ' ',
        decline: !fresh && /^(?:no|nope|no thanks|no thank you|no need|not now|لا|لا شكرا|مو الحين)$/.test(words),
        // A clear order for a new job (“Start a new job: find flights”): one step, no card. With carry-on words in the message the order must sit in their clause (`asksForNewJob`)
        clearNewJob,
        // They spoke to a new job without ordering one (“Don’t start a new job, search flights”): no card on top of their answer, and with a job on record no fresh paid start either (`settleCarryOn`)
        refusedNewJob: !fresh && !clearNewJob && !yes && !retryCommand(command) && mentionsNewJob(words),
        // Whether the words could start a paid job at all: no stop, pause, retry, bare yes, decline or offer answer (the ask below is settled once the jobs are read, `settleCarryOn`)
        canAsk: !fresh && !mentionsNewJob(words) && !control && !conditionalControl && !offer && !yes && !retryCommand(command) && !(!fresh && /^(?:no|nope|no thanks|no thank you|no need|not now|لا|لا شكرا|مو الحين)$/.test(words)),
        askFirst: false as boolean,
        runningTitle: undefined as string | undefined,
        rejected,
        destination: computerOn && !requestedArtifact && browserDestination(' ' + words + ' '),
        retry: !fresh && !readOnly && retryCommand(command),
        assent: yes,
        spoken,
        // Their spoken yes to the question about the computer: it stands for this one start, as a tap on the card would
        saidYes: memory?.dmSaidYes,
        selection: words.match(/^(?:number |option |رقم )?([0-9٠-٩]+)$/)?.[1]?.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - '٠'.charCodeAt(0))),
    };
}

export type ComputerRequest = ReturnType<typeof computerRequest>;

// Words that make a question one about the work on record: the job itself, or how it went (“Did…”, “Booked?”, “Any luck?”, “Done yet?”, “Is my reservation confirmed?”, تمت العملية؟)
const RESEARCH_OPENER = /^ (?:what|which|who|whose|where|how much|how many|how do|how can|how to|is there|are there|can i|do you know|why|when) /;
const ABOUT_RECORD = / (?:coming along|sorted|reserved|placed|secured|set|good|ok|okay|got|how s|it|its|it s|they|them|that|the (?:job|task|booking|report|search|upload|download|file|files|result|results|order|payment|computer|attempt|hotel|flight)|my (?:job|task|booking|report|search)|arranged|handled|squared away|taken care of|my stay|stay at|check in|booking|bookings|reservation|reservations|purchase|payment|tickets?|report|reports|job|jobs|search|results?|did|does|was|were|has|have|had|went through|done|yet|finished|booked|confirmed|made|submitted|arrived|ready|anything|success|successful|luck|joy|well|shall i|صار|بموضوع|طلبته|طلبت|عندي غرفة|locked in|staying|what about|الحجز|التقرير|المهمة|الشغل|البحث|تم|تمت|انحجز|انحجزت|حجزت|قدرت|خلصت|خلص|العملية|العمليه|الوضع|تمام|محجوز|محجوزه|محجوزة|وصل|وصلت|ضبطت|جاهزة|جاهزه|جاهز)(?: |$)/;

/**
 * Carry-on words refuse a fresh paid start only when there is a job to carry on: a failed one Orbit names for a retry or lists among the ended ones, or one working, waiting or in line. With none, “Resume templates please”
 * or “Book a hotel and continue to checkout” is ordinary new work. When the jobs could not be read, the words alone decide (the safe side: one rephrase, no second payment).
 */
export function settleCarryOn(
    request: ComputerRequest,
    state: { on: boolean; read?: boolean; retry?: unknown; jobs?: { live: readonly unknown[]; ended?: readonly unknown[] } | null } | undefined
): void {
    const known = state?.read === true && state.jobs != null;
    // A job that ended and did not finish is one to carry on too, whether or not Orbit names it for a retry: whether an object follows “continue” must not decide it
    const unfinished = known && (state!.jobs!.ended ?? []).some((job) => (job as { status?: unknown } | null)?.status !== 'done');
    // A question that is about the work on record (a job is live, or it says “it”, “the booking”, “the report”, a job's own title…), or whose jobs could not be read, is never a start, a stop or a message to a job.
    // A question that asks for new facts (“What's the cheapest flight to Dubai?”) with nothing live is an ordinary message
    if (request.askWords) {
        const on = state?.jobs;
        const titles = [...(on?.live ?? []), ...(on?.ended ?? [])].flatMap((job) => String((job as { title?: unknown } | null)?.title ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u)).filter((word) => word.length >= 4);
        const about = ABOUT_RECORD.test(request.askText) || titles.some((word) => request.askText.includes(` ${word}`));
        // With only finished work on record the question must be about it; with a failed or stopped job on record, or a retry named, any question is about that job (a fresh paid start would pay twice for the same work)
        const everyJobDone = (on?.ended ?? []).every((job) => (job as { status?: unknown } | null)?.status === 'done');
        // With any job on record a short question (four words or fewer) that is not a research question is about it too: “Hotel sorted?”, “All set?”, “Any good?”, الفندق محجوز؟
        const short = request.askText.trim().split(' ').length <= 4 && !RESEARCH_OPENER.test(request.askText);
        if (!known || on!.live.length > 0 || ((!!state!.retry || (on!.ended ?? []).length > 0) && (about || short || !!state!.retry || !everyJobDone))) request.readOnly = true;
    }
    request.carriesOn = request.carryWords && (!known || (state!.on && (!!state!.retry || state!.jobs!.live.length > 0 || unfinished)));
    // “Start a new job?”: with a job of theirs on record (running, waiting or paused; or one that ended without finishing) their words are no order for a paid start unless they are a CLEAR order for a new job.
    // The model's start is not made: a fixed line and a card ask first, and nothing is lined up or paid until a tap or a typed yes. Carry-on words (continue, resume, كمل…) never get this card: they keep the old refusal of a fresh start, and the jobs unreadable keep the words in charge as before.
    const live = known && state!.jobs!.live.length > 0;
    // The jobs could not be read (Orbit is down, an older Orbit): a job may be on record, and a paid start is the one thing that cannot be taken back, so it is treated as one is (the card asks unless the order is clear)
    const exists = state?.on === true && (!known || live || unfinished || !!state!.retry);
    // Only a job that is RUNNING is said to be running: a waiting, paused or queued one stays in the decision to ask, with no line of its own
    const running = live ? (state!.jobs!.live.find((job) => (job as { status?: unknown } | null)?.status === 'running') as { title?: unknown } | undefined) : undefined;
    request.runningTitle = String(running?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || undefined;
    request.carriesOn = request.carriesOn || (request.refusedNewJob && !request.control && !request.conditionalControl && !request.offer && exists);
    request.askFirst = request.canAsk && !request.readOnly && !request.clearNewJob && !request.carriesOn && exists;
}

/**
 * The start the model made while their words are no clear order for a new job and a job of theirs is on record: not made. What is asked instead: the job's title (from the model's call) and the running job's title, and which
 * words to use. `undefined` when this call is no such start (a retry, a message to a job, an accepted offer, a clear order, nothing on record).
 */
export function askBeforeNewJob(request: ComputerRequest, name: string, args: Record<string, unknown>): { title: string | undefined; running: string | undefined; line: string | undefined } | undefined {
    if (name !== COMPUTER_TOOL || args.try_again === true || request.offer || request.saidYes?.kind === 'newJob') return undefined;
    // Said out loud, every start goes to the card, also with no job on record. What refuses a start outright still does (`blockedComputerCall`)
    const card = request.spoken ? !request.readOnly && !request.carriesOn && !request.decline && !request.control && !request.conditionalControl : request.askFirst;
    if (!card) return undefined;
    const title = typeof args.job === 'string' ? args.job.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    const running = request.runningTitle;
    // A job is running: the fixed line the mock shows. With only an ended job on record there is no line of its own (the card asks alone, and the model says in a sentence that nothing started);
    // with no job title either there is nothing to ask about, and the carry-on words, if any, keep their refusal
    if (!title) return undefined;
    const line = running ? stillRunningLine(quotedTitle(running), /\p{Script=Arabic}/u.test(request.askText)) : undefined;
    return { title: title || undefined, running, line };
}

export { NEW_JOB_ASK_NOTE, NEW_JOB_CARD_NOTE, newJobAskSaid };

/** "Start a new job?" as it is said in a call: it names the job the card holds, and what it uses. */
export function newJobQuestion(title: string, runningLine?: string): { en: string; ar: string } {
    const before = runningLine ? `${runningLine} ` : '';
    return {
        en: `${before}I'll start a new job on my computer: ${title}. It uses your computer time. OK?`,
        ar: `${before}سأبدأ مهمة جديدة على الكمبيوتر: ${title}. تستهلك من وقت الكمبيوتر. تمام؟`,
    };
}

/** What ends it: no button tries a job again, and a spoken yes doesn't (mcp/TapOnly.ts). */
export const RETRY_TAP = { en: 'Type “try again” in the chat to start it.', ar: 'اكتب «حاول مرة أخرى» في المحادثة للبدء.' };

export function retryQuestion(title: string): { en: string; ar: string } {
    return {
        en: `I'll try the job “${title}” again on my computer. It uses your computer time. OK?`,
        ar: `سأعيد المحاولة في المهمة «${title}» على الكمبيوتر. تستهلك من وقت الكمبيوتر. تمام؟`,
    };
}

/** Withhold the same known-invalid tools and their speculative progress before arguments arrive. */
export function unavailableForRequest(request: ComputerRequest, name: string, offeredRetry = false): boolean {
    // A negative reply can still answer a waiting question. It never starts work.
    if (request.decline && name !== TELL_JOB_TOOL && name !== COMPUTER_JOBS_TOOL && isComputerTool(name)) return true;
    if (request.conditionalControl && isComputerTool(name)) return name !== COMPUTER_JOBS_TOOL && name !== TELL_JOB_TOOL;
    if (request.offer && isComputerTool(name)) return name !== COMPUTER_JOBS_TOOL && name !== COMPUTER_TOOL;
    if (request.control && isComputerTool(name)) return name !== COMPUTER_JOBS_TOOL && name !== request.control;
    if (name === COMPUTER_TOOL && request.assent && !request.offer && !offeredRetry) return true;
    if (name === 'make_artifact' || name === 'change_artifact') return request.rejected || request.destination || (request.computerOn && request.readOnly && !request.requestedArtifact) || request.decline;
    // A carry-on message is no talk about the job: the tool that passes the person's words to a waiting job (a code, a password) must still work. Only a fresh start is withheld.
    if (request.carriesOn && name === COMPUTER_TOOL) return true;
    return request.readOnly && isComputerTool(name) && name !== COMPUTER_JOBS_TOOL && !interruptTools.includes(name);
}

/** A model's choice of tool is never itself evidence of a request to retry. This also covers the ended-job lookup fallback. */
export function blockedComputerCall(
    request: ComputerRequest, name: string, args: Record<string, unknown>, memory: BotPlayerMemory | undefined
): string | undefined {
    if (name === 'make_artifact' || name === 'change_artifact') {
        if (request.decline || request.rejected) return 'They declined. Do not create or modify an artifact.';
        if (request.computerOn && request.readOnly && !request.requestedArtifact) return READ_ONLY_NOTE;
        if (request.destination) return 'Keep the requested browser destination. An artifact cannot substitute for the requested tab.';
        return;
    }
    if (!isComputerTool(name) || name === COMPUTER_JOBS_TOOL) return;
    if (request.reply && request.reply !== memory?.computerConfirmations) return 'That reply is over. No action was taken.';
    if (request.conditionalControl && name !== TELL_JOB_TOOL) return CONDITIONAL_NOTE;
    if (request.readOnly) return READ_ONLY_NOTE;
    if (request.carriesOn && name === COMPUTER_TOOL) return CARRY_ON_NOTE;
    if (request.offer && name !== COMPUTER_TOOL) return 'They accepted only the offered task.';
    if (request.control && name !== request.control) return 'Only the requested control is allowed.';
    if (request.decline && name !== TELL_JOB_TOOL) return 'They declined. Nothing was started or changed.';
    if (request.spoken && TYPED_ONLY_CONTROLS.includes(name)) return SPOKEN_CONSENT_NOTE;
    if (name !== COMPUTER_TOOL) return;
    if (request.offer) {
        if (args.try_again === true || memory?.computerRetry || acceptedOffer(memory) !== request.offer) return 'This answer cannot authorize that job.';
        return;
    }
    // They said yes out loud to the question about exactly this: the new job (its title is the held one), or trying that job again
    if (request.saidYes?.kind === 'newJob') return args.try_again === true ? 'They said yes to a new job. Carry nothing on.' : undefined;
    if (request.saidYes?.kind === 'retry') return args.try_again === true && memory?.computerRetry?.id === request.saidYes.id ? undefined : 'They said yes only to trying that job again.';
    // A start said out loud is asked on the card (`askBeforeNewJob`); one that got no card (a retry, a call with no title) is not made at all
    if (request.spoken) return SPOKEN_CONSENT_NOTE;
    if (args.try_again === true) {
        if (request.retry) return;
        if (request.assent && memory?.computerRetry && args.pick == null) return;
        if (request.selection && memory?.computerEndedShown?.ids?.length && Number(request.selection) === args.pick) return;
        return 'No retry was requested. Answer from the record only.';
    }
    if (request.assent || request.retry) return 'No new job was requested. Do not turn a retry or an answer into a fresh start.';
}
