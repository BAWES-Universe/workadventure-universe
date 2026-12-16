import { asksToTryAgain, plainWords } from './ComputerTryAgain';
import { COMPUTER_JOBS_TOOL, TELL_JOB_TOOL } from './ComputerControlTools';
import { COMPUTER_TOOL, isComputerTool } from './ComputerTools';
import type { BotPlayerMemory } from '../memory/ConversationMemory';

export const READ_ONLY_NOTE =
    'This is a question about existing work. Use computer_jobs and the current job record only. Do not start, retry, change jobs, pass on a message or make a substitute artifact.';

// These forms ask for evidence. They are not permission to change the job, even
// when they quote a command. Match the person's words, never file or tool text.
const statusPhrases = [
    / (?:where are we|where are you|where did it stop|where did you stop|how far|how much longer|how long|are we there yet) /,
    / (?:what happened|what went wrong|what stopped|what failed|what did you|what are you doing|what s happening|what s going on) /,
    / (?:any news|any updates?|any progress|update me|what s going on|whats going on|still running|still working|still going|still waiting|status update) /,
    / (?:وين وصلنا|وين وصلت|وين وصل|شنو صار|شلون الوضع|شنو الوضع|شصار|وش صار|ايش صار|ما الذي حدث|ما حالة|حالة المهمة) /,
    / (?:هل انتهيت|هل خلص|خلصت|ليش وقف|ليش فشل|كم باقي|في جديد|في تحديث|بعدك شغال|وين الشغل|ما اخر المستجدات) /,
];
const observation = /^(?:how (?:is|s|are|did|was)|where (?:is|s)|what (?:is|s|was|does)|did|have|has|is|are|was|when|why|which|هل|متي|ليش|لماذا|كيف|وين) /;
const shortStatus = /^(?:(?:give|show|tell|send) me (?:an? |the )?)?(?:(?:current|job|computer|render|queue|quick) )?(?:updates?|status|progress|eta|done|finished|ready|why|what s new|what is new|تحديث|خلص|ها)(?: please| (?:on|for|of) .+)?$/;
const negated = / (?:don t|dont|do not|never|without|didn t ask you to|stop trying to|لا|بدون|ما ابي) (?:please |just )?(?:try|retry|re try|run|start|continue|resume|restart|cancel|pause|stop|do|تعيد|تكمل|تحاول|تبدا|تشغل|المحاولة) /;
const assent = /^(?:yes|yeah|yep|sure|ok|okay|نعم|اي|ايه|ايوه|تمام)(?: please| لو سمحت)?$/;

export function statusOnly(message: string): boolean {
    const words = plainWords(message);
    const ask = words.trim().replace(/^(?:please |just |hey |can you |could you |would you |tell me |check |give me |show me |the |an? |لو سمحت )+/, '');
    if (negated.test(words) || / (?:لاتعيد|لاتحاول|لاتكمل) /.test(words)) return true;
    if (/^\s*["'“‘«`>]/.test(message) && / (?:retry|try again|start|cancel|stop|pause|resume|كمل|عيدها) /.test(words)) return true;
    if (statusPhrases.some(pattern => pattern.test(words)) || shortStatus.test(ask)) return true;
    if (observation.test(ask) && / (?:retry|try again|start|finish|stop|cancel|done|ready|take|taking|wait|fail|failed|went|found|job|computer|render|queue|progress|status|result|results|work|worked|working|going|running|doing|left|يوصل|تخلص|انتهت) /.test(words)) return true;
    return /^(?:why |did it |is it |are you |have you |has it |how s it |how is it |what s the latest|when will it )/.test(ask);
}

/** Take the person's own words before tool rounds, never appended file contents or model arguments. */
export function computerRequest(memory: BotPlayerMemory | undefined, fallback = '') {
    const message = memory?.conversationHistory?.filter((line) => line.sender === 'person').at(-1)?.message ?? fallback;
    const words = plainWords(message).trim();
    const fresh = !!memory?.newJobAsked;
    const browser = / (?:browser|tab|watch|screen|متصفح|المتصفح|التبويب|الشاشة) /.test(' ' + words + ' ');
    const rejected = / (?:stop making|why are you making|don t make|dont make|do not make|no more|instead of) (?:an? |any )?artifacts? /.test(' ' + words + ' ');
    const requestedArtifact = /^(?:please )?(?:make|create|build|edit|change|update) (?:an? |the |my )?artifact\b/.test(words);
    const destination = browser && / (?:show|display|open|put|load|see|render|update|in|on|افتح|اعرض|ورني|في) /.test(' ' + words + ' ');
    return {
        reply: memory?.computerConfirmations,
        readOnly: !fresh && !requestedArtifact && statusOnly(message),
        decline: !fresh && /^(?:no|nope|no thanks|no thank you|no need|not now|لا|لا شكرا|مو الحين)$/.test(words),
        destination: rejected || (destination && !requestedArtifact),
        retry: !fresh && asksToTryAgain(message),
        assent: !fresh && assent.test(words),
        selection: words.match(/^(?:number |option |رقم )?([0-9٠-٩]+)$/)?.[1]?.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - '٠'.charCodeAt(0))),
    };
}

export type ComputerRequest = ReturnType<typeof computerRequest>;

/** Withhold the same known-invalid tools and their speculative progress before arguments arrive. */
export function unavailableForRequest(request: ComputerRequest, name: string, offeredRetry = false): boolean {
    // A negative reply can still answer a waiting question. It never starts work.
    if (request.decline && name !== TELL_JOB_TOOL && name !== COMPUTER_JOBS_TOOL && isComputerTool(name)) return true;
    if (name === COMPUTER_TOOL && request.assent && !offeredRetry) return true;
    if (name === 'make_artifact' || name === 'change_artifact') return request.destination || request.readOnly || request.decline;
    return request.readOnly && isComputerTool(name) && name !== COMPUTER_JOBS_TOOL;
}

/** A model's choice of tool is never itself evidence of a request to retry. This also covers the ended-job lookup fallback. */
export function blockedComputerCall(
    request: ComputerRequest, name: string, args: Record<string, unknown>, memory: BotPlayerMemory | undefined
): string | undefined {
    if (name === 'make_artifact' || name === 'change_artifact') {
        if (request.decline) return 'They declined. Do not create or modify an artifact.';
        if (request.readOnly) return READ_ONLY_NOTE;
        if (request.destination) return 'Keep the requested browser destination. An artifact cannot substitute for the requested tab.';
        return;
    }
    if (!isComputerTool(name) || name === COMPUTER_JOBS_TOOL) return;
    if (request.reply && request.reply !== memory?.computerConfirmations) return 'That reply is over. No action was taken.';
    if (request.readOnly) return READ_ONLY_NOTE;
    if (request.decline && name !== TELL_JOB_TOOL) return 'They declined. Nothing was started or changed.';
    if (name !== COMPUTER_TOOL) return;
    if (args.try_again === true) {
        if (request.retry) return;
        if (request.assent && memory?.computerRetry && args.pick == null) return;
        if (request.selection && memory?.computerEndedShown?.ids?.length && Number(request.selection) === args.pick) return;
        return 'No retry was requested. Answer from the record only.';
    }
    if (request.assent || request.retry) return 'No new job was requested. Do not turn a retry or an answer into a fresh start.';
}
