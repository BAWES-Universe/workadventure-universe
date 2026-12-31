/**
 * What a direct-message reply says about the files that were to go with it, against what really arrived (game #2247).
 *
 * The words of a reply go first and its files after (the files are fetched and uploaded one by one). A file that cannot be fetched or sent was only a
 * log line, so the person read "the files are in this chat" and no file came. Two fixed lines close that gap, written from what Matrix really took, never
 * from the model:
 *  - some or all of the files that were to go did not arrive: how many did, and which did not;
 *  - the words say a file is attached or in the chat and no file went with the reply at all.
 * Both go in the chat after the reply and are kept in its history, so the Brick's next turn knows which files are missing and sends only those.
 */

/** Words that name a file a person opens (not a page, a list or an email). */
const FILE_NOUN = '(?:files?|pdfs?|documents?|attachments?|docs?|spreadsheets?)';
/** "I've attached", "I just sent", "just uploaded", "now added": the Brick saying it put something in the chat. */
const PUT_VERB = '(?:attached|sent|dropped|added|posted|shared|uploaded|delivered|included)';
const PUT_START = `(?:i(?:'|’)?ve|i have|i(?:'|’)?m sending|i|just|now|we(?:'|’)?ve)\\s+(?:just\\s+|now\\s+|all\\s+)?${PUT_VERB}`;
/** "the files are attached", "your PDFs are in this chat", "both documents are below". */
const IS_THERE = new RegExp(
    `\\b${FILE_NOUN}\\b[^.!?\\n]{0,40}\\b(?:is|are|were|have been|has been)\\s+(?:now\\s+|all\\s+)?(?:attached|here\\b|in (?:this|the|our|your) (?:chat|conversation|message|thread)|below\\s*$)`
);
/** "attached are", "attached below", "see attached". */
const ATTACHED_HERE = /\b(?:attached (?:are|is|below|here)|see attached|attached (?:the|your|all))\b/;
/** "here are your PDFs." / "here are the three files for you": the whole sentence is the offer, not the start of a list. */
const HERE_ARE_FILES = new RegExp(
    `\\bhere(?:(?:'|’)s| are| is)\\s+(?:the |your |all |all of the |these )?(?:(?:\\d+|one|two|three|four|five|six|both) )?${FILE_NOUN}\\s*(?:$|!|for you\\b|below\\b|attached\\b|as asked\\b|as requested\\b)`
);
const PUT_FILES = new RegExp(`\\b${PUT_START}\\b[^.!?\\n]{0,60}\\b(?:${FILE_NOUN}|them|all three|all (?:two|four|five|six))\\b`);
/** A sentence that says it did not, or only offers or asks. */
const NOT_DONE =
    /\b(couldn(?:'|’)?t|could not|can(?:'|’)?t|cannot|wasn(?:'|’)?t|weren(?:'|’)?t|was not|were not|didn(?:'|’)?t|did not|failed|unable|not able|won(?:'|’)?t|no file|nothing was|if you|want me|shall i|should i|would you|do you|can i|may i|let me know|i can|i could|i will|i(?:'|’)?ll|i would|i(?:'|’)?d|not|never|no longer|none|zero|nothing|\w+n(?:'|’)t)\b/;
/** A sentence about a file sent in an earlier turn (it is in the chat already, and the Brick may say so truthfully). */
const EARLIER = /\b(?:earlier|before|previously|already|yesterday|ago|last time|the other day|above|up there|you sent|you attached|you uploaded|you shared|you gave|your upload)\b/;

/**
 * A sentence that puts the file somewhere else (an email, a drive, a folder, a channel, a person, a team): a Brick with such tools truthfully says it sent a file there,
 * and that is no claim about this chat.
 */
const ELSEWHERE =
    /\b(?:e-?mails?|e-?mailed|mailed|mail|inbox|gmail|outlook|drive|dropbox|onedrive|sharepoint|notion|slack|discord|teams?|folder|folders|channel|channels|server|repo|repository|github|bucket|s3|calendar|ticket|issue|workspace|board|website|site|jira|confluence|trello|asana|telegram|whatsapp|airtable|figma|clickup|basecamp|shared (?:docs?|sheets?|documents?|spreadsheets?|files?))\b|\bhttps?:|\bwww\b|[#@]\w|\b(?:via|over|through|by|on|in|at) (?!this (?:chat|conversation|message|thread|reply)\b|here\b|our (?:chat|conversation)\b|the (?:chat|conversation|message|thread|reply)\b|your (?:chat|reply|message)\b|a (?:moment|minute|second|bit)\b|total\b|full\b)[a-z]|\b(?:to|with|for|into|onto) (?!you\b|me\b|this (?:chat|conversation|message|thread|reply)\b|the (?:chat|conversation|message|thread|reply)\b|our (?:chat|conversation)\b|your (?:chat|reply|message|review|records|reference)\b)[a-z]/;
/**
 * Where a file CAME FROM is not where it went: "I retrieved three PDFs from your email." says the source. Read before the look-back sentence is checked for another
 * place, so "...from your email. They're here in this chat now." is still a claim about this chat, while "I sent the PDF to Sarah by email." (a destination) is not.
 */
const SOURCE =
    /\b(?:from|out of|pulled from|found in|saw in|read in|located in)\s+(?:(?:your|my|the|our|a|an)\s+)?(?:[\w'-]+\s+){0,2}?(?:e-?mails?|inbox|gmail|outlook|drive|dropbox|onedrive|sharepoint|notion|slack|folder|server|repo|repository|github|bucket|website|site|shared \w+)\b/g;
const FIND_VERB = /\b(?:found|saw|read|located|retrieved|fetched|got|pulled|downloaded|there (?:are|were))\b/;
const SOURCE_IN =
    /\bin\s+(?:(?:your|my|the|our|a|an)\s+)?(?:[\w'-]+\s+){0,2}?(?:e-?mails?|inbox|gmail|outlook|drive|dropbox|onedrive|sharepoint|notion|slack|folder|server|repo|repository|github|bucket|website|site|shared \w+)\b/g;
// "I found the PDF and saved it in your Drive.": with a verb that places a file, "in <a place>" is the destination even when the sentence also found it
const PLACING_VERB = /\b(?:saved|put|dropped|filed|shared|moved|uploaded|left|placed|stored|added|posted|copied|sent|attached|forwarded|kept)\b/;
function namesAnotherPlace(sentence: string): boolean {
    let rest = sentence.replace(SOURCE, ' ');
    // "I found three PDFs in your inbox": with a verb that finds or fetches, "in <a place>" says where they were, not where they went
    if (FIND_VERB.test(rest) && !PLACING_VERB.test(rest)) rest = rest.replace(SOURCE_IN, ' ');
    return ELSEWHERE.test(rest);
}
/** The words put the file in THIS chat: here, this chat, attached to the reply, below, for you. */
const HERE =
    /\b(?:here|this (?:chat|conversation|message|thread)|the (?:chat|conversation)|attached|below|to you|for you|sent you|send you|gave you|in your chat|our (?:chat|conversation)|for your (?:review|records|reference))\b/;

/**
 * "They're here in this chat now." / "They are attached to this message.": a pronoun claim. It counts only straight after a sentence that names a file (a bounded
 * look back of one sentence, never further), so "They are from the bank." or a pronoun about a person is no claim.
 */
const PRON_THERE =
    /\b(?:they(?:'|\u2019)?re|they are|they were|these are|those are|it(?:'|\u2019)?s|it is)\b[^.!?\n]{0,30}\b(?:attached|here\b|in (?:this|the|our|your) (?:chat|conversation|message|thread)|below\s*$)/;
const FILE_WORD = new RegExp(`\\b${FILE_NOUN}\\b`);

/**
 * The sentences of the words that claim a file was put in this chat now, by their place in the list of sentences. Read one sentence at a time and only the ones that
 * are statements: a sentence that says it did not, offers to, is about a file from earlier in the chat, or ASKS ("Can you check whether the PDFs are attached?") is no claim.
 */
function claimingSentences(parts: string[]): number[] {
    // `parts` alternates a sentence and the stops that ended it ([text, stops, text, stops, ..., text]); a question mark among the stops makes it a question
    const sentences = parts.filter((_, index) => index % 2 === 0).map((sentence) => sentence.toLowerCase());
    const asked = parts.filter((_, index) => index % 2 === 1).map((stops) => stops.includes('?'));
    const claims: number[] = [];
    sentences.forEach((sentence, index) => {
        // Another place, an earlier file, and "in this chat" are read over the whole sentence: a place named after a comma still says where it went
        if (!sentence.trim() || asked[index] || EARLIER.test(sentence) || ELSEWHERE.test(sentence)) return;
        // A claim and its "not", "can't" or "if you want" must stand in the same clause: "I have not attached the files" is no claim, and a courtesy
        // clause after a real one ("I attached the files here, let me know if they open") never cancels it
        const claim = sentence
            .split(/[,;:\u2014\u2013]|\s-\s|\bbut\b/)
            .some(
                (clause) =>
                    clause.trim() !== '' &&
                    !NOT_DONE.test(clause) &&
                    ((PUT_FILES.test(clause) && HERE.test(sentence)) ||
                        IS_THERE.test(clause) ||
                        ATTACHED_HERE.test(clause) ||
                        HERE_ARE_FILES.test(`${clause}!`) ||
                        (index > 0 &&
                            !asked[index - 1] &&
                            PRON_THERE.test(clause) &&
                            FILE_WORD.test(sentences[index - 1]) &&
                            !NOT_DONE.test(sentences[index - 1]) &&
                            !EARLIER.test(sentences[index - 1]) &&
                            !namesAnotherPlace(sentences[index - 1])))
            );
        if (claim) claims.push(index);
    });
    return claims;
}

/**
 * The words cut into sentences, each followed by the stops that ended it. A "." ends a sentence only before a space, another stop, a closing mark or the end, so a dot inside
 * a name ("Your report.pdf is attached.") or a number ("3.5") never cuts one, and a title ("Dr. Smith") does not end one either.
 */
const SENTENCE_STOPS = /((?:(?<!\b(?:dr|mr|mrs|ms|prof)|\be\.g|\bi\.e)\.(?=[\s.!?)\]*_"'’”]|$)|[!?\n])+)/i;
function sentenceParts(reply: string): string[] {
    return reply.split(SENTENCE_STOPS);
}

/**
 * Lines that quote or show text rather than say it: a code block and a quoted line ("> ...") are never read as the Brick's claim and are never cut. Each is held aside and
 * stands in the words as a marker with no letters in it, so the sentences around it are read as before.
 */
const HELD_LINE = /\u0000(\d+)\u0000/g;
function holdQuotedLines(reply: string): { words: string; held: string[] } {
    const held: string[] = [];
    // The fence that opened the block being read: it closes only with the same mark, at least as long, and nothing after it (a "~~~" line does not close a "```" block)
    let fence: { mark: string; length: number } | undefined;
    const lines = reply.split('\n').map((line) => {
        const found = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
        let inBlock = fence !== undefined;
        if (found) {
            if (!fence) {
                fence = { mark: found[1][0], length: found[1].length };
                inBlock = true;
            } else if (found[1][0] === fence.mark && found[1].length >= fence.length && found[2].trim() === '') {
                fence = undefined;
                inBlock = true;
            }
        }
        if (!inBlock && !/^\s*>/.test(line)) return line;
        held.push(line);
        return `\u0000${held.length - 1}\u0000`;
    });
    return { words: lines.join('\n'), held };
}

/** Whether the words say a file was put in this chat now. Read only when no file went with the reply. */
export function claimsFilesSent(reply: string): boolean {
    if (!reply.trim()) return false;
    return claimingSentences(sentenceParts(holdQuotedLines(reply).words)).length > 0;
}

const EMPHASIS = ['**', '__', '~~', '*', '_'];
function escapeMark(mark: string): string {
    return mark.replace(/[*_~]/g, '\\$&');
}

/**
 * The words without the sentences that claim a file is in this chat: said when no file went with the reply, so the person is never told "the PDF is attached" and then
 * "no file went" in the same answer. The rest of the words stay as they were, a code block and a quoted line untouched, and an emphasis mark ("**") that the cut sentence
 * opened or closed goes with it, so no stray one is left behind.
 */
export function withoutFileClaims(reply: string): string {
    const { words, held } = holdQuotedLines(reply);
    const parts = sentenceParts(words);
    const claims = new Set(claimingSentences(parts));
    if (claims.size === 0) return reply;
    let kept = '';
    // A mark that opened in a sentence that was cut, to be dropped from the start of the next one that stays (its closing mark)
    let dropOpener: string | undefined;
    for (let index = 0; index * 2 < parts.length; index++) {
        let piece = parts[index * 2] ?? '';
        const stops = parts[index * 2 + 1] ?? '';
        if (dropOpener && !claims.has(index)) {
            const lead = new RegExp(`^${escapeMark(dropOpener)}`);
            if (lead.test(piece)) piece = piece.replace(lead, '');
        }
        if (!claims.has(index)) {
            dropOpener = undefined;
            kept += piece + stops;
            continue;
        }
        // The sentence is cut. A closing mark at its start belongs to the sentence before it (right after that one's stop, not a list bullet): it stays there
        const previousStops = parts[index * 2 - 1] ?? '\n';
        const closer = EMPHASIS.find((mark) => piece.startsWith(mark) && /^(?:\s|$)/.test(piece.slice(mark.length)));
        if (closer && index > 0 && !previousStops.includes('\n')) kept += closer;
        // A mark it opened without closing ("**The PDF is attached.**") is closed in the next sentence: that one loses its mark too
        dropOpener = EMPHASIS.find((mark) => new RegExp(`(?:^|\\s)${escapeMark(mark)}(?=\\S)`).test(piece) && piece.split(mark).length % 2 === 0);
    }
    // Tidied while the held lines are still markers, and put back last: a code block is returned exactly as it was written (blank lines and trailing spaces included)
    return kept
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .replace(HELD_LINE, (_, at) => held[Number(at)] ?? '');
}

/** How many names a line spells out before it says "and N more". */
const NAMES_SHOWN = 5;
/** The last part of a link that is an id or holds a secret word: a long run of letters and digits, a hex or uuid-like run, or token, secret, key, sig, auth. */
const LOOKS_LIKE_AN_ID = /[A-Za-z0-9]{24,}|[0-9a-f-]{20,}|token|secret|key|sig|auth/i;
/** A file name as the chat shows it: a name from an email or a tool is somebody else's text, so only plain characters and a short length reach the history the Brick reads. */
export function plainFileName(name: string | undefined, url: string, language: 'en' | 'ar' = 'en'): string {
    const fallback = language === 'ar' ? 'ملف' : 'a file';
    let candidate = name?.trim();
    if (!candidate) {
        try {
            candidate = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
        } catch {
            candidate = '';
        }
        // The last part of a link is often an id or a token, not a name: it is never spelled out
        if (LOOKS_LIKE_AN_ID.test(candidate)) return fallback;
    }
    const plain = candidate
        .replace(/[^\p{L}\p{N} ._()\-]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!plain) return fallback;
    return plain.length > 60 ? `${plain.slice(0, 57)}...` : plain;
}

function listed(names: string[]): string {
    // Quoted, so a name somebody else wrote reads as a name in the history the Brick reads, never as words of its own (plainFileName leaves no quote mark in one)
    const shown = names
        .slice(0, NAMES_SHOWN)
        .map((name) => `"${name}"`)
        .join(', ');
    return names.length > NAMES_SHOWN ? `${shown} and ${names.length - NAMES_SHOWN} more` : shown;
}

function listedArabic(names: string[]): string {
    const shown = names.slice(0, NAMES_SHOWN).map((name) => `«\u2068${name}\u2069»`).join('، ');
    const more = names.length - NAMES_SHOWN;
    if (more <= 0) return shown;
    if (more === 1) return `${shown} وملف آخر`;
    if (more === 2) return `${shown} وملفان آخران`;
    return `${shown} و${more} ${more <= 10 ? 'ملفات أخرى' : 'ملفًا آخر'}`;
}

function arabicNotice(total: number, arrived: number, missing: string[], unsure: string[]): string {
    const count = (n: number) => (n === 1 ? 'ملف واحد' : n === 2 ? 'ملفان' : `${n} ${n <= 10 ? 'ملفات' : 'ملفًا'}`);
    const went = arrived ? `وصل إلى هذه المحادثة ${count(arrived)} من أصل ${total === 2 ? 'ملفين' : count(total)}. ` : '';
    const absent = missing.length === 1 ? 'لم يصل الملف' : missing.length === 2 ? 'لم يصل الملفان' : 'لم تصل الملفات';
    const gone = missing.length ? `${absent} ${listedArabic(missing)}. ` : '';
    if (unsure.length) {
        const doubt = `لم أتمكن من تأكيد وصول ${listedArabic(unsure)} إلى هذه المحادثة.`;
        if (unsure.length === total) {
            const pronoun = total === 1 ? 'ه' : total === 2 ? 'هما' : 'ها';
            return `${doubt} إن لم تجد${pronoun} هنا، فاطلب مني وسأحاول إعادة إرسال${pronoun}.`;
        }
        return `${went}${gone}${doubt} اطلب مني وسأحاول إرسال ما لم يصلك.`;
    }
    if (!arrived) {
        if (total === 1) return `لم يصل الملف ${listedArabic(missing)} إلى هذه المحادثة. اطلب مني وسأحاول إرساله مجددًا.`;
        return `لم يصل أيّ من الملفات (${total}) إلى هذه المحادثة (${listedArabic(missing)}). اطلب مني وسأحاول إعادة إرسال${total === 2 ? 'هما' : 'ها'}.`;
    }
    const which = missing.length === 1 ? 'هذا الملف' : missing.length === 2 ? 'هذين الملفين' : 'هذه الملفات';
    return `${went}${gone}اطلب مني وسأحاول إعادة إرسال ${which} فقط.`;
}

/**
 * The fixed line about the files of a reply, or null when nothing needs saying.
 * `names` are the plain names of the files that were to go, `arrived` how many of them Matrix took.
 */
export function filesNotice(input: { names: string[]; arrived: Set<number> | number[]; unconfirmed?: Set<number> | number[]; claimedWithNone: boolean; language?: 'en' | 'ar' }): string | null {
    const { names, claimedWithNone } = input;
    const arrived = new Set(input.arrived);
    const unconfirmed = new Set(input.unconfirmed);
    if (names.length === 0) {
        if (!claimedWithNone) return null;
        return input.language === 'ar' ? 'لم يُرسَل أي ملف مع تلك الرسالة. اطلب مني إرساله وسأحاول.' : 'No file went with that message. Ask me and I will try to send it.';
    }
    const missing = names.filter((_, index) => !arrived.has(index) && !unconfirmed.has(index));
    const unsure = names.filter((_, index) => !arrived.has(index) && unconfirmed.has(index));
    if (!missing.length && !unsure.length) return null;
    const total = names.length;
    if (input.language === 'ar') return arabicNotice(total, arrived.size, missing, unsure);
    // A file Matrix may have taken without saying so is never called missing: the person may be looking at it
    if (unsure.length > 0) {
        const doubt = `I could not confirm that ${listed(unsure)} reached this chat.`;
        if (unsure.length === total) return `${doubt} If ${total === 1 ? 'it is' : 'they are'} not here, ask me and I will try to send ${total === 1 ? 'it' : 'them'} again.`;
        const went = arrived.size > 0 ? `${arrived.size} of ${total} files reached this chat. ` : '';
        const gone = missing.length > 0 ? `Missing: ${listed(missing)}. ` : '';
        return `${went}${gone}${doubt} Ask me and I will try to send whatever is not here.`;
    }
    if (arrived.size === 0) {
        return total === 1
            ? `That file did not reach this chat: ${listed(missing)}. Ask me and I will try to send it again.`
            : `None of the ${total} files reached this chat: ${listed(missing)}. Ask me and I will try to send them again.`;
    }
    return `${arrived.size} of ${total} files reached this chat. Missing: ${listed(missing)}. Ask me and I will try to send ${
        missing.length === 1 ? 'just that one' : 'just those'
    } again.`;
}
