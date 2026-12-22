/**
 * "Try again" carries on (piece 8 of the computer controls). After a computer job that failed (ours, or the agent's own: Orbit's `agent`) or that we ended (`error`, `pool`, `unanswered`, `allowance`, `rule`), the person's
 * "try again" is a NEW job that carries on in the old job's conversation on the computer, so the agent knows what it already did instead of starting from zero. After the person's own Stop or
 * Cancel, a finished job, or a computer turned off or deleted, it is a fresh job, as before.
 *
 * Orbit decides which job that is, on every ask, from its own record (`retry` on the computer look, and again at the start). The game asks for it ONLY when the person's words ask to try again or
 * carry on (`asksToTryAgain`), or when this is the person's first message after Brick told them how that job ended (its report asks "Want me to try again?", and a plain "yes" answers it). Then
 * Brick is told, for this turn only, which job "try again" would carry on (`tryAgainNote`), and `use_computer` with `try_again: true` names it to Orbit. Nothing here is a setting: it is on for
 * every person with a computer.
 */

/** The job "try again" would carry on, as Orbit names it (GET computer-jobs?retry=1). */
export interface RetryJob {
    id: string;
    title: string;
    /** How it ended, in Orbit's words. */
    how: string;
    /** When Brick told the person how it ended (ms), or null while it has not. */
    toldAt: number | null;
}

/** Orbit's `retry`, kept only when it has what a hint needs. */
export function retryJobOf(raw: unknown): RetryJob | null {
    if (typeof raw !== 'object' || raw === null) return null;
    const value = raw as { id?: unknown; title?: unknown; how?: unknown; toldAt?: unknown };
    if (typeof value.id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value.id) || typeof value.title !== 'string' || !value.title.trim() || typeof value.how !== 'string') return null;
    const told = typeof value.toldAt === 'string' ? Date.parse(value.toldAt) : NaN;
    return { id: value.id, title: value.title.trim().slice(0, 200), how: value.how, toldAt: Number.isFinite(told) ? told : null };
}

/**
 * The words that ask to try a job again or carry on with it, in the languages Brick's owners write in most (English and Arabic, Gulf and standard). Matched on whole words after the text is
 * lowered and its punctuation and Arabic marks are taken out. A list here, not a model's guess: the model decides only whether the person means THAT job.
 */
const TRY_AGAIN_PHRASES: readonly string[] = [
    // English
    'try again',
    'try it again',
    'try that again',
    'try once more',
    'retry',
    're try',
    'redo it',
    'do it again',
    'again please',
    'please again',
    'pick up where',
    'where you left off',
    'where it stopped',
    // Arabic (standard and Gulf)
    'حاول مرة ثانية',
    'حاول مرة اخرى',
    'حاول مره ثانيه',
    'حاول مره اخرى',
    'حاول مرة ثانيه',
    'حاول ثاني',
    'جرب مرة ثانية',
    'جرب مرة اخرى',
    'جرب مره ثانيه',
    'جرب مره اخرى',
    'جرب ثاني',
    'عيدها',
    'اعدها',
    'مرة ثانية',
    'مره ثانيه',
    'مرة اخرى',
    'مره اخرى',
    'كمل من وين وقفت',
    'كمل الشغل',
];

/**
 * Words that carry a job on ONLY when they stand alone ("continue", "carry on it", "كمل"). With an object they name new work ("continue the story", "كمل القصة"), so they never ask for a
 * retry. They also appear in questions and in "later" talk, where they are no request at all (`mentionsResume`). "go on" is not a retry either: it only says "keep talking".
 */
