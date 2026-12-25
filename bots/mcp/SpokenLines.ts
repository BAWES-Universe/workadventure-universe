/**
 * A card's facts as a person would say them: short sentences, never "Label: value". Made by code from the held call alone, and
 * nothing that changes what happens is left out: an input with no sentence of its own is still said, by its name.
 */
import { kindOfInput } from './KnownItems';

export interface SaidLine {
    label: string;
    text: string;
}
/** A line that names items by what their App calls them (SpokenAsk.nameIds). */
export interface NamedLine extends SaidLine {
    kind: string;
}

export interface SaidFacts {
    toolName: string;
    /** The action in the App's words ("Send email"), and the App's name ('' when none). */
    action: string;
    app: string;
    ids: readonly NamedLine[];
    lines: readonly SaidLine[];
    /** A new post for everyone to read (SpokenAsk.publicPost). */
    post: boolean;
    /** An Instant App: run "with" it, paid from their credit. */
    usesCredit?: boolean;
    /** Money that could not be said as one sentence: the action is named as the App names it, never as "I'll send". */
    money?: boolean;
    /** It asks them for the money: whoever it is addressed to is who is asked, nothing "goes to" them. */
    asks?: boolean;
    /** It may be a request or paying one: who is named, never which way the money goes. */
    unsure?: boolean;
    /** Money paid to them. Without it (a refund, a request) a merchant is only named, never said as paid. */
    paysThem?: boolean;
}

