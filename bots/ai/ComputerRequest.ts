import { asksToTryAgain, finalCommand, mentionsResume, mentionsRetry, plainWords, reportsSomeoneElse, restartsFromScratch, retryCommand, retryDescription, saysGoOn, heldCondition, STOPPING, CONDITION_START } from './ComputerTryAgain';
import { CANCEL_JOB_TOOL, COMPUTER_JOBS_TOOL, JOB_FIRST_TOOL, PAUSE_JOB_TOOL, RESUME_JOB_TOOL, STOP_COMPUTER_TOOL, TELL_JOB_TOOL } from './ComputerControlTools';
import { COMPUTER_TOOL, isComputerTool } from './ComputerTools';
import type { BotPlayerMemory, ConversationMessage } from '../memory/ConversationMemory';
import { serverNow } from '../utils/chatServerClock';
import { onlyGoAhead } from './ComputerOrderCheck';

// “Thanks”, “please”, “ok”: says nothing about the work, so it never takes a retraction back
const COURTESY = /(?:^| )(?:thanks|thank you|thx|ty|cheers|please|pls|ok|okay|appreciated|much appreciated|a lot|so much|very much|many thanks|لو سمحت|من فضلك|شكرا|شكرا لك|شكرا جزيلا|مشكور|مشكورين|يعطيك العافيه|يعطيك العافية|الله يعطيك العافيه|الله يعطيك العافية|تسلم)(?= |$)/g;
export const CONDITIONAL_NOTE = 'They asked to stop, pause or cancel only if something holds. Nothing was stopped, paused or cancelled. Read the job with computer_jobs, say what it shows, and ask whether to do it now.';
export const READ_ONLY_NOTE =
    'Their message does not ask to stop, pause, cancel or re-order a job, so no job was changed. Read it with computer_jobs if you need to. Everything else they asked for is open to you: answer it, or do it.';
export const UNSEEN_YES_NOTE = 'They sent that before your last message reached them, so it answers nothing in it. Nothing was started or passed on: ask again in one short line.';
export const SYSTEM_TURN_NOTE =
    'This reply answers a line from the system, not a message of theirs: nothing on your computer is started, resumed or told from it, and no file goes to it. Say what you have to say; their next message can ask.';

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

// Only the DM delivery callback can tag an offer. Reconstructed history, tool output and pasted text have no tag.
const deliveredOffers = new WeakMap<ConversationMessage, { room: string; task: string; at: number; answeredBy?: string }>();
/**
 * A line of the Brick's that reached their chat only after they sent the message being answered: they had not seen it. When it arrived is the chat server's own time of it;
 * where that was not read back, the time it was kept (it is kept once it was sent), which is never earlier than the arrival. Both are kept with the line, so they say it still
 * after a restart.
 */
export function unseenByThem(memory: Pick<BotPlayerMemory, 'dmEventTs'> | undefined, line: ConversationMessage | undefined): boolean {
    if (line?.sender !== 'bot' || !Number.isFinite(line.timestamp)) return false;
    const sent = memory?.dmEventTs;
    return typeof sent !== 'number' || !Number.isFinite(sent) || sent <= (line.chatAt ?? serverNow(line.timestamp));
}

/** `at`: when the offer reached the person's chat (see `serverNow`); only a yes sent after it can accept it. */
export function rememberComputerOffer(line: ConversationMessage | undefined, room: string | undefined, at = serverNow()): void {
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
    if (typeof memory.dmEventTs !== 'number' || !Number.isFinite(memory.dmEventTs) || memory.dmEventTs <= (previous.chatAt ?? offer.at)) return;
    // Identical consecutive replies can share one history line. Only a replay of the same DM may reuse its offer.
    if (offer.answeredBy && offer.answeredBy !== memory.dmEventId) return;
    offer.answeredBy = memory.dmEventId;
    return offer.task;
}

/** Their message was sent before the Brick's last line had reached them (the room's queue held it). Their own earlier messages that got no line are passed over. */
export function sentBeforeItArrived(memory: BotPlayerMemory | undefined): boolean {
    const history = memory?.conversationHistory ?? [];
    const answering = history.map((line) => line.sender).lastIndexOf('person');
    return unseenByThem(memory, history.slice(0, Math.max(answering, 0)).filter((line) => line.sender === 'bot').at(-1));
}

/** A message of theirs that only asked about something else: it did not take up a question of the Brick's. A yes, a go-ahead or an order may have. */
function askedElse(message: string): boolean {
    return askedOnly(message) && !onlyGoAhead(message) && !/^ ?(?:yes|yeah|yep|sure|go ahead|do it|نعم|ايوه|اي|تمام|اكيد)(?: |$)/.test(plainWords(message));
}