const BARE_PHRASES: readonly string[] = [
    'carry on', 'continue', 'keep going', 'resume', 'finish it', 'finish the job', 'pick it up', 'كمل', 'كملها', 'اكمل', 'اكملها', 'استمر',
    'proceed', 'complete it', 'تابع', 'تابعها', 'خلصها',
    'let s carry on', 'let s continue', 'let s keep going', 'let s resume', 'let us carry on', 'let us continue', 'let us keep going', 'let us resume',
    'خلنا نكمل', 'خل نكمل', 'يلا نكمل', 'نكمل',
    'keep it running', 'keep it going', 'keep running',
    // “it” names the job: “try it”, “جربها” carry the failed attempt on. Without it, “try” and “حاول” name no job at all (`saysGoOn`)
    'try it', 'try that', 'try this', 'جربها', 'حاولها',
];
const BARE_FILLER = [
    'it', 'that', 'this', 'the job', 'the task', 'the work', 'with it', 'with that', 'with the job', 'with the task', 'مع الشغل', 'مع المهمة', 'from there', 'from where you left off', 'from where it stopped',
    'where you left off', 'where it stopped', 'now', 'please', 'again', 'الحين', 'الان', 'معها', 'معاه', 'الشغل', 'المهمة', 'من وين وقفت', 'لو سمحت', 'من فضلك',
];
const escape = (text: string) => plainWords(text).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bareRequest = new RegExp(`^(?:${BARE_PHRASES.map(escape).join('|')})(?: (?:${BARE_FILLER.map(escape).join('|')}))*$`, 'u');

/** Lowered, Arabic marks and letter forms made one (أ إ آ to ا, ة kept, ى to ي), punctuation to spaces, single spaces. */
export function plainWords(text: string): string {
    return ` ${text
        .toLowerCase()
        .replace(/[ً-ٰٟـ]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ى/g, 'ي')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()} `;
}

// These are whole requests. In particular, “redo” alone can refer to the previous job,
// but “redo the layout” does not identify that job.
const repeatRequests = new Set([
    'run it again', 'run that again', 'run the job again', 'start it again', 'start the job again',
    'restart the job', 'restart it', 'do the same job again', 'do that again', 'redo', 'one more time',
    'one more try', 'another try', 'another go', 'have another go', 'give it another go',
    'give it another try', 'give it another shot', 'have another shot',
    'start again', 'run again', 'start it over', 'do it over',
    'اعد المحاولة', 'عيد المحاولة', 'جربها مرة ثانية', 'جربها مرة اخرى',
    'المحاولة مرة ثانية', 'المحاولة مرة اخرى',
].map(phrase => plainWords(phrase).trim()));

const PLAIN_PHRASES = TRY_AGAIN_PHRASES.map((phrase) => plainWords(phrase));

/** Words about repeating work are weaker evidence than a command. Never default them to a new paid task.
 * Match whole phrases so a new request like “go to the site” or “take a screen shot” is unaffected. */
export function mentionsRetry(words: string): boolean {
    return / (?:retry|re try|again|once more|one more (?:time|try|go|shot)|another (?:try|shot|go|attempt)|re ?do|re ?start|re ?run|do it over) /.test(words)
        // Only the forms that name “it” or the attempt. A bare عيد is the holiday and a bare اعد is “prepare” (“احجز رحلة عيد الاضحى”, “اعد لي تقرير”).
        || / (?:[وتيابن]{0,2}عيد(?:ها|وها)|[وتيابن]{0,2}اعد(?:ها|وها)|عدتها|اعدتها|[وتيابن]{0,2}شغل(?:ت)?ها|المحاول[ةه]|مر[هة] (?:ثاني[هة]|اخري)|(?:جرب|حاول) (?:ثاني|تاني)) /.test(words)
        || PLAIN_PHRASES.some((phrase) => words.includes(phrase));
}

