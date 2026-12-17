import { asksToTryAgain, finalCommand, mentionsResume, mentionsRetry, plainWords, reportsSomeoneElse, restartsFromScratch, retryCommand, retryDescription, saysGoOn, talksOfCarryingOn, FUTURE_COMPLETION } from './ComputerTryAgain';
import { CANCEL_JOB_TOOL, COMPUTER_JOBS_TOOL, PAUSE_JOB_TOOL, STOP_COMPUTER_TOOL, TELL_JOB_TOOL } from './ComputerControlTools';
import { COMPUTER_TOOL, isComputerTool } from './ComputerTools';
import type { BotPlayerMemory, ConversationMessage } from '../memory/ConversationMemory';

export const CARRY_ON_NOTE = 'They wrote about carrying on but did not ask to try the failed job again. No new computer job was started. Pass their words to a waiting job, answer from the record, ask whether to try it again, or offer to start a new job.';
// The person's own words for “not the old job”: an ORDER for a new job (“start a new job”, “as a new task”, “forget the old one”, ابدأ مهمة جديدة), never a mention of one. “Continue it, not a new job”,
// “No new job, just continue”, “a new job would cost twice” and كمل الحجز مو مهمة جديدة are the opposite of an order, so only these imperative forms count, and not after a refusal.
const NEW_JOB = / (?:(?:start|make|open|create|begin|launch|kick off|set up|do|run|give me) (?:me )?(?:a |an |one more )?(?:new|another) (?:computer )?(?:job|task)|as (?:a |an )?new (?:computer )?(?:job|task)|start (?:a )?new one|forget (?:the|that) old (?:one|job|task)|(?:ابدا|سو|سوي|اعمل|افتح|شغل|ابغي|ابي|اريد) (?:لي )?(?:مهم[ةه]|شغل[ةه]?) (?:جديد[ةه]?|ثاني[ةه])|انسي (?:المهم[ةه] )?القديم[ةه]?) /g;
const REFUSAL = / (?:not|no|never|without|don t|dont|do not|didn t|won t|instead of|rather than|need for|cancel|مو|مش|لا|ما|بدون|غير|بلا) /;

function asksForNewJob(words: string): boolean {
    const text = ' ' + words + ' ';
    for (const found of text.matchAll(NEW_JOB)) {
        const before = text.slice(0, found.index).trim().split(/\s+/).slice(-6).join(' ');
        if (!REFUSAL.test(' ' + before + ' ')) return true;
    }
    return false;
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

const interruptTools: readonly string[] = [STOP_COMPUTER_TOOL, CANCEL_JOB_TOOL, PAUSE_JOB_TOOL];

// “Pause it if the upload is complete” is a condition on the job's end, not an order to pause now. Only that is held back: a condition on how the job is NOW (“Stop it if it is still running”,
// “…if it is charging my card”, “…when you get a chance”) is an order to act now, and the person's courtesy (“if you can”) leaves the order immediate too.
const conditionWord = / (?:if|when|once|after|unless|whenever|اذا|لما|عندما|بعد ما|بعد|لو(?! سمحت)) (?!ما خلص|(?:you can|you could|possible|that s ok|that s okay|that s fine|ممكن|تقدر) ?$)/;
function conditionalInterrupt(text: string): boolean {
    return conditionWord.test(text) && (/ (?:after|بعد ما|بعد) /.test(text) || FUTURE_COMPLETION.test(text));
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

// Only an explicit action with an object overrides a preceding status question.
// An unknown clause, a second question or another request for progress stays a read.
function asksForWork(command: string): boolean {
    if (statusPhrases.some(pattern => pattern.test(' ' + command + ' '))) return false;
    if (/ (?:updates?|status|progress|eta|how far|what happened|how it|what you|the latest|latest news|where we|where you|حالة المهمة|تحديث|التقدم) /.test(' ' + command + ' ')) return false;
    return /^(?:get me|fetch|find|collect|look up|open|start a new job|search|make(?! sure| certain)|research|compare|book|download|check prices|create|build|write|prepare|send|جيب لي|جيبلي|هات|اجمع|افتح|ابحث|دور|قارن|احجز|نزل|اكتب|جهز|ارسل) .+/.test(command);
}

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
        deliveredOffers.set(line, { room, task, at });
    }
}

