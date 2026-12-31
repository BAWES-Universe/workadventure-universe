/**
 * Every sentence a Brick is given to say about copying, splitting and changing a spreadsheet (#2200), in one file, in English and
 * Arabic. The sentence is built here from what the check of the made file really found, never from what the model meant to do.
 * The tests read the words from here; a change of wording is a change of this file.
 *
 * A tab, column or file name is the file's own words. Each one goes through `fileWord` before it is put in a sentence, so that a
 * cell can't end the sentence, start an instruction of its own or turn the letters around.
 */
import { BOT_FILE_DEFAULTS } from '../services/FileLimits';
import type { DeclineReason, Difference, Loss, Problem, SheetCheckResult, SheetComparison, SheetFacts, TabCount } from '../services/filereading/sheetOpTypes';

export interface Line {
    en: string;
    ar: string;
}

/** The longest a word from a file is said, and the most of them listed in one sentence. */
const MAX_WORD_CHARS = 100;
const MAX_LISTED = 10;

export function fileWord(text: string): string {
    const clean = text
        .replace(/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
        .replace(/[\s\u0000-\u001F\u007F-\u009F]+/g, ' ')
        .replace(/["“”„‟«»＂`]/g, "'")
        .trim();
    const letters = [...clean.slice(0, MAX_WORD_CHARS * 2 + 2)];
    return letters.length > MAX_WORD_CHARS ? `${letters.slice(0, MAX_WORD_CHARS - 1).join('')}…` : clean;
}

/** The first of a long list, and how many are not said. */
function few(items: readonly string[]): { shown: string[]; more: number } {
    return { shown: items.slice(0, MAX_LISTED).map(fileWord), more: Math.max(0, items.length - MAX_LISTED) };
}

/** The most rows offered as the column names, and the most of each row's words said. */
const MAX_HEADER_CHOICES = 5;
const MAX_HEADER_NAMES = 4;

const unlisted = (more: number): Line => (more ? { en: ` (${more} more not listed.)`, ar: ` (وهناك ${more} غير مذكورة.)` } : { en: '', ar: '' });

const join = (lines: Line[]): Line => ({ en: lines.map((line) => line.en).join(' '), ar: lines.map((line) => line.ar).join(' ') });

const enList = (items: string[], last = 'and'): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${last} ${items[items.length - 1]}`);
const arList = (items: string[], last = 'و'): string =>
    items.length < 2 ? items.join('') : `${items.slice(0, -1).join('، ')} ${last === 'و' ? 'و' : `${last} `}${items[items.length - 1]}`;

/**
 * A left-to-right name kept in one piece inside an Arabic sentence: Unicode's first-strong isolate so its dashes and dots stay put,
 * and spaces that don't break so it isn't split over two lines.
 */
const whole = (name: string): string => `\u2068${name.replace(/ /g, '\u00A0')}\u2069`;
/** A file's own word (a tab or column name) inside an Arabic sentence. */
const q = (name: string): string => `«${whole(name)}»`;

const arFiles = (n: number): string => (n === 1 ? 'ملفاً واحداً' : n === 2 ? 'ملفين' : n <= 10 ? `${n} ملفات` : `${n} ملفاً`);
const arRows = (n: number): string => (n === 1 ? 'صف واحد' : n === 2 ? 'صفان' : n <= 10 ? `${n} صفوف` : `${n} صفاً`);

const LOSS_WORDS: Record<Loss, Line> = {
    colours: { en: 'colours', ar: 'ألوانه' },
    formatting: { en: 'cell formatting', ar: 'تنسيق خلاياه' },
    dropdowns: { en: 'dropdowns', ar: 'قوائمه المنسدلة' },
    formulas: { en: 'formulas', ar: 'صيغه' },
    conditionalColours: { en: 'colour rules', ar: 'قواعد ألوانه' },
    frozenRows: { en: 'frozen rows', ar: 'صفوفه المثبّتة' },
    namedRanges: { en: 'named ranges', ar: 'نطاقاته المسماة' },
    charts: { en: 'charts', ar: 'مخططاته' },
    pictures: { en: 'pictures', ar: 'صوره' },
    macros: { en: 'macros', ar: 'وحدات الماكرو فيه' },
    outsideLinks: { en: 'links to other files', ar: 'ارتباطاته بملفات أخرى' },
    pivotTables: { en: 'pivot tables', ar: 'جداوله المحورية' },
    tableStyles: { en: 'table styling', ar: 'تنسيق جداوله' },
    protection: { en: 'protection', ar: 'الحماية' },
    printSettings: { en: 'print settings', ar: 'إعدادات الطباعة' },
    filters: { en: 'filter choices', ar: 'اختيارات التصفية' },
    grouping: { en: 'row grouping', ar: 'تجميع الصفوف' },
    direction: { en: 'right-to-left layout', ar: 'اتجاه أوراقه' },
    otherSettings: { en: 'some other settings', ar: 'بعض إعداداته الأخرى' },
};

/** The project a "Project ID" column is about, when the name says so in English. */
function thingOf(column: string): string {
    const match = /^([A-Za-z][A-Za-z ]*?)[\s_-]+(?:id|code|no\.?|number|ref)$/i.exec(column.trim());
    return match ? match[1].toLowerCase() : '';
}

/** "Project ID" inside a sentence reads "project ID". */
function inSentence(column: string): string {
    return /^[A-Z][a-z]/.test(column) ? column[0].toLowerCase() + column.slice(1) : column;
}

/** What a split puts in its files beyond the rows that were asked for: said whenever any of the files go. */
export function inEveryFile(facts: SheetFacts): Line[] {
    const lines: Line[] = [];
    if (facts.titleRows) {
        const n = facts.titleRows;
        lines.push(
            n === 1
                ? { en: 'The row above the column names is in every file.', ar: 'الصف الذي فوق أسماء الأعمدة موجود في كل ملف.' }
                : { en: `The ${n} rows above the column names are in every file.`, ar: `الصفوف التي فوق أسماء الأعمدة (${n}) موجودة في كل ملف.` }
        );
    }
    if (facts.hiddenColumns) lines.push({ en: 'Hidden columns are in every file too.', ar: 'الأعمدة المخفية موجودة في كل ملف أيضاً.' });
    if (facts.hiddenRows) lines.push({ en: 'Hidden rows are in their files, still hidden.', ar: 'الصفوف المخفية موجودة في ملفاتها، وما زالت مخفية.' });
    return lines;
}

export function splitDone(files: number, facts: SheetFacts): Line {
    const column = fileWord(facts.column ?? '');
    const withKey = files - (facts.blankPart ? 1 : 0);
    const thing = thingOf(column);
    const noun = `${thing ? `${thing} ` : ''}${withKey === 1 ? 'file' : 'files'}`;
    const links: Line = facts.links > 0 ? { en: ', and all link addresses match the original', ar: '، وكل عناوين الروابط مطابقة للأصل' } : { en: '', ar: '' };
    const once: Line = facts.blankPart || facts.noHeadings
        ? { en: `Every row appears once${links.en}.`, ar: `كل صف موجود مرة واحدة${links.ar}.` }
        : { en: `Every row appears once under its ${inSentence(column)}${links.en}.`, ar: `كل صف موجود مرة واحدة تحت ${q(column)} الخاص به${links.ar}.` };
    // Rows above the column names go into every file: "every row appears once" would not be true of them
    if (facts.titleRows) {
        once.en = once.en.replace(/^Every row /, 'Every row below the column names ');
        once.ar = once.ar.replace(/^كل صف /, 'كل صف تحت أسماء الأعمدة ');
    }
    const first: Line = facts.noHeadings
        ? { en: `I made ${withKey} ${noun} by column ${column}.`, ar: `أعددت ${arFiles(withKey)} حسب العمود ${q(column)}.` }
        : { en: `I made ${withKey} ${noun}.`, ar: `أعددت ${arFiles(withKey)}.` };
    const lines: Line[] = [first, once];
    if (facts.blankPart) {
        const n = facts.blankPart.rows;
        const nothing = facts.noHeadings ? { en: `nothing in column ${column}`, ar: `قيمة في العمود ${q(column)}` } : { en: `no ${inSentence(column)}`, ar: q(column) };
        lines.push({
            en: `${n} ${n === 1 ? 'row has' : 'rows have'} ${nothing.en}, so I put ${n === 1 ? 'it' : 'them'} in one more file.`,
            ar: `يوجد ${arRows(n)} بدون ${nothing.ar}، فوضعتها في ملف إضافي.`,
        });
    }
    return join([...lines, ...inEveryFile(facts), ...extras(facts)]);
}

/** What the person should know beyond the headline, only when it applies. */
function extras(facts: SheetFacts): Line[] {
    const lines: Line[] = [];
    if (facts.repeatedHeaders) {
        const n = facts.repeatedHeaders;
        lines.push({ en: `I left out ${n} repeated heading ${n === 1 ? 'row' : 'rows'}.`, ar: `لم أنسخ صفوف العناوين المكررة (${n}).` });
    }
    for (const [a, b] of (facts.lookAlikes ?? []).slice(0, 3)) {
        const [first, second] = [fileWord(a), fileWord(b)];
        if (a === b) {
            // Written the same, held differently: the number 7 and the text "7"
            lines.push({
                en: `“${first}” is in the file as two different kinds of value, such as a number and a text; I kept them in separate files.`,
                ar: `${q(first)} موجود في الملف بنوعين مختلفين من القيم، مثل رقم ونص، فأبقيتهما في ملفين منفصلين.`,
            });
        } else if (first === second) {
            lines.push({ en: `“${first}” is written two ways that differ only in spacing; I kept them in separate files.`, ar: `${q(first)} مكتوب بطريقتين تختلفان في المسافات فقط، فأبقيتهما في ملفين منفصلين.` });
        } else lines.push({ en: `“${first}” and “${second}” look alike; I kept them in separate files.`, ar: `${q(first)} و${q(second)} متشابهان، فأبقيتهما في ملفين منفصلين.` });
    }
    if (facts.linksToLeftOut) {
        const n = facts.linksToLeftOut;
        lines.push({
            en: `${n} ${n === 1 ? 'link points' : 'links point'} to a tab that isn’t in the new ${facts.column ? 'files' : 'file'}, so ${n === 1 ? 'it' : 'they'} won’t work there.`,
            ar: `لن تعمل الروابط التي تشير إلى أوراق ليست في ${facts.column ? 'الملفات الجديدة' : 'الملف الجديد'} (${n}).`,
        });
    }
    if (facts.savedFormulas > 0) lines.push({ en: 'Formulas are now their saved values, not recalculated.', ar: 'الصيغ أصبحت قيمها المحفوظة دون إعادة حساب.' });
    const lost = facts.notCarried.filter((loss) => loss !== 'formulas');
    if (lost.length) {
        lines.push({
            en: `The new ${facts.column ? 'files don’t' : 'file doesn’t'} keep the ${enList(lost.map((loss) => LOSS_WORDS[loss].en), 'or')}.`,
            ar: `${facts.column ? 'الملفات الجديدة لا تحتفظ' : 'الملف الجديد لا يحتفظ'} بما يلي من الأصل: ${arList(lost.map((loss) => LOSS_WORDS[loss].ar))}.`,
        });
    }
    if (facts.hiddenTabsLeftOut > 0) {
        const n = facts.hiddenTabsLeftOut;
        lines.push({ en: `I left out ${n} hidden ${n === 1 ? 'tab' : 'tabs'}.`, ar: `لم أنسخ الأوراق المخفية (${n}).` });
    }
    return lines;
}

export function copyDone(facts: SheetFacts): Line {
    const matched: Line =
        facts.links > 0
            ? { en: 'All the values and link addresses match the original.', ar: 'كل القيم وعناوين الروابط مطابقة للأصل.' }
            : { en: 'All the values match the original.', ar: 'كل القيم مطابقة للأصل.' };
    return join([{ en: 'I made a copy.', ar: 'أعددت نسخة.' }, matched, ...extras(facts)]);
}

/** "B7 and D12 on Orders", tab by tab. */
function places(cells: ReadonlyArray<{ tab: string; cell: string }>): Line {
    const byTab = new Map<string, string[]>();
    for (const one of cells) byTab.set(one.tab, [...(byTab.get(one.tab) ?? []), one.cell]);
    return {
        en: enList([...byTab].map(([tab, list]) => `${enList(list)} on ${fileWord(tab)}`)),
        ar: arList([...byTab].map(([tab, list]) => `${arList(list)} في ورقة ${q(fileWord(tab))}`)),
    };
}

function editExtras(facts: SheetFacts): Line[] {
    const lines: Line[] = [];
    if (facts.already?.length) {
        const list = facts.already.map((one) => one.cell);
        lines.push({ en: `${enList(list)} already had that value.`, ar: `${arList(list)} كانت فيها هذه القيمة أصلاً.` });
    }
    if (facts.linksKept?.length) {
        lines.push({ en: `The link on ${enList(facts.linksKept)} still opens the same address as before.`, ar: `الرابط في ${arList(facts.linksKept)} ما زال يفتح العنوان نفسه.` });
    }
    if (facts.linksRemoved?.length) {
        lines.push({ en: `I removed the link on ${enList(facts.linksRemoved)}, because it went with the old value.`, ar: `أزلت الرابط من ${arList(facts.linksRemoved)} لأنه كان تابعاً للقيمة القديمة.` });
    }
    return lines;
}

export function editDone(facts: SheetFacts): Line {
    const where = places(facts.changed ?? []);
    return join([
        { en: `I changed ${where.en} and checked that nothing else changed.`, ar: `غيّرت ${where.ar} وتأكدت أنه لم يتغير شيء آخر.` },
        { en: 'Your original is unchanged.', ar: 'ملفك الأصلي كما هو.' },
        ...editExtras(facts),
    ]);
}

export function valuesCopyDone(facts: SheetFacts): Line {
    const where = places(facts.changed ?? []);
    return join([
        { en: `I made a copy with just the values, with ${where.en} changed.`, ar: `أعددت نسخة بالقيم فقط، وفيها التغيير في ${where.ar}.` },
        { en: 'Your original is unchanged.', ar: 'ملفك الأصلي كما هو.' },
        ...editExtras(facts),
        ...extras({ ...facts, savedFormulas: facts.savedFormulas }),
    ]);
}

export function unchanged(already: ReadonlyArray<{ tab: string; cell: string }>): Line {
    const where = places(already);
    return { en: `${where.en} already had that, so I didn’t make a new file.`, ar: `القيمة المطلوبة موجودة أصلاً: ${where.ar}، لذلك لم أُنشئ ملفاً جديداً.` };
}

export function editRefused(losses: readonly Loss[], valuesCopyPossible: boolean): Line {
    const words = losses.map((loss) => LOSS_WORDS[loss]);
    const without: Line = {
        en: `I can’t change this one without losing its ${enList(words.map((word) => word.en))}.`,
        ar: `لا أستطيع تغيير هذا الملف دون أن يفقد ${arList(words.map((word) => word.ar))}.`,
    };
    return join([
        without,
        valuesCopyPossible
            ? { en: 'I can make a copy with just the values instead. Want that?', ar: 'يمكنني بدلاً من ذلك عمل نسخة بالقيم فقط. هل تريدها؟' }
            : {
                  en: 'Some formulas have no saved value, so a values-only copy isn’t possible either. Open and save it in a spreadsheet app, then send it again.',
                  ar: 'بعض الصيغ ليست لها قيمة محفوظة، لذلك لا يمكن عمل نسخة بالقيم أيضاً. افتح الملف واحفظه في تطبيق جداول ثم أرسله مرة أخرى.',
              },
    ]);
}

export function askColumn(options: readonly string[]): Line {
    const { shown, more } = few(options);
    return {
        en: `Should I split by ${enList(shown, 'or')}?${unlisted(more).en}`,
        ar: `هل أقسّم حسب ${arList(shown.map(q), 'أم')}؟${unlisted(more).ar}`,
    };
}

/** Which of the rows that could be the column names holds them: each row with its number and the first things it says. */
export function askHeaderRow(rows: ReadonlyArray<{ row: number; names: string[] }>, asked: { none?: boolean; tab?: string; file?: string } = {}): Line {
    const shown = rows.slice(0, MAX_HEADER_CHOICES).map(({ row, names }) => {
        const some = names.slice(0, MAX_HEADER_NAMES).map(fileWord);
        const rest = names.length > some.length ? ', …' : '';
        return { en: `row ${row} (${some.join(', ')}${rest})`, ar: `الصف ${row} (${some.map(q).join('، ')}${rest})` };
    });
    const more = unlisted(Math.max(0, rows.length - shown.length));
    // A check reads two files, so its question says which one it is about
    const of = asked.tab ? { en: `On ${asked.tab} in ${asked.file ?? ''}, `, ar: `في ${q(asked.tab)} في ${q(asked.file ?? '')}، ` } : { en: '', ar: '' };
    if (asked.none && shown.length === 1) {
        return {
            en: `${of.en}${of.en ? 'does' : 'Does'} ${shown[0].en} have the column names, or are there none?`,
            ar: `${of.ar}هل ${shown[0].ar} فيه أسماء الأعمدة، أم لا توجد أسماء أعمدة؟`,
        };
    }
    const orNone = asked.none ? { en: ' Or say there are none.', ar: ' أو قل إنه لا توجد أسماء أعمدة.' } : { en: '', ar: '' };
    return {
        en: `${of.en}${of.en ? 'which' : 'Which'} row has the column names: ${enList(shown.map((one) => one.en), 'or')}?${more.en}${orNone.en}`,
        ar: `${of.ar}أي صف فيه أسماء الأعمدة: ${arList(shown.map((one) => one.ar), 'أم')}؟${more.ar}${orNone.ar}`,
    };
}

/** A tab with no row of column names: it can be split by a column's letter. */
export function askLetter(options: readonly string[]): Line {
    const { shown, more } = few(options);
    return {
        en: `I need a row of column names, or a column letter to split by: ${enList(shown, 'or')}?${unlisted(more).en} With a letter, every row counts as data.`,
        ar: `أحتاج إلى صف بأسماء الأعمدة، أو إلى حرف العمود الذي أقسّم حسبه: ${arList(shown.map(q), 'أم')}؟${unlisted(more).ar} مع الحرف تُحتسب كل الصفوف بيانات.`,
    };
}

export function askTab(options: readonly string[]): Line {
    const { shown, more } = few(options);
    return { en: `Which tab should I split: ${enList(shown, 'or')}?${unlisted(more).en}`, ar: `أي ورقة أقسّم: ${arList(shown.map(q), 'أم')}؟${unlisted(more).ar}` };
}

/** Some files of a set went with this reply and the others wait. */
export function partsWaiting(total: number, going: readonly string[], waiting: readonly string[]): Line {
    const { shown, more } = few(waiting);
    return {
        en: `I made and checked ${total} files. ${going.length} ${going.length === 1 ? 'is' : 'are'} with this message. Still to go: ${shown.join(', ')}${more ? `, and ${more} more` : ''}. Say “send the rest” and I’ll send them.`,
        ar: `أعددت ${arFiles(total)} وتحققت منها. المرفق مع هذه الرسالة: ${going.length}. المتبقي: ${shown.map(whole).join('، ')}${more ? `، و${more} غيرها` : ''}. قل «أرسل الباقي» وسأرسلها.`,
    };
}

/** The last files of a set whose first ones went before. */
export function restDone(total: number, going: number): Line {
    return {
        en: `${going} more ${going === 1 ? 'file is' : 'files are'} with this message, so that’s all ${total}.`,
        ar: `المرفق مع هذه الرسالة: ${going}. وبذلك تكتمل الملفات كلها: ${total}.`,
    };
}

/** Said after the words, when a direct message's file did not go after all. */
export function notSentAfterAll(count: number, joined: boolean): Line {
    if (joined) return { en: 'Someone else joined this chat, so I didn’t send your files.', ar: 'انضم شخص آخر إلى هذه المحادثة، لذلك لم أرسل ملفاتك.' };
    return {
        en: `${count} of those files didn’t go through. Say “send the rest” and I’ll try again.`,
        ar: `لم تُرسل بعض الملفات (${count}). قل «أرسل الباقي» وسأحاول مرة أخرى.`,
    };
}

export const NOTHING_SENT: Record<'full' | 'joined' | 'access' | 'failed' | 'stale' | 'stopped', Line> = {
    stopped: { en: 'I stopped, so I didn’t send the rest.', ar: 'توقفت، لذلك لم أرسل الباقي.' },
    full: {
        en: 'This message already carries as many files as it can. Say “send the rest” and I’ll send them.',
        ar: 'هذه الرسالة تحمل أقصى عدد من الملفات. قل «أرسل الباقي» وسأرسلها.',
    },
    joined: { en: 'Someone else just joined, so I didn’t send it. Ask me again.', ar: 'انضم شخص آخر للتو، لذلك لم أرسله. اطلب مني مرة أخرى.' },
    access: { en: 'I can’t use that file any more, so I didn’t send anything.', ar: 'لم يعد بإمكاني استخدام ذلك الملف، لذلك لم أرسل شيئاً.' },
    failed: { en: 'I couldn’t send it just now. Ask me again in a moment.', ar: 'تعذّر الإرسال الآن. اطلب مني مرة أخرى بعد لحظات.' },
    stale: {
        en: 'The file isn’t the same as the one the first files came from, so I sent nothing. Should I make them all again?',
        ar: 'الملف لم يعد كما كان عند إعداد الملفات الأولى، لذلك لم أرسل شيئاً. هل أعدّها كلها من جديد؟',
    },
};

/** The made file did not check out, in this tab when that is known. */
function notChecked(tab: string): Line {
    return tab
        ? { en: `I couldn’t check ${tab}, so I haven’t sent the copy.`, ar: `لم أستطع التحقق من ${q(tab)}، لذلك لم أرسل النسخة.` }
        : { en: 'I couldn’t check the copy, so I haven’t sent it.', ar: 'لم أستطع التحقق من النسخة، لذلك لم أرسلها.' };
}

/** Why one thing could not be done, naming the tab and cell. */
function why(problem: Problem, names: readonly string[]): Line {
    const tab = fileWord(problem.tab ?? '');
    const cell = fileWord(problem.cell ?? '');
    const { shown: tabs, more } = few(names);
    const limit = problem.limit ?? BOT_FILE_DEFAULTS.brickMakeTabs;
    const reasons: Record<DeclineReason, Line> = {
        old_format: { en: 'This is the old spreadsheet format (.xls). Save it as .xlsx and send it again.', ar: 'هذا بصيغة الجداول القديمة (‎.xls). احفظه بصيغة ‎.xlsx وأرسله مرة أخرى.' },
        locked: { en: 'This file is password-protected. Send me an unprotected copy.', ar: 'هذا الملف محمي بكلمة مرور. أرسل لي نسخة غير محمية.' },
        no_such_tab: {
            en: `${tab ? `There’s no tab called ${tab}.` : 'Tell me which tab.'}${tabs.length ? ` The tabs are ${enList(tabs)}.${unlisted(more).en}` : ''}`,
            ar: `${tab ? `لا توجد ورقة باسم ${q(tab)}.` : 'حدّد الورقة.'}${tabs.length ? ` الأوراق هي: ${arList(tabs.map(q))}.${unlisted(more).ar}` : ''}`,
        },
        hidden_tab: { en: `${tab} is a hidden tab, so I don’t read or copy it.`, ar: `${q(tab)} ورقة مخفية، لذلك لا أقرؤها ولا أنسخها.` },
        empty_tab: { en: `There’s nothing in ${tab || 'it'} to copy.`, ar: tab ? `لا يوجد في ${q(tab)} ما أنسخه.` : 'لا يوجد فيه ما أنسخه.' },
        formula_without_value: {
            en: `${cell} on ${tab} is a formula with no saved value, so a copy would lose it. Open and save the file in a spreadsheet app, then send it again.`,
            ar: `الخلية ${cell} في ${q(tab)} صيغة بلا قيمة محفوظة، والنسخة ستفقدها. افتح الملف واحفظه في تطبيق جداول ثم أرسله مرة أخرى.`,
        },
        link_formula: { en: `${cell} on ${tab} builds its link with a formula, which a copy can’t keep.`, ar: `الخلية ${cell} في ${q(tab)} تبني رابطها بصيغة، ولا يمكن للنسخة الاحتفاظ به.` },
        unreliable_read: notChecked(tab),
        mismatch: notChecked(tab),
        merged_rows: { en: `${tab} has cells merged across rows, so I can’t split its rows apart.`, ar: `في ${q(tab)} خلايا مدمجة عبر عدة صفوف، لذلك لا أستطيع فصل صفوفها.` },
        unclear_key: { en: `${cell} on ${tab} holds an error where the ID should be. Fix it, then ask me again.`, ar: `الخلية ${cell} في ${q(tab)} فيها خطأ مكان المعرّف. صحّحه ثم اطلب مني مرة أخرى.` },
        bad_header_row: {
            en: `Row ${problem.row ?? ''} on ${tab} has no column names with rows under them. Tell me another row number.`,
            ar: `الصف ${problem.row ?? ''} في ${q(tab)} ليس فيه أسماء أعمدة تحتها صفوف. أعطني رقم صف آخر.`,
        },
        too_many_parts: { en: `That would make more than ${limit} ${limit === 1 ? 'file' : 'files'}, the most one split makes.`, ar: `سينتج عن ذلك أكثر من ${limit === 1 ? 'ملف واحد' : limit === 2 ? 'ملفين' : limit + (limit <= 10 ? ' ملفات' : ' ملفاً')}، وهو الحد الأقصى للتقسيم الواحد.` },
        too_many_cells: { en: 'Its filled area is bigger than one file can take.', ar: 'المساحة المستخدمة فيه أكبر مما يتسع له ملف واحد.' },
        too_many_tabs: { en: `It has more than ${limit} ${limit === 1 ? 'tab' : 'tabs'}, the most one file takes.`, ar: `فيه أكثر من ${limit === 1 ? 'ورقة واحدة' : limit === 2 ? 'ورقتين' : limit + (limit <= 10 ? ' أوراق' : ' ورقة')}، وهو الحد الأقصى للملف الواحد.` },
        too_big: { en: 'The new file would be too big for a chat file.', ar: 'سيكون الملف الجديد أكبر من أن يُرسل في المحادثة.' },
        bad_cell: { en: `“${cell}” isn’t a cell address.`, ar: `${q(cell)} ليس عنوان خلية.` },
        duplicate_cell: { en: `${cell} was listed twice, so I changed nothing. Which value do you want?`, ar: `ذُكرت الخلية ${cell} مرتين، لذلك لم أغيّر شيئاً. أي قيمة تريد؟` },
        merged_cell: { en: `${cell} is inside a merged block. Give me the block’s first cell.`, ar: `الخلية ${cell} داخل خلايا مدمجة. أعطني أول خلية فيها.` },
        number_would_change: {
            en: `${cell} wouldn’t keep that number as written (a zero or a plus in front, or too many digits), so I changed nothing. Should it go in as text?`,
            ar: `لن تحتفظ الخلية ${cell} بهذا الرقم كما كُتب (صفر أو علامة + في أوله، أو أرقام كثيرة جداً)، لذلك لم أغيّر شيئاً. هل أكتبه كنص؟`,
        },
        bad_value: { en: `I didn’t get a value ${cell} can take, so I changed nothing.`, ar: `لم تصلني قيمة صالحة للخلية ${cell}، لذلك لم أغيّر شيئاً.` },
    };
    return reasons[problem.reason];
}

export function declinedLine(problems: readonly Problem[], otherTabs: readonly string[], tabs: readonly string[]): Line {
    const lines = problems.slice(0, 3).map((problem) => why(problem, tabs));
    if (otherTabs.length) lines.push({ en: 'I can do the other tabs on their own.', ar: 'يمكنني عمل الأوراق الأخرى وحدها.' });
    return join(lines);
}

export const NOT_A_SPREADSHEET: Line = { en: 'I can only do this with a spreadsheet (.xlsx).', ar: 'أستطيع فعل ذلك مع ملف جدول (‎.xlsx) فقط.' };
export const TOO_MANY_CHANGES: Line = { en: 'That’s too many changes at once. Give me fewer and I’ll do them in turns.', ar: 'هذه تغييرات كثيرة دفعة واحدة. أعطني عدداً أقل وسأنفذها على دفعات.' };

/** The reader did not finish: told apart, never guessed. */
export const READER_STOPPED: Record<'busy' | 'timeout' | 'safety_limit' | 'other', Line> = {
    busy: { en: 'I’m busy with other files just now. Ask me again in a moment.', ar: 'أنا مشغول بملفات أخرى الآن. اطلب مني مرة أخرى بعد لحظات.' },
    timeout: { en: 'It took too long, so I haven’t sent anything.', ar: 'استغرق الأمر وقتاً طويلاً، لذلك لم أرسل شيئاً.' },
    safety_limit: { en: 'It needs more memory than is safe to use here, so I haven’t sent anything.', ar: 'يحتاج ذلك إلى ذاكرة أكثر من الحد الآمن هنا، لذلك لم أرسل شيئاً.' },
    other: { en: 'Something stopped part-way, so I haven’t sent anything.', ar: 'توقف شيء في منتصف العملية، لذلك لم أرسل شيئاً.' },
};

// --------------------------------------------------------------------------------------------- check (#2200 step 3)

/** Arabic counts its nouns by one, two, a few (3 to 10) and many. */
const arCount = (n: number, one: string, two: string, few: string, many: string): string => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${many}`);

/** What the person asked to have counted; left out, both. */
export type CountOf = 'links' | 'rows' | undefined;

/** The cells that mention an address among other words: said beside the count, so "none" is never said of a tab that has one. */
function mentions({ name, mentioned: m, addressCells: n }: TabCount): Line {
    const more = n > 0 ? { en: `${m} more`, ar: 'أخرى ' } : { en: `${m}`, ar: '' };
    return {
        en: `${more.en} ${m === 1 ? 'cell' : 'cells'} on ${name} ${m === 1 ? 'mentions' : 'mention'} a web address among other words; I didn’t count ${m === 1 ? 'it' : 'them'}.`,
        ar: `في ${q(name)} خلايا ${more.ar}تذكر عنوان ويب ضمن نص آخر (${m})، ولم أحتسبها.`,
    };
}

function linkCounts(tab: TabCount): Line[] {
    const { name, addressCells: n, clickable: k } = tab;
    if (n === 0 && tab.mentioned > 0) {
        return [{ en: `No cell on ${name} is a web address on its own or a clickable link.`, ar: `لا توجد في ${q(name)} خلية هي عنوان ويب وحده أو رابط قابل للنقر.` }, mentions(tab)];
    }
    const least = tab.uncountedCount > 0;
    if (n === 0) {
        return least
            ? [{ en: `I counted no cells with web addresses on ${name}.`, ar: `لم أعدّ في ${q(name)} أي خلية فيها عنوان ويب.` }]
            : [{ en: `${name} has no cells with web addresses.`, ar: `لا توجد في ${q(name)} خلايا فيها عناوين ويب.` }];
    }
    const cells = arCount(n, 'خلية واحدة فيها عنوان ويب', 'خليتان فيهما عنوان ويب', 'خلايا فيها عناوين ويب', 'خلية فيها عناوين ويب');
    const lines: Line[] = [
        {
            en: `${name} has ${least ? 'at least ' : ''}${n} ${n === 1 ? 'cell with a web address' : 'cells with web addresses'}.`,
            ar: `في ${q(name)} ${least ? 'على الأقل ' : ''}${cells}.`,
        },
    ];
    // Arabic has its own pronoun for exactly two
    const them = n === 2 ? 'منهما' : 'منها';
    const some = `${k === 1 ? 'واحدة' : k} ${them}`;
    if (least) {
        if (k > 0) lines.push({ en: `At least ${k} of them ${k === 1 ? 'is' : 'are'} clickable.`, ar: `على الأقل ${some} قابلة للنقر.` });
    } else if (n === 1) {
        lines.push(k === 1 ? { en: 'It is clickable.', ar: 'وهي قابلة للنقر.' } : { en: 'It isn’t clickable.', ar: 'وهي غير قابلة للنقر.' });
    } else if (k === 0) {
        lines.push({ en: 'None of them is clickable.', ar: `ولا واحدة ${them} قابلة للنقر.` });
    } else if (k === n) {
        lines.push({ en: 'All of them are clickable.', ar: n === 2 ? 'كلتاهما قابلتان للنقر.' : 'كلها قابلة للنقر.' });
    } else {
        lines.push({ en: `${k} of them ${k === 1 ? 'is' : 'are'} clickable.`, ar: `${some} قابلة للنقر.` });
    }
    if (tab.mentioned > 0) lines.push(mentions(tab));
    if (tab.destinations < n) lines.push({ en: `They hold ${tab.destinations} different ${tab.destinations === 1 ? 'address' : 'addresses'}.`, ar: `وعدد العناوين المختلفة ${n === 2 ? 'فيهما' : 'فيها'}: ${tab.destinations}.` });
    return lines;
}

function rowCount({ name, rows: n }: TabCount): Line {
    if (n === 0) return { en: `${name} is empty.`, ar: `${q(name)} فارغة.` };
    return {
        en: `${name} has ${n} ${n === 1 ? 'row' : 'rows'} with data, headings included.`,
        ar: `في ${q(name)} ${arCount(n, 'صف واحد فيه بيانات', 'صفان فيهما بيانات', 'صفوف فيها بيانات', 'صفاً فيه بيانات')}، بما في ذلك صف العناوين.`,
    };
}

const hiddenNotChecked = (n: number): Line => ({ en: `I didn’t check ${n} hidden ${n === 1 ? 'tab' : 'tabs'}.`, ar: `لم أتحقق من الأوراق المخفية (${n}).` });
const tabNotChecked = (tab: string): Line => ({ en: `I couldn’t check ${tab}.`, ar: `لم أستطع التحقق من ${q(tab)}.` });

export function counted(result: Extract<SheetCheckResult, { status: 'counted' }>, of: CountOf): Line {
    const lines: Line[] = [];
    const names = [...result.tabs.map((tab) => tab.name), ...result.uncheckedTabs];
    const more = result.tabCount - names.length;
    if (of !== 'links' && result.tabCount > 1) {
        lines.push({
            en: `It has ${result.tabCount} tabs: ${more > 0 ? `${names.join(', ')} and ${more} more` : enList(names)}.`,
            ar: `فيه ${arCount(result.tabCount, 'ورقة واحدة', 'ورقتان', 'أوراق', 'ورقة')}: ${more > 0 ? `${names.map(q).join('، ')} و${more} غيرها` : arList(names.map(q))}.`,
        });
    }
    for (const tab of result.tabs) {
        if (of !== 'links') lines.push(rowCount(tab));
        // An empty tab has been said to be empty
        if (of !== 'rows' && (of === 'links' || tab.rows > 0)) lines.push(...linkCounts(tab));
        if (of !== 'rows' && tab.uncountedCount) {
            const list = tab.uncounted;
            const extra = tab.uncountedCount - list.length;
            lines.push({
                en: `I couldn’t work out ${enList(list)}${extra > 0 ? `, and ${extra} more,` : ''} on ${tab.name}: a formula there has no saved value, or builds its link itself.`,
                ar: `لم أستطع احتساب ${arList(list)}${extra > 0 ? `، و${extra} غيرها،` : ''} في ${q(tab.name)}: فيها صيغة بلا قيمة محفوظة، أو صيغة تبني الرابط بنفسها.`,
            });
        }
    }
    lines.push(...result.uncheckedTabs.map(tabNotChecked));
    if (more > 0) lines.push({ en: `I counted only the first ${names.length} tabs.`, ar: `عددت أول ${names.length} ورقة فقط.` });
    if (result.hiddenTabs > 0) lines.push(hiddenNotChecked(result.hiddenTabs));
    if (!lines.length) return checkDeclined([{ reason: 'empty_tab' }], []);
    return join(lines);
}

/** The two files' names; no `source` when a file's tabs are compared with each other. */
export interface Compared {
    file: string;
    source?: string;
}

/** What each side of a comparison is called: a tab, a tab in a file, or a file. */
function sides(result: Pick<SheetComparison, 'pairs'>, names: Compared): { file: Line; source: Line } {
    const [pair] = result.pairs;
    if (names.source === undefined) return { file: { en: pair.file, ar: q(pair.file) }, source: { en: pair.source, ar: q(pair.source) } };
    const other = names.source === names.file ? { en: `the other ${names.source}`, ar: `${q(names.source)} الآخر` } : { en: names.source, ar: q(names.source) };
    if (result.pairs.length === 1) {
        return { file: { en: `${pair.file} in ${names.file}`, ar: `${q(pair.file)} في ${q(names.file)}` }, source: { en: `${pair.source} in ${other.en}`, ar: `${q(pair.source)} في ${other.ar}` } };
    }
    return { file: { en: names.file, ar: q(names.file) }, source: other };
}

/** "B7 and D12 on Orders". */
const cellsOn = (cells: ReadonlyArray<{ tab: string; cell: string }>): Line => places(cells);

function differenceLines(shown: readonly Difference[], side: { file: Line; source: Line }, names: Compared): Line[] {
    const lines: Line[] = [];
    /** Each kind of difference names some of these. */
    type Found = { kind: Difference['kind']; tab: string; cell?: string; key?: string; column?: string };
    const of = (kind: Difference['kind']) => (shown as readonly Found[]).filter((one) => one.kind === kind);
    // Two files are told apart by name; two tabs of one file by the tab's
    const fileName: Line = names.source === undefined ? side.file : { en: names.file, ar: q(names.file) };
    const sourceName: Line =
        names.source === undefined
            ? side.source
            : names.source === names.file
              ? { en: `the other ${names.source}`, ar: `${q(names.source)} الآخر` }
              : { en: names.source, ar: q(names.source) };
    for (const [kind, where] of [['tab_added', fileName], ['tab_removed', sourceName]] as const) {
        for (const one of of(kind)) lines.push({ en: `Only in ${where.en}: the tab ${one.tab}.`, ar: `موجودة فقط في ${where.ar}: ورقة ${q(one.tab)}.` });
    }
    for (const [kind, where] of [['column_added', fileName], ['column_removed', sourceName]] as const) {
        const list = of(kind).map((one) => one.column ?? '');
        if (list.length) {
            lines.push({
                en: `Only in ${where.en}: the ${list.length === 1 ? 'column' : 'columns'} ${enList(list)}.`,
                ar: `موجود فقط في ${where.ar}: ${list.length === 1 ? 'عمود' : 'أعمدة'} ${arList(list.map(q))}.`,
            });
        }
    }
    for (const [kind, where] of [['row_added', fileName], ['row_removed', sourceName]] as const) {
        const list = of(kind).map((one) => one.key ?? '');
        if (list.length) {
            lines.push({
                en: `Only in ${where.en}: the ${list.length === 1 ? 'row' : 'rows'} for ${enList(list)}.`,
                ar: `موجود فقط في ${where.ar}: ${list.length === 1 ? 'صف' : 'صفوف'} ${arList(list.map(q))}.`,
            });
        }
    }
    for (const [kind, label] of [
        ['value', { en: 'Different', ar: 'خلايا مختلفة' }],
        ['link', { en: 'Different link address', ar: 'عنوان الرابط مختلف' }],
    ] as const) {
        const atCells = of(kind).flatMap((one) => (one.cell ? [{ tab: one.tab, cell: one.cell }] : []));
        if (atCells.length) {
            const where = cellsOn(atCells);
            lines.push({ en: `${label.en}: ${where.en}.`, ar: `${label.ar}: ${where.ar}.` });
        }
        const atRows = of(kind).flatMap((one) => (one.key !== undefined ? [{ key: one.key, column: one.column ?? '' }] : []));
        if (atRows.length) {
            lines.push({
                en: `${label.en}: ${enList(atRows.map((one) => `${one.column} for ${one.key}`))}.`,
                ar: `${label.ar}: ${arList(atRows.map((one) => `${q(one.column)} لـ${q(one.key)}`))}.`,
            });
        }
    }
    for (const [kind, where] of [['added', fileName], ['removed', sourceName]] as const) {
        const list = of(kind).flatMap((one) => (one.cell ? [{ tab: one.tab, cell: one.cell }] : []));
        if (list.length) {
            const cells = cellsOn(list);
            lines.push({ en: `Only in ${where.en}: ${cells.en}.`, ar: `موجود فقط في ${where.ar}: ${cells.ar}.` });
        }
    }
    return lines;
}

export function compared(result: SheetComparison, names: Compared): Line {
    if (result.identical && names.source !== undefined) {
        const other = names.source === names.file ? { en: `the other ${names.source}`, ar: `${q(names.source)} الآخر` } : { en: names.source, ar: q(names.source) };
        return { en: `${names.file} and ${other.en} are identical, byte for byte.`, ar: `${q(names.file)} و${other.ar} متطابقان تماماً، بايتاً ببايت.` };
    }
    const lines: Line[] = [];
    // Nothing at all was compared: said plainly, with no word about matching
    if (result.total === 0 && result.pairs.length === result.uncheckedTabs.length) {
        return join([...result.uncheckedTabs.map(tabNotChecked), { en: 'So I can’t say whether it matches.', ar: 'لذلك لا أستطيع القول إن كان مطابقاً.' }]);
    }
    const side = sides(result, names);
    const how: Line = result.keyColumn
        ? { en: `, matching rows by ${result.keyColumn}`, ar: `، وطابقت الصفوف حسب ${q(result.keyColumn)}` }
        : { en: ' cell by cell', ar: ' خلية بخلية' };
    lines.push({ en: `I compared ${side.file.en} with ${side.source.en}${how.en}.`, ar: `قارنت ${side.file.ar} مع ${side.source.ar}${how.ar}.` });

    if (result.verdict === 'incomplete') lines.push({ en: 'I couldn’t check everything.', ar: 'لم أستطع التحقق من كل شيء.' });
    if (result.verdict === 'matched') {
        const what: Line = result.links ? { en: 'values and link addresses', ar: 'القيم وعناوين الروابط' } : { en: 'values', ar: 'القيم' };
        lines.push(
            result.keyColumn
                ? { en: `Every row has the same ${what.en}.`, ar: `كل الصفوف فيها ${what.ar} نفسها.` }
                : { en: `All ${what.en} match.`, ar: `كل ${what.ar} متطابقة.` }
        );
    } else if (result.verdict === 'expected_edits_only') {
        const where = cellsOn(result.shown.flatMap((one) => ('cell' in one ? [one] : [])).filter((one, i, all) => all.findIndex((other) => other.cell === one.cell) === i));
        lines.push({ en: `Only cells you named are different: ${where.en}.`, ar: `المختلف فقط هو من الخلايا التي ذكرتها: ${where.ar}.` }, { en: 'Everything else matches.', ar: 'وكل ما عدا ذلك متطابق.' });
    } else if (result.total > 0) {
        const n = result.total;
        const least = result.verdict === 'incomplete';
        lines.push({
            en: `I found ${least ? 'at least ' : ''}${n} ${n === 1 ? 'difference' : 'differences'}.`,
            ar: `وجدت ${arCount(n, 'اختلافاً واحداً', 'اختلافين', 'اختلافات', 'اختلافاً')}${least ? ' على الأقل' : ''}.`,
        });
        lines.push(...differenceLines(result.shown, side, names));
        // A cell that differs in value and in link is listed under both, and counted once
        const listedCount = new Set(result.shown.map((one) => JSON.stringify({ ...one, kind: one.kind === 'link' ? 'value' : one.kind }))).size;
        if (n > listedCount) lines.push({ en: `I listed only the first ${listedCount}.`, ar: `ذكرت أول ${listedCount} فقط.` });
    } else {
        lines.push({ en: 'I found no difference in what I could check.', ar: 'لم أجد اختلافاً في ما استطعت التحقق منه.' });
    }

    if (result.expectedSame.length) {
        const where = cellsOn(result.expectedSame);
        lines.push({ en: `No difference in ${where.en}.`, ar: `لا يوجد اختلاف في ${where.ar}.` });
    }
    lines.push(...result.uncheckedTabs.map(tabNotChecked));
    if (result.uncheckedCount > 0) {
        const where = cellsOn(result.uncheckedCells);
        const more = result.uncheckedCount - result.uncheckedCells.length;
        lines.push({
            en: `I couldn’t check ${where.en}${more > 0 ? `, and ${more} more` : ''}: a formula there has no saved value, or builds its link itself.`,
            ar: `لم أستطع التحقق من ${where.ar}${more > 0 ? `، و${more} غيرها` : ''}: فيها صيغة بلا قيمة محفوظة، أو صيغة تبني الرابط بنفسها.`,
        });
    }
    if (result.shownDifferently.length) {
        const where = cellsOn(result.shownDifferently);
        const more = result.shownDifferentlyCount - result.shownDifferently.length;
        lines.push({
            en: `Same number, shown differently: ${where.en}${more > 0 ? `, and ${more} more` : ''}.`,
            ar: `الرقم نفسه لكنه يظهر بشكل مختلف: ${where.ar}${more > 0 ? `، و${more} غيرها` : ''}.`,
        });
    }
    if (result.formulas) lines.push({ en: 'Formulas were compared by their saved values, not recalculated.', ar: 'قارنت الصيغ بقيمها المحفوظة دون إعادة حساب.' });
    if (result.reordered) lines.push({ en: 'The rows are in a different order.', ar: 'ترتيب الصفوف مختلف.' });
    if (result.repeatedHeaders) {
        const n = result.repeatedHeaders;
        lines.push({ en: `I didn’t count ${n} repeated heading ${n === 1 ? 'row' : 'rows'}.`, ar: `لم أحتسب صفوف العناوين المكررة (${n}).` });
    }
    if (result.hiddenTabs > 0) lines.push(hiddenNotChecked(result.hiddenTabs));
    return join(lines);
}

export function cannotMatchRows(result: Extract<SheetCheckResult, { status: 'unsupported' }>, names: Compared): Line {
    const tab = result.tab;
    const fileName = result.side === 'file' ? names.file : names.source;
    const where: Line = names.source === undefined || fileName === undefined ? { en: tab, ar: q(tab) } : { en: `${tab} in ${fileName}`, ar: `${q(tab)} في ${q(fileName)}` };
    if (result.reason === 'unclear_key') return why({ reason: 'unclear_key', tab, cell: result.cell }, []);
    const instead: Line = { en: 'I can compare them cell by cell instead.', ar: 'يمكنني مقارنتهما خلية بخلية بدلاً من ذلك.' };
    const column = result.column;
    const reasons: Record<'duplicate_key' | 'blank_key' | 'duplicate_heading', Line> = {
        duplicate_key: {
            en: `${result.value} is under ${column} more than once on ${where.en}, so I can’t match rows by that column.`,
            ar: `${q(result.value ?? '')} مكرر تحت ${q(column)} في ${where.ar}، لذلك لا أستطيع مطابقة الصفوف بهذا العمود.`,
        },
        blank_key: {
            en: `${where.en} has rows with no ${column}, so I can’t match rows by that column.`,
            ar: `في ${where.ar} صفوف بدون ${q(column)}، لذلك لا أستطيع مطابقة الصفوف بهذا العمود.`,
        },
        duplicate_heading: {
            en: `Two columns on ${where.en} are both called ${column}, so I can’t match rows by their headings.`,
            ar: `في ${where.ar} عمودان باسم ${q(column)}، لذلك لا أستطيع مطابقة الصفوف حسب العناوين.`,
        },
    };
    return join([reasons[result.reason], instead]);
}

/** Why a check could not start. The copy's own words for an empty or unreadable tab speak of a copy, so a check has its own. */
export function checkDeclined(problems: readonly Problem[], tabs: readonly string[]): Line {
    const [problem] = problems;
    if (problem?.reason === 'unreliable_read') return { en: 'I couldn’t check it.', ar: 'لم أستطع التحقق منه.' };
    if (problem?.reason === 'empty_tab') return { en: 'There’s nothing I can check in it.', ar: 'لا يوجد فيه ما يمكنني التحقق منه.' };
    return declinedLine(problems, [], tabs);
}

export function askCompareTab(options: readonly string[], file: string): Line {
    const { shown, more } = few(options);
    return { en: `Which tab of ${file} should I compare: ${enList(shown, 'or')}?${unlisted(more).en}`, ar: `أي ورقة من ${q(file)} أقارن: ${arList(shown.map(q), 'أم')}؟${unlisted(more).ar}` };
}

export function askMatchColumn(options: readonly string[], asked: { tab: string; file: string; letters?: boolean }): Line {
    const { shown, more } = few(options);
    const where = { en: `${asked.tab} in ${asked.file}`, ar: `${q(asked.tab)} في ${q(asked.file)}` };
    if (asked.letters) {
        return {
            en: `${where.en} has no column names, so which column letter should I match its rows by: ${enList(shown, 'or')}?${unlisted(more).en}`,
            ar: `لا توجد أسماء أعمدة في ${where.ar}، فبأي حرف عمود أطابق صفوفه: ${arList(shown.map(q), 'أم')}؟${unlisted(more).ar}`,
        };
    }
    return {
        en: `On ${where.en}, should I match the rows by ${enList(shown, 'or')}?${unlisted(more).en}`,
        ar: `في ${where.ar}، هل أطابق الصفوف حسب ${arList(shown.map(q), 'أم')}؟${unlisted(more).ar}`,
    };
}

export const CHECK_ACCESS_LOST: Line = { en: 'I can’t use that file any more, so I can’t tell you what’s in it.', ar: 'لم يعد بإمكاني استخدام ذلك الملف، لذلك لا أستطيع إخبارك بما فيه.' };

export const CHECK_STOPPED: Record<'busy' | 'timeout' | 'safety_limit' | 'other', Line> = {
    busy: READER_STOPPED.busy,
    timeout: { en: 'It took too long, so I couldn’t check it.', ar: 'استغرق الأمر وقتاً طويلاً، لذلك لم أستطع التحقق منه.' },
    safety_limit: { en: 'It needs more memory than is safe to use here, so I couldn’t check it.', ar: 'يحتاج ذلك إلى ذاكرة أكثر من الحد الآمن هنا، لذلك لم أستطع التحقق منه.' },
    other: { en: 'Something stopped part-way, so I couldn’t check it.', ar: 'توقف شيء في منتصف العملية، لذلك لم أستطع التحقق منه.' },
};