// A question, a time that is not now, a quote of someone else or an alternative is never an order. The same word ("continue", "resume", "كمل")
// that carries a job on when it stands alone only talks about it here, and must not start a fresh paid job either.
// ONE list of the words that mean “carry on with the job”, read the same way everywhere below: a word, an Arabic stem with the letters Gulf writers attach to it (و “and”, ف, then ب ي ت ن ا),
// and the fillers that may follow it. A new spelling goes here, once.
const CONTINUE_EN = 'carry on|continue|keep going|go on|proceed|complete it|finish it|finish the job|pick it up|keep it (?:running|going)|keep running';
const arabicContinue = '[وف]?[بيتنا]{0,2}(?:كمل|اكمل|استمر|تابع|خلصها|خلصه)\\p{Script=Arabic}*';
const arabicResume = new RegExp(` ${arabicContinue} `, 'u');
const resumeWords = new RegExp(` (?:${CONTINUE_EN}|resume) `);
// Words that END on a resume word (“Should it continue?”, “تمام كمل”, “Keep it running”, “You can resume”, “Fill in the password and resume”, “اكتب الرمز وكمل”) only talk about carrying a job on, whatever
// stands in front of them: such a command that is not a retry (`retryCommand`) is never consent to a fresh paid job. “Can you continue the story?” goes on to name new work and does not end there.
// “resume” counts only after a word that makes it a verb: “Upload resume” is a document.
const endsOnResume = new RegExp(
    `(?: (?:${CONTINUE_EN})| (?:to|please|just|you|can|will|should|could|must|us|then|and) resume| ${arabicContinue})(?: (?:${BARE_FILLER.map(escape).join('|')}))* $`,
    'u'
);
// A carry-on word ANYWHERE in the person's words, with something after it (“Fill in the password and finish the booking”, “كمل الحجز”, “وكمل شكرا”): the person may be carrying the job that
// is stuck on, and a fresh start would pay for the same work twice. It starts nothing (see `carriesOn` in ComputerRequest), but it is no talk about the job either, so the turn is not read-only
// and “Continue the story” still gets an ordinary reply. “go on”, “pick it up” and a carry-on bag are left out: they are everyday words.
/** “خلص الحجز”, “تمم الحجز”, “انهي الحجز”, “خلصي الحجز”: a finish word with an object. The attached form “وخلص” (“اكتب الرمز وخلص”) is the same word; a bare, detached “خلص” stays work. */
const arabicFinishObject = / [وف]?(?:خلص|خلصي|تمم|انهي|انه) ال\p{Script=Arabic}+ | [وف]خلص(?:ها|ه)? | [وف]?(?:سو|سوي|اعمل) الباقي /u;
// The things a stuck job is: finishing one of them is carrying the job on (“finish booking”, “wrap up the payment”, “get the booking done”).
const JOB_NOUN = '(?:booking|payment|order|purchase|checkout|task|job|process|form|registration|reservation|transaction|sign.?up|application|survey|login|search|subscription search)';
const THE = '(?:(?:the|this|that|my|your|our) )?';
const anywhereEn = new RegExp(
    ` (?:carry on(?! (?:luggage|bags?|baggage|suitcases?|allowance|only|sizes?|items?|fees?|rules?|cabin) )|continue|keep going|proceed|complete it|finish it|finish the job|finish what (?:you|i|we) started|(?:do|finish|complete) the rest|(?:finish|complete|finalize|finalise|wrap up) ${THE}${JOB_NOUN}|get (?:the|this|that|my|your|our) ${JOB_NOUN} done|keep (?:the|this|that|my|your|our) ${JOB_NOUN} going|carry (?:the|this|that|my|your|our) ${JOB_NOUN} on|(?:go on|go ahead|get on) with ${THE}${JOB_NOUN}|keep it (?:running|going)|keep running|(?:to|please|just|you|can|will|should|could|must|us|then) resume) `
);
/** Whether any carry-on word stands anywhere in the person's words (`words` plain; a “resume” that is a document is not one). A message may BEGIN on “resume” (“Resume the booking”). */
export function talksOfCarryingOn(words: string): boolean {
    const text = words.replace(/ (?:a|an|my|your|the|his|her|our|their|new|updated|this|that|cv) resume /g, ' ');
    return anywhereEn.test(text) || arabicResume.test(text) || arabicFinishObject.test(text) || /^ resume /.test(text) || endsOnResume.test(text);
}