/**
 * The Brick's line their message answers: its last one, when that had reached them as they sent it. A later line they had not seen (it landed before their message was read) takes nothing away from a question they had:
 * the last line that had reached them is then the one answered when it asked something, past their own messages that only asked about something else. `unseen`: there was a line, and nothing they could have been
 * answering had reached them.
 */
export function answeredLine(memory: BotPlayerMemory | undefined): { line?: ConversationMessage; unseen: boolean } {
    const history = memory?.conversationHistory ?? [];
    const answering = history.map((line) => line.sender).lastIndexOf('person');
    const earlier = history.slice(0, answering < 0 ? history.length : answering);
    const last = earlier.filter((line) => line.sender === 'bot').at(-1);
    if (!last) return { unseen: false };
    if (!unseenByThem(memory, last)) return { line: last, unseen: false };
    let seen: ConversationMessage | undefined;
    for (const line of [...earlier].reverse()) {
        if (line.sender === 'person') {
            if (!askedElse(line.message)) break;
        } else if (!unseenByThem(memory, line)) {
            seen = line;
            break;
        }
    }
    // Only that one: a question behind a later line they had seen may have been settled by it
    const asked = seen && /[?؟]/.test(seen.message) ? seen : undefined;
    return { line: asked, unseen: !asked };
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

/**
 * Take the person's own words before tool rounds, never appended file contents or model arguments.
 * No word of theirs stands between an order and a start (their choice of 23 Dec): whether to start is the model's to judge, from the tool's own description and the jobs' record. What the
 * words still decide is what may STOP, pause or cancel a job, and what a bare question may change.
 */
export function computerRequest(memory: BotPlayerMemory | undefined, fallback = '', computerOn = true) {
    const message = memory?.conversationHistory?.filter((line) => line.sender === 'person').at(-1)?.message ?? fallback;
    const words = plainWords(message).trim();
    const fresh = !!memory?.newJobAsked;
    const rejected = / (?:stop making|why are you making|don t make|dont make|do not make|no more|instead of) (?:an? |any )?artifacts? /.test(' ' + words + ' ');
    const requestedArtifact = /^(?:please )?(?:make|create|build|edit|change|update) (?:an? |the |my )?artifact\b/.test(words);
    const yes = !fresh && assent.test(words);
    const command = finalCommand(message);
    const readOnly = !fresh && (rejected || statusOnly(message, command));
    const control = !fresh && !readOnly ? (interrupt(command) ?? leadingInterrupt(message, command)) : undefined;
    // “Pause it if the upload is complete”: the person has not said to stop now. No stop, pause or cancel runs on that sentence; the job is read and they are asked.
    const conditionalControl = !fresh && !control && !!interruptVerb(command) && conditionalInterrupt(' ' + command + ' ');
    const offer = yes && computerOn ? acceptedOffer(memory) : undefined;
    return {
        computerOn, control, conditionalControl, offer, requestedArtifact,
        // The newest line is the system's (an approved card's outcome, which carries what a tool answered): nothing on the computer is set going from it
        systemTurn: !!memory?.dmSystemTurn,
        reply: memory?.computerConfirmations,
        readOnly,
        // Only questions: read-only once the person's jobs are read and there is work on record to ask about (`settleQuestion`)
        askWords: !fresh && !readOnly && !control && !retryCommand(command) && askedOnly(message),
        askText: ' ' + words + ' ',
        decline: !fresh && /^(?:no|nope|no thanks|no thank you|no need|not now|لا|لا شكرا|مو الحين)$/.test(words),
        rejected,
        destination: computerOn && !requestedArtifact && browserDestination(' ' + words + ' '),
        retry: !fresh && !readOnly && retryCommand(command),
        assent: yes,
        // A yes that cannot be an answer to the line before it, so it starts and tells nothing
        unseenYes: yes && !offer && answeredLine(memory).unseen,
    };
}

export type ComputerRequest = ReturnType<typeof computerRequest>;

// Words that make a question one about the work on record: the job itself, or how it went (“Did…”, “Booked?”, “Any luck?”, “Done yet?”, “Is my reservation confirmed?”, تمت العملية؟)
const RESEARCH_OPENER = /^ (?:what|which|who|whose|where|how much|how many|how do|how can|how to|is there|are there|can i|do you know|why|when) /;
const ABOUT_RECORD = / (?:coming along|sorted|reserved|placed|secured|set|good|ok|okay|got|how s|it|its|it s|they|them|that|the (?:job|task|booking|report|search|upload|download|file|files|result|results|order|payment|computer|attempt|hotel|flight)|my (?:job|task|booking|report|search)|arranged|handled|squared away|taken care of|my stay|stay at|check in|booking|bookings|reservation|reservations|purchase|payment|tickets?|report|reports|job|jobs|search|results?|did|does|was|were|has|have|had|went through|done|yet|finished|booked|confirmed|made|submitted|arrived|ready|anything|success|successful|luck|joy|well|shall i|صار|بموضوع|طلبته|طلبت|عندي غرفة|locked in|staying|what about|الحجز|التقرير|المهمة|الشغل|البحث|تم|تمت|انحجز|انحجزت|حجزت|قدرت|خلصت|خلص|العملية|العمليه|الوضع|تمام|محجوز|محجوزه|محجوزة|وصل|وصلت|ضبطت|جاهزة|جاهزه|جاهز)(?: |$)/;

/** A message that only asks is read-only once there is work on record for it to be asking about. */
export function settleQuestion(
    request: ComputerRequest,
    state: { read?: boolean; retry?: unknown; jobs?: { live: readonly unknown[]; ended?: readonly unknown[] } | null } | undefined
): void {
    const known = state?.read === true && state.jobs != null;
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
}

/** Withhold the same known-invalid tools and their speculative progress before arguments arrive. */
export function unavailableForRequest(request: ComputerRequest, name: string): boolean {
    if (request.systemTurn && isComputerTool(name)) return name !== COMPUTER_JOBS_TOOL;
    // A negative reply can still answer a waiting question. It never starts work.
    if (request.decline && name !== TELL_JOB_TOOL && name !== COMPUTER_JOBS_TOOL && isComputerTool(name)) return true;
    if (request.conditionalControl && isComputerTool(name)) return name !== COMPUTER_JOBS_TOOL && name !== TELL_JOB_TOOL;
    if (request.offer && isComputerTool(name)) return name !== COMPUTER_JOBS_TOOL && name !== COMPUTER_TOOL;
    if (request.control && isComputerTool(name)) return name !== COMPUTER_JOBS_TOOL && name !== request.control;
    // Making a page is held only by their own plain words against it (“no”, “stop making artifacts”) or by a browser tab they named instead: never by a word check on whether they asked a question
    if (name === 'make_artifact' || name === 'change_artifact') return request.rejected || request.destination || request.decline;
    // A question never hides the start or the message to a job: the model judges those. The other controls that set a job going again stay out of a question
    return request.readOnly && isComputerTool(name) && name !== COMPUTER_TOOL && name !== TELL_JOB_TOOL && name !== COMPUTER_JOBS_TOOL && !interruptTools.includes(name);
}

/** A call the person's message does not allow. */
export function blockedComputerCall(
    request: ComputerRequest, name: string, args: Record<string, unknown>, memory: BotPlayerMemory | undefined
): string | undefined {
    if (name === 'make_artifact' || name === 'change_artifact') {
        if (request.decline || request.rejected) return 'They declined. Do not create or modify an artifact.';
        if (request.destination) return 'Keep the requested browser destination. An artifact cannot substitute for the requested tab.';
        return;
    }
    if (!isComputerTool(name) || name === COMPUTER_JOBS_TOOL) return;
    if (request.reply && request.reply !== memory?.computerConfirmations) return 'That reply is over. No action was taken.';
    if (request.systemTurn) return SYSTEM_TURN_NOTE;
    if (request.unseenYes && [COMPUTER_TOOL, TELL_JOB_TOOL, RESUME_JOB_TOOL, JOB_FIRST_TOOL].includes(name)) return UNSEEN_YES_NOTE;
    if (request.conditionalControl && name !== TELL_JOB_TOOL) return CONDITIONAL_NOTE;
    if (request.readOnly && name !== COMPUTER_TOOL && name !== TELL_JOB_TOOL) return READ_ONLY_NOTE;
    if (request.offer && name !== COMPUTER_TOOL) return 'They accepted only the offered task.';
    if (request.control && name !== request.control) return 'Only the requested control is allowed.';
    if (request.decline && name !== TELL_JOB_TOOL) return 'They declined. Nothing was started or changed.';
    if (name === COMPUTER_TOOL && request.offer && (args.try_again === true || memory?.computerRetry || acceptedOffer(memory) !== request.offer)) return 'This answer cannot authorize that job.';
    return;
}