function acceptedOffer(memory: BotPlayerMemory | undefined): string | undefined {
    const previous = memory?.conversationHistory?.at(-2);
    if (!previous || memory?.conversationHistory.at(-1)?.sender !== 'person' || memory.computerControls?.asks.size) return;
    const offer = deliveredOffers.get(previous);
    if (!offer || offer.room !== memory.dmRoomId) return;
    // The room's queue can hold a yes that was sent while the offer was still being written, and hand it over after the offer went out. Only a yes whose own event time is after the
    // offer's delivery accepts it; when the order cannot be told (no event time), nothing is accepted and the person is asked again
    if (typeof memory.dmEventTs !== 'number' || !Number.isFinite(memory.dmEventTs) || memory.dmEventTs <= offer.at) return;
    // Identical consecutive replies can share one history line. Only a replay of the same DM may reuse its offer.
    if (offer.answeredBy && offer.answeredBy !== memory.dmEventId) return;
    offer.answeredBy = memory.dmEventId;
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

function askedOnly(message: string): boolean {
    const sentences = message.split(/(?<=[.!?؟])\s+|\n+/).map((one) => one.trim()).filter(Boolean);
    return sentences.length > 0 && sentences.every((sentence) => {
        const words = plainWords(sentence).trim().replace(/^(?:(?:and|so|also|ok|okay|hey|hi|please|just(?! checking| wondering)|then|و) )+/, '');
        if (!words) return false;
        const polite = /^(?:(?:can|could|would|will) you|ممكن|تقدر|هل تقدر|هل يمكنك|هل تستطيع)(?: please)? (.*)$/.exec(words);
        const rest = polite ? polite[1]! : words;
        // “Can you plan a trip?” is a request; “Can you tell me whether…?” asks
        if (polite && !INFO_OPENER.test(rest + ' ') && !INFO_CHECK.test(rest + ' ')) return false;
        // “Find out if the payment went through” asks, though find is also a work verb; “See if you can book it” or “Check if the hotel has rooms and book one” orders
        const asksToKnow = INFO_CHECK.test(rest + ' ') && !/ (?:and|then|also) (?:book|buy|order|pay|send|search|find|fetch|get|make|create|write|submit|fill|reserve|download|upload|open|start|احجز|ابحث|دور)/.test(' ' + rest + ' ')
            && !/ (?:if|whether|اذا) (?:you|انت) (?:can|could|are able|تقدر)/.test(' ' + rest + ' ');
        if (asksForWork(rest) && !asksToKnow) return false;
        return asksToKnow || INFO_OPENER.test(rest + ' ') || /[?؟]["”']?$/.test(sentence);
    });
}

export function statusOnly(message: string, command = finalCommand(message)): boolean {
    const words = plainWords(message);
    const ask = words.trim().replace(/^(?:please |just |hey |can you |could you |would you |do you know |let me know |i want to know |i d like to know |i wonder |tell me |check |see |find out |give me |show me |the |an? |لو سمحت )+/, '');
    if (negated.test(words) || / (?:لاتعيد|لاتحاول|لاتكمل) /.test(words)) return true;
    // (Arabic is lowered to its plain letters first, so انسى is انسي here)
    // “…, never mind”: whatever came before is taken back, so nothing is left to start, carry on or stop
    if (/ (?:never mind|forget it|forget that|scratch that|انسي|انسيها|انسها|انساها|بلاش) $/.test(words)) return true;
    if (/^\s*["'“‘«`>]/.test(message) && / (?:retry|try again|start|cancel|stop|pause|resume|كمل|عيدها) /.test(words)) return true;
    if (interrupt(command) || retryCommand(command)) return false;
    // Check the fallback before ordinary work. “Search again” must not silently start from scratch.
    // A mention of trying again, continuing or resuming, in any wording the shared list knows, is never consent to a fresh paid start.
    if (mentionsRetry(words) || mentionsResume(words, command) || saysGoOn(command) || (/[?؟]/.test(message) && saysGoOn(ask)) || restartsFromScratch(command) || retryDescription.test(ask)) return true;
    // Someone else's order, quoted or reported in the person's words, is no order from them.
    if (reportsSomeoneElse(command, words)) return true;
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
    const yes = !fresh && assent.test(words);
    const command = finalCommand(message);
    // Repeating an artifact request may still use the artifact tools. It cannot authorize a paid computer start.
    const readOnly = !fresh && (rejected || statusOnly(message, command));
    const control = !fresh && !readOnly ? interrupt(command) : undefined;
    // “Pause it if the upload is complete”: the person has not said to stop now. No stop, pause or cancel runs on that sentence; the job is read and they are asked.
    const conditionalControl = !fresh && !control && !!interruptVerb(command) && conditionalInterrupt(' ' + command + ' ');
    // A carry-on word anywhere that is not a retry: no computer job starts (a fresh one could pay for the same work twice), but the turn is no read-only talk, so artifacts and chat go on
    // ...unless the person says it is a NEW job (“Start a new job to book a hotel and continue to checkout”): that is the explicit word for a fresh start, and it leaves the old job alone
    const carryWords = !fresh && !readOnly && !control && !retryCommand(command) && talksOfCarryingOn(' ' + words + ' ') && !asksForNewJob(words);
    const offer = yes && computerOn ? acceptedOffer(memory) : undefined;
    return {
        computerOn, control, conditionalControl, offer, requestedArtifact,
        reply: memory?.computerConfirmations,
        readOnly,
        // The words only: whether there is something to carry on is settled once the person's jobs are read (`settleCarryOn`); until then it is assumed, the safe side
        carryWords, carriesOn: carryWords,
        // Only questions: read-only once the person's jobs are read and there is work on record to ask about (`settleCarryOn`)
        askWords: !fresh && !readOnly && !control && !retryCommand(command) && askedOnly(message),
        decline: !fresh && /^(?:no|nope|no thanks|no thank you|no need|not now|لا|لا شكرا|مو الحين)$/.test(words),
        rejected,
        destination: computerOn && !requestedArtifact && browserDestination(' ' + words + ' '),
        retry: !fresh && !readOnly && retryCommand(command),
        assent: yes,
        selection: words.match(/^(?:number |option |رقم )?([0-9٠-٩]+)$/)?.[1]?.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - '٠'.charCodeAt(0))),
    };
}

export type ComputerRequest = ReturnType<typeof computerRequest>;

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
    // A question about the work on record (any job live, ended or named for a retry, or the jobs could not be read) is never a start, a stop or a message to a job; with no job on record it is an ordinary message
    if (request.askWords && (!known || !!state!.retry || state!.jobs!.live.length > 0 || (state!.jobs!.ended ?? []).length > 0)) request.readOnly = true;
    request.carriesOn = request.carryWords && (!known || (state!.on && (!!state!.retry || state!.jobs!.live.length > 0 || unfinished)));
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
    if (name !== COMPUTER_TOOL) return;
    if (request.offer) {
        if (args.try_again === true || memory?.computerRetry || acceptedOffer(memory) !== request.offer) return 'This answer cannot authorize that job.';
        return;
    }
    if (args.try_again === true) {
        if (request.retry) return;
        if (request.assent && memory?.computerRetry && args.pick == null) return;
        if (request.selection && memory?.computerEndedShown?.ids?.length && Number(request.selection) === args.pick) return;
        return 'No retry was requested. Answer from the record only.';
    }
    if (request.assent || request.retry) return 'No new job was requested. Do not turn a retry or an answer into a fresh start.';
}