const laterWords = / (?:later|tomorrow|tonight|next (?:week|time|month)|this (?:evening|weekend)|after i|when i|بعدين|بكرة|باجر|لاحقا|الليلة|بعد شوي) /;
const questionStart = /^ (?:should (?:i|we|it)|shall (?:i|we)|do (?:you|we|i)|does it|will it|would (?:you like|it)|could it|is it going to|are you going to|want me|can i|may i|هل|ليش|لماذا|وين|ايش|شنو|راح) /;
const startWords = / (?:start|begin|launch|run|open|kick off) (?:an? |another |the )?(?:new |fresh |another )?(?:computer )?(?:job|task) /;
// Someone else's order: “he said …”, “my boss told me to …”, “قال …”. The first form opens the person's text; the second, any report of a command anywhere in it (“this is from my manager: he said stop it”).
const speechMarkers = 'said|says|wrote|writes|texted|emailed|messaged|told me|told us|tells me|asked me|قال|قالت|قالوا|يقول|تقول|قالي|قاللي|قالتلي|قالولي|كتب|كتبت|يكتب|طلب مني|طلبت مني';
// The person's own “I said …” is their own order, and a command that only describes someone (“the shop that says open now”, “الفندق اللي قالت عنه امي”) is no report of an order.
const notRelative = '(?:(?!(?:that|which|who|اللي|الذي|التي) )\\S+ )';
const reportedSpeech = new RegExp(
    `^ (?!(?:i|we|انا|نحن) )(?!(?:find|book|search|get|open|احجز|ابحث|افتح|جيب|دور) )(?:${notRelative}{0,3}?(?:${speechMarkers})) `, 'u'
);
const reportedCommand = new RegExp(
    `(?<!(?: i| we| انا| نحن| that| which| who| اللي| الذي| التي)) (?:${speechMarkers}) (?:to |that |لي )?(?:(?:stop|cancel|pause|start|begin|run|retry|try|continue|carry|resume|restart|redo|search|book|find|open|get|go|make|create|finish|keep|send|buy|order) |(?:وقف|الغ|ايقاف|ابدا|شغل|عيد|اعد|كمل|اكمل|استمر|حاول|جرب|ابحث|احجز|افتح|جيب|دور|ارسل)\\S* )`,
    'u'
);

/** Whether a person's own words only TALK about carrying on, resuming or starting a job. Never consent to start or continue one. */
export function mentionsResume(words: string, command: string): boolean {
    // “my resume” is a document. A job word needs no object to mean “go on”, only a noun after “a/my/the” does.
    const text = words.replace(/ (?:a|an|my|your|the|his|her|our|their|new|updated|this|that|cv) resume /g, ' ');
    if (questionStart.test(words) && startWords.test(text)) return true;
    const about = resumeWords.test(text) || arabicResume.test(text);
    if (!about) return false;
    return laterWords.test(text) || questionStart.test(words) || reportedSpeech.test(words) || / (?:or|او) /.test(text);
}

/**
 * A command too vague to name any job: “go on” only says “keep talking”, and a bare “try” or “حاول” says what to do but not to what. It carries nothing on and must not start anything either.
 */
export function saysGoOn(command: string): boolean {
    return /^(?:go on|try|حاول|حاولي|جرب|جربي)(?: (?:please|now|الحين|الان|لو سمحت|من فضلك))*$/.test(command);
}

/** “start over”, “from scratch”, “شغلها من جديد”: a request to begin the work afresh, which the person's own words must name before anything paid starts. */
export function restartsFromScratch(command: string): boolean {
    return /^(?:(?:start|begin|do it|do it all|do everything|run it|go) )?(?:over|all over|over again|from scratch|from the start|from the beginning|afresh|anew)(?: (?:now|please|again))*$/.test(command)
        || /^(?:شغلها|شغل|ابدا|ابدا الشغل|ابدا المهمة|عيدها|اعدها)? ?من (?:جديد|الصفر|البداية|الاول)(?: (?:الحين|الان|لو سمحت))*$/.test(command);
}

/** Someone else's order, quoted or reported. It is neither a command nor consent, whatever it asks for. `words` is the whole text, for a report that comes late in it. */
export function reportsSomeoneElse(command: string, words = ''): boolean {
    return reportedSpeech.test(' ' + command + ' ') || reportedCommand.test(words);
}

export const retryDescription = /^(?:retry|resume|continue) (?:status|button|message|failed|means|did not|was|is|has)(?: |$)/;