const trimmed = (text: string): string => text.replace(/[.،]+$/, '');
/** Free text in quotes: the quotes it holds become plain ones, so where it ends stays clear. */
const quoted = (text: string, arabic: boolean): string => {
    const inner = trimmed(text).replace(/["“”«»]/g, "'");
    return arabic ? `«${inner}»` : `“${inner}”`;
};
/** A full stop, unless the sentence already ends with its own mark inside the quotes. */
const stop = (sentence: string): string => (/[.!?؟…][”»]?$/.test(sentence) ? sentence : `${sentence}.`);

const BODY = /^(body|message|text|content|commentary|message text|message body|markdown text)$/i;
const SUBJECT = /^subject$/i;
const TO = /^(to|recipient|recipients|recipient email|to email|channel|chat)$/i;
const ASKED_FOR = /^(prompt|query|q|search query|text|description)$/i;
/** The person's own side, said by a word for themselves: it changes nothing ("Calendar: primary", a mail App's `user_id: me`). */
const OWN_LABEL = /^(calendar|from|sender)$/i;
const OWN_VALUE = /^(me|my|myself|self|default|primary)$/i;

const changesNothing = (line: SaidLine, toolName: string): boolean =>
    (/^is html$/i.test(line.label) && /^(true|false)$/i.test(line.text)) ||
    ((OWN_LABEL.test(line.label) || (/^user$/i.test(line.label) && /^(gmail|outlook)_/i.test(toolName))) && OWN_VALUE.test(trimmed(line.text)));

/** Who the other side of a payment is, in Arabic. */
const ARABIC_SELLERS: Readonly<Record<string, string>> = { merchant: 'التاجر', payee: 'المستلم', vendor: 'البائع', seller: 'البائع' };

/** The currencies said by name in Arabic. Any other code is said as written. */
const ARABIC_CURRENCIES: Readonly<Record<string, string>> = {
    KWD: 'دينار كويتي',
    SAR: 'ريال سعودي',
    AED: 'درهم',
    BHD: 'دينار بحريني',
    QAR: 'ريال قطري',
    OMR: 'ريال عماني',
    USD: 'دولار',
    EUR: 'يورو',
};

/** An amount with its currency ("45 KWD"), or a currency alone, as it is said. Any other words stay as they are. */
export function saidMoney(text: string, arabic: boolean): string {
    const money = arabic ? /^(\d+(?:[.,]\d+)*\s+)?([A-Z]{3})$/.exec(text) : null;
    const name = money ? ARABIC_CURRENCIES[money[2]] : undefined;
    return money && name ? `${money[1] ?? ''}${name}` : text;
}

const MONEY_LABEL = /amount|total|price|cost|currency|budget|fee|bid/;

/** One input as a sentence. */
function input(line: SaidLine, arabic: boolean, facts: Pick<SaidFacts, 'asks' | 'unsure' | 'paysThem'>): string {
    const label = line.label.toLowerCase();
    const plain = trimmed(line.text);
    const text = quoted(line.text, arabic);
    if (!label) return stop(plain);
    if (SUBJECT.test(label)) return stop(arabic ? `الموضوع ${text}` : `The subject is ${text}`);
    if (BODY.test(label)) return stop(arabic ? `النص ${text}` : `It says ${text}`);
    if (TO.test(label) && facts.asks) return stop(arabic ? `المبلغ مطلوب من ${plain}` : `The money is asked from ${plain}`);
    if (TO.test(label) && facts.unsure) return stop(arabic ? `الاسم المذكور ${plain}` : `It names ${plain}`);
    if (TO.test(label)) return stop(arabic ? `يوصل إلى ${plain}` : `It goes to ${plain}`);
    if (label === 'cc') return stop(arabic ? `ونسخة إلى ${plain}` : `A copy goes to ${plain}`);
    if (label === 'bcc') return stop(arabic ? `ونسخة مخفية إلى ${plain}` : `A hidden copy goes to ${plain}`);
    if (/^(title|name|summary)$/.test(label)) return stop(arabic ? `اسمه ${text}` : `It's called ${text}`);
    if (label in ARABIC_SELLERS) {
        if (facts.paysThem) return stop(arabic ? `الدفع إلى ${plain}` : `It's paid to ${plain}`);
        return stop(arabic ? `${ARABIC_SELLERS[label]} هو ${plain}` : `The ${label} is ${plain}`);
    }
    if (/^from account$/.test(label)) return stop(arabic ? `من ${plain}` : `It comes from ${plain}`);
    if (/^(note|notes|memo)$/.test(label)) return stop(arabic ? `الملاحظة ${text}` : `The note says ${text}`);
    if (/^(prompt|query|q|search query)$/.test(label)) return stop(arabic ? `المطلوب ${text}` : `It's for ${text}`);
    const name = arabic ? (ARABIC_NAMES[label] ?? line.label) : label.replace(/^num /, 'number of ');
    const money = MONEY_LABEL.test(label) ? saidMoney(plain, arabic) : plain;
    if (money !== plain) return stop(`${name} ${name.endsWith('ة') ? 'هي' : 'هو'} ${money}`);
    if (/^(true|false)$/i.test(plain)) {
        const on = plain.toLowerCase() === 'true';
        return arabic ? `${name} ${on ? 'مفعّل' : 'غير مفعّل'}.` : `${line.label} is ${on ? 'on' : 'off'}.`;
    }
    // Words of several parts are quoted, so where they end is clear; a number, a name of one word or an amount is not
    const value = /\s/.test(plain) && !/^[\d.,\s]+[^\d\s]{0,4}$/.test(plain) ? text : plain;
    return stop(arabic ? `${name} ${name.endsWith('ة') ? 'هي' : 'هو'} ${value}` : `The ${name} is ${value}`);
}

const ARABIC_NAMES: Readonly<Record<string, string>> = {
    amount: 'المبلغ',
    total: 'المبلغ',
    price: 'السعر',
    currency: 'العملة',
    date: 'التاريخ',
    item: 'الصنف',
    items: 'الأصناف',
    quantity: 'الكمية',
    destination: 'الوجهة',
    location: 'المكان',
    description: 'الوصف',
};

/** An item named by its App, as a sentence of its own ("The event is …"). */
const namedSentence = (line: NamedLine, arabic: boolean): string => stop(arabic ? `${line.label} هو ${trimmed(line.text)}` : `The ${line.label.toLowerCase()} ${/s$/.test(line.label) ? 'are' : 'is'} ${trimmed(line.text)}`);

const VERBS = new Set(
    'accept add apply approve archive assign block book buy cancel clear close complete copy create decline delete draft duplicate edit empty follow forward insert invite leave mark merge move mute order pay pin place post publish rate refund remove rename reopen reply request rsvp schedule send set share star start stop submit subscribe transfer trash unfollow unsubscribe update upload'.split(
        ' '
    )
);
/** Verbs whose thing is a new one: "create an event". */
const NEW_ONES = new Set('add book create draft place request schedule'.split(' '));
const NO_ARTICLE = /^(a|an|the|all|my|to|from|with|on|in|for|of|as|up|out|off|money|funds)\b/;

/** The action's words with the App's own name taken from the front. */
function actionWords(action: string, app: string): string[] {
    const words = action.split(/\s+/).filter(Boolean);
    const own = app.toLowerCase().split(/\s+/).filter(Boolean);
    return own.length && words.length > own.length && own.every((word, at) => words[at]?.toLowerCase() === word) ? words.slice(own.length) : words;
}

/** "create order" as "create an order", or null when the name does not start with a verb a person would say. */
function verbPhrase(words: string[]): string | null {
    if (!words.length || !words.every((word) => /^[A-Za-z][A-Za-z'-]*$/.test(word))) return null;
    const verb = (words[0] as string).toLowerCase();
    if (!VERBS.has(verb)) return null;
    const rest = words
        .slice(1)
        .map((word) => (/^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
        .join(' ');
    if (!rest) return verb;
    if (NO_ARTICLE.test(rest)) return `${verb} ${rest}`;
    if (!NEW_ONES.has(verb)) return `${verb} the ${rest}`;
    if (/[^su]s$/.test(rest)) return `${verb} ${rest}`;
    return `${verb} ${/^[aeio]/i.test(rest) ? 'an' : 'a'} ${rest}`;
}

/** Said in Arabic where the App's thing is named: "سأحذف …". */
const ARABIC_VERBS: Readonly<Record<string, string>> = { delete: 'سأحذف', remove: 'سأزيل', archive: 'سأؤرشف', trash: 'سأحذف', cancel: 'سألغي' };

/** The opening sentence, and the lines it already says. */
type Opening = { sentence: string; said: ReadonlySet<SaidLine> };

/** A search and nothing more: "search", or "search" and what is looked through. */
const SEARCH_ONLY = /^search( (web|news|images?|photos?|videos?|people|places|pages?|files?|documents?|messages|emails|companies|products|flights|hotels|jobs|papers|results))?$/;

/** An Instant App: what it makes, with which App. */
function withCredit(facts: SaidFacts, words: string[], arabic: boolean): Opening {
    const { app } = facts;
    const action = words.join(' ').toLowerCase();
    const asked = facts.lines.filter((line) => ASKED_FOR.test(line.label));
    const [main] = asked.length === 1 ? asked : [];
    const text = main ? quoted(main.text, arabic) : '';
    const said = new Set<SaidLine>(main ? [main] : []);
    // The short lines say no more than "make" or "search": a name that goes on to do something else is said whole
    const makes = /^(generate|create|make)\b/.test(action) && !/\b(and|then|or)\b/.test(action);
    const made = makes && /\b(image|picture|photo)\b/.test(action) ? ['an image', 'صورة'] : makes && /\bvideo\b/.test(action) ? ['a video', 'فيديو'] : null;
    if (app && made) return { sentence: stop(arabic ? `سأصنع ${made[1]} باستخدام ${app}${text ? `: ${text}` : ''}` : `I'll make ${made[0]} with ${app}${text ? `: ${text}` : ''}`), said };
    if (app && SEARCH_ONLY.test(action)) return { sentence: stop(arabic ? `سأبحث باستخدام ${app}${text ? ` عن ${text}` : ''}` : `I'll search with ${app}${text ? ` for ${text}` : ''}`), said };
    const phrase = app ? verbPhrase(words) : null;
    const name = words.join(' ');
    const sentence = arabic ? `سأنفّذ ${quoted(name, true)}${app ? ` باستخدام ${app}` : ''}.` : phrase ? `I'll ${phrase} with ${app}.` : `I'll do ${quoted(name, false)}${app ? ` with ${app}` : ''}.`;
    return { sentence, said: new Set() };
}

/** Something sent to someone or posted: the words first, then who gets them. Null when it is not that. */
function sending(facts: SaidFacts, words: string[], arabic: boolean): Opening | null {
    // Money whose direction is not sure is never said as sent to anyone
    if (facts.unsure) return null;
    const lower = words.map((word) => word.toLowerCase());
    const bodies = facts.lines.filter((line) => BODY.test(line.label));
    const [body] = bodies.length === 1 ? bodies : [];
    const app = facts.app;
    if (facts.post && body && lower.every((word) => /^(create|creation|publish|new|post|tweet|share|a|an|of|the|linkedin|linked|in|twitter|x)$/.test(word))) {
        return { sentence: stop(arabic ? `سأنشر ${quoted(body.text, true)} على ${app}` : `I'll post ${quoted(body.text, false)} on ${app}`), said: new Set([body]) };
    }
    const verb = lower[0] ?? '';
    if (!['send', 'reply', 'post'].includes(verb) || !lower.slice(1).every((word) => /^(a|an|the|new|email|e-mail|mail|message|text|post|to|channel|direct|dm|chat|thread)$/.test(word))) return null;
    const threads = verb === 'reply' ? facts.ids.filter((line) => line.kind === 'thread' || line.kind === 'message') : [];
    const people: SaidLine[] = [...facts.lines.filter((line) => TO.test(line.label)), ...facts.ids.filter((line) => ['channel', 'chat', 'user', 'contact'].includes(line.kind))];
    const target = threads.length === 1 ? threads[0] : people.length === 1 ? people[0] : undefined;
    if (!target) return null;
    const to = trimmed(target.text);
    const where = app ? (arabic ? ` في ${app}` : ` in ${app}`) : '';
    if (body) {
        const text = quoted(body.text, arabic);
        const said = new Set([body, target]);
        if (verb === 'reply') return { sentence: stop(arabic ? `سأرد على ${to}${where} بهذا: ${text}` : `I'll reply ${text} to ${to}${where}`), said };
        if (verb === 'post') return { sentence: stop(arabic ? `سأنشر ${text} في ${to}${where}` : `I'll post ${text} to ${to}${where}`), said };
        return { sentence: stop(arabic ? `سأرسل ${text} إلى ${to}${where}` : `I'll send ${text} to ${to}${where}`), said };
    }
    if (verb !== 'send') return null;
    const mail = /\b(e-?mail|mail)\b/i.test(words.join(' ')) || /^(gmail|outlook)_/i.test(facts.toolName);
    const subject = facts.lines.find((line) => SUBJECT.test(line.label));
    const what = mail ? (arabic ? 'إيميلاً' : 'an email') : arabic ? 'رسالة' : 'a message';
    const about = subject ? (arabic ? `، وموضوعه ${quoted(subject.text, true)}` : `, with the subject ${quoted(subject.text, false)}`) : '';
    return {
        sentence: stop(arabic ? `سأرسل ${what} إلى ${to}${where}${about}` : `I'll send ${what} to ${to}${where}${about}`),
        said: new Set([target, ...(subject ? [subject] : [])]),
    };
}

/** "Delete event" with the one event named: the item itself is said ("I'll delete "Dentist", …, from Google Calendar"). */
function onOneItem(facts: SaidFacts, words: string[], arabic: boolean): Opening | null {
    const [verb, noun, more] = words.map((word) => word.toLowerCase());
    const [item, second] = facts.ids;
    if (!item || second || !verb || !noun || more || !(verb in ARABIC_VERBS) || kindOfInput(noun, facts.toolName) !== item.kind) return null;
    const text = trimmed(item.text);
    const from = verb === 'delete' || verb === 'remove';
    const where = facts.app ? (arabic ? ` ${from ? 'من' : 'في'} ${facts.app}` : `${/[,،]/.test(text) ? ',' : ''} ${from ? 'from' : 'in'} ${facts.app}`) : '';
    return { sentence: stop(arabic ? `${ARABIC_VERBS[verb]} ${text}${where}` : `I'll ${verb} ${text}${where}`), said: new Set([item]) };
}

function other(facts: SaidFacts, words: string[], arabic: boolean): Opening {
    // An input may turn such a payment into a request, a refund or a sale: it is then not said to be sending or buying
    const phrase = facts.money && /^(send|pay|buy|transfer)$/i.test(words[0] ?? '') ? null : verbPhrase(words);
    const name = words.join(' ');
    const sentence = arabic
        ? `سأنفّذ ${quoted(name, true)}${facts.app ? ` في ${facts.app}` : ''}.`
        : `I'll ${phrase ?? `do ${quoted(name, false)}`}${facts.app ? ` in ${facts.app}` : ''}.`;
    return { sentence, said: new Set() };
}

/** What will happen, in short sentences: the action, then every input it does not already say. */
export function saidSentences(facts: SaidFacts, arabic: boolean): string[] {
    const words = actionWords(facts.action, facts.app);
    const lines = facts.lines.filter((line) => !changesNothing(line, facts.toolName));
    const seen = { ...facts, lines };
    const opening = facts.usesCredit ? withCredit(seen, words, arabic) : (sending(seen, words, arabic) ?? onOneItem(seen, words, arabic) ?? other(seen, words, arabic));
    return [
        opening.sentence,
        ...facts.ids.filter((line) => !opening.said.has(line)).map((line) => namedSentence(line, arabic)),
        ...lines.filter((line) => !opening.said.has(line)).map((line) => input(line, arabic, facts)),
    ];
}

/** How every spoken question ends. */
export const okAsked = (arabic: boolean): string => (arabic ? 'تمام؟' : 'OK?');