// A wish or a permission in front of a command is the command (“I want you to continue”, “You can retry”, “ابيك تكمل”)
const requestPrefix = /^(?:(?:please|can you|could you|would you|will you|go ahead and|i want you to|i need you to|i d like you to|i would like you to|you can|you may|you should|you could|لو سمحت|ممكن|تقدر|هل يمكنك|هل تستطيع|هل تقدر|ابيك|ابغاك|ابغيك|ودي|اريدك|ابي منك) )+/;
const courtesy = /(?: please| لو سمحت| من فضلك)$/;
// Only a statement of repair or sign-in can follow an earlier retry. An alternative, a condition
// or another question must never count as consent to that earlier action.
const explanations = [
    /^(?:(?:it s|it is|that s|the problem is|the issue is) )?(?:now )?fixed(?: now)?$/,
    /^i (?:just )?(?:signed in|logged in|fixed (?:it|the password|the problem)|am signed in|changed (?:the|my) password)(?: now)?$/,
    /^(?:(?:صلحت|حليت) (?:المشكلة|المشكله|كلمة المرور)|دخلت|سجلت الدخول|انحلت المشكلة)(?: الحين| الان)?$/,
];

/**
 * A condition on the job that has not happened yet (“if the upload is complete”, “when it finishes”, “after this step”, “when it reaches checkout”, “if it asks for my card”): what a stop, pause or
 * cancel is held back for. A condition on how the job is NOW (“if it is still running”, “if it hasn't finished”, “if it is almost done”, “if it is charging my card”) acts at once, and so does a REASON
 * for the order (“because if it finishes I lose money”).
 */
const FUTURE_COMPLETION = / (?:complete|completed|completes|done|finish|finishes|finished|uploaded|uploading|upload|upload is|ready|ends|ended|this step|that step|the next step|خلص|تخلص|يخلص|خلصت|اكتمل|يكتمل|تكتمل|انتهي|ينتهي|تنتهي|جاهز|جاهزه) /;
const FUTURE_EVENT = / (?:reach|reaches|reached|get to|gets to|got to|goes through|go through|went through|finds|found|nothing is found|asks for|ask for|asked for|price goes|is over|goes over|over \d+|as soon as|checkout|payment page|books|picks|chooses|selects|enters|submits|clicks|توصل|توصل|وصلت|لقت|تلقي|يلقي|لقي|صفحة الدفع|يطلب|تطلب|طلبت) /;
// Negated or present-tense uses of a completion word say how the job is now, not when it ends
const NOT_COMPLETION = / (?:(?:hasn t|hasnt|haven t|isn t|aren t|wasn t|not|never|no|ما|مو|مش|لسا ما|لسا)(?: \S+){0,2} (?:finished|finish|done|complete|completed|ready|خلصت|خلص|تخلص|جاهز|جاهزه|اكتمل)|almost (?:done|finished|complete|ready)|nearly (?:done|finished|complete|ready)|ready to \S+|done anything|done reading|done with this|done enough|(?:you|i) (?:read|see|finish reading) this|after you read(?: this)?) /g;
const REASON_WORDS = / (?:because|since|cause|otherwise|عشان|علشان|لان|لانه|لانها|لاني) /;
const CONSEQUENCE = / (?:i lose|i ll lose|i will lose|i ll be charged|i will be charged|i get charged|it will charge|it ll charge|will charge me|charge me|charges me|charged me|lose money|losing money|خسر|بخسر|بتدفع|راح تدفع|بيخصم|بتخصم|تخصم|بدفع|راح ادفع|can t cancel|can t undo|cannot cancel|cannot undo|can t get it back|i m in trouble|too late|مقدر الغي|ما اقدر الغي|فات الاوان) /;
const CONDITION_WORD = / (?:if|when|once|after|as soon as|whenever|اذا|لما|عندما|بعد ما|بعد|لو(?! سمحت)) (?!ما خلص|(?:you can|you could|possible|that s ok|that s okay|that s fine|ممكن|تقدر) ?$)/;
// A deadline on the job (“in 10 minutes”, “at 6pm”, “by tonight”, “after an hour”, بعد ساعة, “if it isn't done by 6pm”): the stop is for a later time, whether or not an “if” stands in front of it
const TIME_UNIT = '(?:minutes?|mins?|seconds?|secs?|hours?|hrs?|دقايق|دقائق|دقيقه|دقيقة|ثواني|ثانيه|ثانية|ساعه|ساعة|ساعات|ساعتين)';
const DEADLINE = new RegExp(
    ` (?:in|within|by|after|before|بعد|خلال) (?:\\d+ |an? |one |two |three |a few |few )?${TIME_UNIT}(?: |$)`
    + `| (?:at|by|before|around) \\d{1,2}(?: ?(?:am|pm))?(?: |$)`
    // “until tomorrow”, “till 6pm”, لين بكرة: a pause or a stop for a while, from now: it acts now
    + `| (?<!(?:until|till|لين|حتي) )(?:tonight|tomorrow|this evening|this afternoon|later today|الليله|الليلة|بكره|بكرة|باجر|الليل) `,
);
/** Is this stop, pause or cancel held back for a condition on the job's future (never for a reason or for how it is now)? `text` is plain words padded with spaces. */
export function heldCondition(text: string): boolean {
    // Their own plan for when the job gets there (“…checkout I want to check the price first”, “…the search I'll pick myself”, لما توصل للدفع عشان ادخل البطاقة) is part of the condition, not a reason to stop now
    const purposeful = PURPOSE.test(text);
    if ((REASON_WORDS.test(text) && !purposeful) || CONSEQUENCE.test(text)) return false;
    if (DEADLINE.test(text)) return true;
    const condition = CONDITION_WORD.exec(text);
    if (!condition) return false;
    // What stands after the condition word, with the negated or present uses of a completion word taken out
    const body = text.slice(condition.index + condition[0].length - 1).replace(NOT_COMPLETION, ' ');
    const event = [FUTURE_COMPLETION.exec(body), FUTURE_EVENT.exec(body)].filter((found): found is RegExpExecArray => found !== null).sort((one, other) => one.index - other.index)[0];
    if (!event) return false;
    // A condition holds the stop unless it is followed by a NEW clause with a subject and a verb of its own (“if it books the room I'm stuck with it”, “once it books there's no refund”): that is the reason for the
    // order, and the order acts now. Objects, places, courtesy words and a second order (“…reaches checkout and wait for me”, “…the payment page for the hotel”, “…please”, “…so I can check the files”) are not
    const rest = ' ' + body.slice(event.index + event[0].length) + ' ';
    return PURPOSE.test(rest) || !NEW_CLAUSE.test(rest);
}
// What the person means to do themselves once the job gets there: a purpose, not a reason to stop now
const PURPOSE = / (?:(?:i|we) (?:want to|need to|have to|would like to|d like to|wanna|gotta|must|(?:ll|will|can) (?:pick|take|check|review|do|choose|enter|fill|add|look|see|handle|finish|decide|type|sign|log|approve|confirm))|that s where (?:i|we)|عشان (?:ادخل|اراجع|اختار|اشوف|اتحقق|اكتب|اوافق|املا)|علشان (?:ادخل|اراجع|اختار|اشوف|اتحقق|اكتب|اوافق|املا)) /;
// A clause of its own after the event: a subject then a verb, not led by a word that makes it part of the condition (so I can, before I get back, and I will, until I ...)
const NEW_CLAUSE = /(?<! (?:so|before|until|till|while|after|and|then|that|when|if|once|because|since|unless|as|in case|so that))(?: (?:i|we|you|they) (?:m|ll|ve|d|am|are|will|would|have|had|can|cannot|can t|couldn t|won t|don t|didn t|get|got|lose|need|needed|want|end|think|know)| (?:there s|there is|there are|it ll|it will|it would|it s|it is|that ll|that s|that will|ما في|ما راح|راح|مقدر|ما اقدر|بتاخذ|بيخصم|بتخصم|بتدفع|بيدفع)) /;
// The words that open a stop, pause or cancel; the clause after one that only gives its reason or a condition (“Stop! If it pays I lose money”, “Stop it, after all it is the wrong hotel”)
export const STOPPING = /^(?:stop|pause|cancel|hold|[ات]?وقف(?:ه|ها)?|ايقاف|الغ|[ات]لغي?(?:ها|ه)?|علقها|علق)(?: |$)/;
const REASON_START = /^(?:because|since|cause|otherwise|or else|after all|as it|as they|لان|لانه|لانها|لاني|عشان|علشان)(?: |$)/;
export const CONDITION_START = /^(?:if|when|once|after|whenever|اذا|لو|لما|عندما|بعد)(?: |$)/;
const NEGATION_WORDS = / (?:not|don t|dont|never|without|لا|بدون|ما ابي|ممكن ما|لاتعيد|لاتحاول|لاتكمل) /;

export function retryCommand(said: string): boolean {
    if (retryDescription.test(said)) return false;
    const request = said.replace(courtesy, '').replace(/مره (ثاني[هة]|اخري)$/, 'مرة $1').replace(/مرة ثانيه$/, 'مرة ثانية');
    if (repeatRequests.has(request)) return true;
    // “continue”, “resume” and “كمل” carry a job on only when nothing follows them. “Continue the story” is new work, not a retry.
    return PLAIN_PHRASES.some((phrase) => (' ' + said + ' ').startsWith(phrase)) || bareRequest.test(said) || /^try (?:the )?.+ again(?: please)?$/.test(said);
}

/** Keep clause boundaries and question marks until we know whether the person is asking for an action. */
export function finalCommand(text: string): string {
    if (/(?:^|[\s,،.?!؟:])["“‘«`'>]|["”»`]/u.test(text)) return '';
    // A dot with a letter on each side is part of a site's name (example.edu, shop.travel, any top-level domain), never the end of a sentence: a sentence's own dot is followed by a space or the end
    // "Stop it if not" refers to the preceding completion question. Do not relax negation for other actions.
    const input = text.replace(/\b([a-z0-9-]+)\.(?=[a-z][a-z0-9-]*\b)/gi, '$1 ').replace(/([?؟]\s*stop (?:it|the job)) if not(?=[.!?\s]*$)/i, '$1')
        // “never mind” takes back everything before it (“Stop it. Never mind” stops nothing); it is no negation of what follows
        .replace(/^[\s\S]*\bnever mind\b[,.!]?\s*/i, '')
        .replace(/[,،]\s*(please|لو سمحت|من فضلك)(?=[?؟.!\s]*$)/i, ' $1');
    // A stop, pause or cancel can be followed by a condition or a reason that has a “not” in it (“Stop it if it hasn't finished”): only the order itself is checked for a refusal
    const everything = plainWords(input);
    const orderOnly = STOPPING.test(everything.trim()) ? everything.split(/ (?:if|when|once|unless|after|whenever|because|since|اذا|لو|لما|لان\p{L}*|عشان|علشان) /u)[0] + ' ' : everything;
    if (NEGATION_WORDS.test(orderOnly)) return '';
    const clauses = input.match(/[^.!?؟،,;؛\n]+[?؟]*/g)?.filter(part => part.trim()) ?? [];
    let explained = false;
    while (clauses.length) {
        const part = clauses.pop()!;
        const words = plainWords(part).trim();
        const question = /[?؟]/.test(part);
        if (!question && clauses.length && /^(?:please|لو سمحت|من فضلك)$/.test(words)) continue;
        if (!question && clauses.length && explanations.some(pattern => pattern.test(words))) {
            explained = true;
            continue;
        }
        const lead = words.replace(/^(?:(?:(?:log ?in|sign ?in|logged in|signed in|سجل دخول|سجل الدخول|سجلت دخول|سجلت الدخول|ادخل) (?:and then|and|then|و|ثم)|also|and|then|yes|ok|okay|fine|alright|all right|sure|let s|let us|actually|wait|sorry|hmm|oh|اي|ايوه|ايوا|نعم|يلا|تمام|طيب|خلاص|زين|اوكي|اكيد|بعد|ايضا|وكمان|وبعد|اصلا|لحظة|استنى) )+/, '');
        // The clause after a stop, pause or cancel: a REASON for it (because…, “if it finishes I lose money”, a separate sentence after the order) never holds it back; a condition on the job's future end
        // in the same sentence does (“Stop it, if the upload is complete”); a condition on how it is now (“…if it is running”) leaves the order immediate
        if (!question && clauses.length && STOPPING.test(plainWords(clauses.at(-1)!).trim())) {
            const before = plainWords(clauses.at(-1)!).trim();
            const separate = /[.!]\s*$/.test(input.slice(0, input.lastIndexOf(part)).trimEnd());
            if (REASON_START.test(words) || CONSEQUENCE.test(' ' + words + ' ') || (separate && CONDITION_START.test(words))) continue;
            if (CONDITION_START.test(words)) {
                if (heldCondition(` ${before} ${words} `)) return `${before} ${words}`;
                continue;
            }
        }
        // A bare "retry?" or a question about an action gives no consent.
        if (question && !requestPrefix.test(lead) && !courtesy.test(lead) &&
            !/^(?:(?:stop|pause|cancel) (?:it|the job)|have another go)$/.test(lead)) return '';
        if (/ (?:or|او|instead of) /.test(' ' + lead + ' ') || (!STOPPING.test(lead) && / unless /.test(' ' + lead + ' '))) return '';
        const command = lead.replace(requestPrefix, '').replace(/^(?:i said|قلت لك|قلتلك) (?=stop|cancel|pause|وقف|الغ)/, '')
            .replace(/^تعيدها(?= |$)/, 'عيدها').replace(/^تكمل(?= |$)/, 'كمل').replace(/^تحاول /, 'حاول ').replace(/^تجرب /, 'جرب ')
            .replace(/^(?:اعادة|تعيد) المحاولة(?= |$)/, 'عيدها');
        // A question about doing something later cannot authorize a send now.
        if (/ (?:later|tomorrow|next week|after i|when i|بعدين|بكرة|باجر|لاحقا) /.test(' ' + command + ' ')) return '';
        if (retryCommand(command) && / (?:if|whether|status|progress|eta|updates?|اذا|حالة المهمة|تحديث) /.test(' ' + command + ' ')) return '';
        return explained && !retryCommand(command) ? '' : command;
    }
    return '';
}

/** The same clause drives both the retry hint and the dispatch guard. */
export function asksToTryAgain(text: string | undefined | null): boolean {
    return !!text && retryCommand(finalCommand(text));
}

/**
 * Whether "try again" is offered to Brick in this turn: Orbit names a job, and either the person's words ask for it, or this is their first message since Brick told them how that job ended
 * (`previousAt`: when the person's message before this one was written, ms; undefined when this is their first).
 */
export function offersTryAgain(retry: RetryJob | null, text: string | undefined | null, previousAt: number | undefined): boolean {
    if (!retry) return false;
    if (asksToTryAgain(text)) return true;
    return retry.toldAt !== null && (previousAt === undefined || previousAt < retry.toldAt);
}

const HOW_WORDS: Record<string, string> = {
    error: 'could not finish because of a problem on our side',
    pool: 'was stopped because our computers were too busy',
    unanswered: 'stopped waiting for them at a step that needed them',
    allowance: "stopped when this month's computer time ran out",
    rule: 'stopped because of a spending limit they set',
    agent: 'stopped at a step it could not get past',
};

/** The line for the model in this turn: which job "try again" would carry on, and how to ask for it. No price, no number, nothing for the person to read. */
export function tryAgainNote(retry: RetryJob): string {
    const title = retry.title.replace(/["“”]/g, "'");
    const how = HOW_WORDS[retry.how] ?? 'ended before it was finished';
    return (
        `Try again: your computer job "${title}" ${how}. If the person asks you to try it again or carry on with it (a plain yes to your offer to try again counts), call use_computer with job "${title}" and try_again true: ` +
        'it carries on in the same conversation on your computer, from where it stopped, as a new job with its own receipt. If they ask for something else, leave try_again out.'
    );
}
