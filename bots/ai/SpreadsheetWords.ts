/**
 * Every sentence a Brick is given to say about copying, splitting and changing a spreadsheet (#2200), in one file, in English and
 * Arabic. The sentence is built here from what the check of the made file really found, never from what the model meant to do.
 * The tests read the words from here; a change of wording is a change of this file.
 *
 * A tab, column or file name is the file's own words. Each one goes through `fileWord` before it is put in a sentence, so that a
 * cell can't end the sentence, start an instruction of its own or turn the letters around.
 */
import type {
  DeclineReason,
  Loss,
  Problem,
  SheetFacts,
} from "../services/filereading/sheetOpTypes";

export interface Line {
  en: string;
  ar: string;
}

/** The longest a word from a file is said, and the most of them listed in one sentence. */
const MAX_WORD_CHARS = 100;
const MAX_LISTED = 10;

export function fileWord(text: string): string {
  const clean = text
    .replace(/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/[\s\u0000-\u001F\u007F-\u009F]+/g, " ")
    .replace(/["“”„‟«»＂`]/g, "'")
    .trim();
  const letters = [...clean.slice(0, MAX_WORD_CHARS * 2 + 2)];
  return letters.length > MAX_WORD_CHARS
    ? `${letters.slice(0, MAX_WORD_CHARS - 1).join("")}…`
    : clean;
}

/** The first of a long list, and how many are not said. */
function few(items: readonly string[]): { shown: string[]; more: number } {
  return {
    shown: items.slice(0, MAX_LISTED).map(fileWord),
    more: Math.max(0, items.length - MAX_LISTED),
  };
}

/** The most rows offered as the column names, and the most of each row's words said. */
const MAX_HEADER_CHOICES = 5;
const MAX_HEADER_NAMES = 4;

const unlisted = (more: number): Line =>
  more
    ? { en: ` (${more} more not listed.)`, ar: ` (وهناك ${more} غير مذكورة.)` }
    : { en: "", ar: "" };

const join = (lines: Line[]): Line => ({
  en: lines.map((line) => line.en).join(" "),
  ar: lines.map((line) => line.ar).join(" "),
});

const enList = (items: string[], last = "and"): string =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}`;
const arList = (items: string[], last = "و"): string =>
  items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join("، ")} ${last === "و" ? "و" : `${last} `}${
        items[items.length - 1]
      }`;

/**
 * A left-to-right name kept in one piece inside an Arabic sentence: Unicode's first-strong isolate so its dashes and dots stay put,
 * and spaces that don't break so it isn't split over two lines.
 */
const whole = (name: string): string =>
  `\u2068${name.replace(/ /g, "\u00A0")}\u2069`;
/** A file's own word (a tab or column name) inside an Arabic sentence. */
const q = (name: string): string => `«${whole(name)}»`;

const arFiles = (n: number): string =>
  n === 1
    ? "ملفاً واحداً"
    : n === 2
    ? "ملفين"
    : n <= 10
    ? `${n} ملفات`
    : `${n} ملفاً`;
const arRows = (n: number): string =>
  n === 1 ? "صف واحد" : n === 2 ? "صفان" : n <= 10 ? `${n} صفوف` : `${n} صفاً`;

const LOSS_WORDS: Record<Loss, Line> = {
  colours: { en: "colours", ar: "ألوانه" },
  formatting: { en: "cell formatting", ar: "تنسيق خلاياه" },
  dropdowns: { en: "dropdowns", ar: "قوائمه المنسدلة" },
  formulas: { en: "formulas", ar: "صيغه" },
  conditionalColours: { en: "colour rules", ar: "قواعد ألوانه" },
  frozenRows: { en: "frozen rows", ar: "صفوفه المثبّتة" },
  namedRanges: { en: "named ranges", ar: "نطاقاته المسماة" },
  charts: { en: "charts", ar: "مخططاته" },
  pictures: { en: "pictures", ar: "صوره" },
  macros: { en: "macros", ar: "وحدات الماكرو فيه" },
  outsideLinks: { en: "links to other files", ar: "ارتباطاته بملفات أخرى" },
  pivotTables: { en: "pivot tables", ar: "جداوله المحورية" },
  tableStyles: { en: "table styling", ar: "تنسيق جداوله" },
  protection: { en: "protection", ar: "الحماية" },
  printSettings: { en: "print settings", ar: "إعدادات الطباعة" },
  filters: { en: "filter choices", ar: "اختيارات التصفية" },
  grouping: { en: "row grouping", ar: "تجميع الصفوف" },
  direction: { en: "right-to-left layout", ar: "اتجاه أوراقه" },
  otherSettings: { en: "some other settings", ar: "بعض إعداداته الأخرى" },
};

/** The project a "Project ID" column is about, when the name says so in English. */
function thingOf(column: string): string {
  const match =
    /^([A-Za-z][A-Za-z ]*?)[\s_-]+(?:id|code|no\.?|number|ref)$/i.exec(
      column.trim()
    );
  return match ? match[1].toLowerCase() : "";
}

/** "Project ID" inside a sentence reads "project ID". */
function inSentence(column: string): string {
  return /^[A-Z][a-z]/.test(column)
    ? column[0].toLowerCase() + column.slice(1)
    : column;
}

/** What a split puts in its files beyond the rows that were asked for: said whenever any of the files go. */
export function inEveryFile(facts: SheetFacts): Line[] {
  const lines: Line[] = [];
  if (facts.titleRows) {
    const n = facts.titleRows;
    lines.push(
      n === 1
        ? {
            en: "The row above the column names is in every file.",
            ar: "الصف الذي فوق أسماء الأعمدة موجود في كل ملف.",
          }
        : {
            en: `The ${n} rows above the column names are in every file.`,
            ar: `الصفوف التي فوق أسماء الأعمدة (${n}) موجودة في كل ملف.`,
          }
    );
  }
  if (facts.hiddenColumns)
    lines.push({
      en: "Hidden columns are in every file too.",
      ar: "الأعمدة المخفية موجودة في كل ملف أيضاً.",
    });
  if (facts.hiddenRows)
    lines.push({
      en: "Hidden rows are in their files, still hidden.",
      ar: "الصفوف المخفية موجودة في ملفاتها، وما زالت مخفية.",
    });
  return lines;
}

export function splitDone(files: number, facts: SheetFacts): Line {
  const column = fileWord(facts.column ?? "");
  const withKey = files - (facts.blankPart ? 1 : 0);
  const thing = thingOf(column);
  const noun = `${thing ? `${thing} ` : ""}${withKey === 1 ? "file" : "files"}`;
  const links: Line =
    facts.links > 0
      ? {
          en: ", and all link addresses match the original",
          ar: "، وكل عناوين الروابط مطابقة للأصل",
        }
      : { en: "", ar: "" };
  const once: Line =
    facts.blankPart || facts.noHeadings
      ? {
          en: `Every row appears once${links.en}.`,
          ar: `كل صف موجود مرة واحدة${links.ar}.`,
        }
      : {
          en: `Every row appears once under its ${inSentence(column)}${
            links.en
          }.`,
          ar: `كل صف موجود مرة واحدة تحت ${q(column)} الخاص به${links.ar}.`,
        };
  // Rows above the column names go into every file: "every row appears once" would not be true of them
  if (facts.titleRows) {
    once.en = once.en.replace(
      /^Every row /,
      "Every row below the column names "
    );
    once.ar = once.ar.replace(/^كل صف /, "كل صف تحت أسماء الأعمدة ");
  }
  const first: Line = facts.noHeadings
    ? {
        en: `I made ${withKey} ${noun} by column ${column}.`,
        ar: `أعددت ${arFiles(withKey)} حسب العمود ${q(column)}.`,
      }
    : { en: `I made ${withKey} ${noun}.`, ar: `أعددت ${arFiles(withKey)}.` };
  const lines: Line[] = [first, once];
  if (facts.blankPart) {
    const n = facts.blankPart.rows;
    const nothing = facts.noHeadings
      ? { en: `nothing in column ${column}`, ar: `قيمة في العمود ${q(column)}` }
      : { en: `no ${inSentence(column)}`, ar: q(column) };
    lines.push({
      en: `${n} ${n === 1 ? "row has" : "rows have"} ${nothing.en}, so I put ${
        n === 1 ? "it" : "them"
      } in one more file.`,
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
    lines.push({
      en: `I left out ${n} repeated heading ${n === 1 ? "row" : "rows"}.`,
      ar: `لم أنسخ صفوف العناوين المكررة (${n}).`,
    });
  }
  for (const [a, b] of (facts.lookAlikes ?? []).slice(0, 3)) {
    const [first, second] = [fileWord(a), fileWord(b)];
    if (a === b) {
      // Written the same, held differently: the number 7 and the text "7"
      lines.push({
        en: `“${first}” is in the file as two different kinds of value, such as a number and a text; I kept them in separate files.`,
        ar: `${q(
          first
        )} موجود في الملف بنوعين مختلفين من القيم، مثل رقم ونص، فأبقيتهما في ملفين منفصلين.`,
      });
    } else if (first === second) {
      lines.push({
        en: `“${first}” is written two ways that differ only in spacing; I kept them in separate files.`,
        ar: `${q(
          first
        )} مكتوب بطريقتين تختلفان في المسافات فقط، فأبقيتهما في ملفين منفصلين.`,
      });
    } else
      lines.push({
        en: `“${first}” and “${second}” look alike; I kept them in separate files.`,
        ar: `${q(first)} و${q(second)} متشابهان، فأبقيتهما في ملفين منفصلين.`,
      });
  }
  if (facts.linksToLeftOut) {
    const n = facts.linksToLeftOut;
    lines.push({
      en: `${n} ${
        n === 1 ? "link points" : "links point"
      } to a tab that isn’t in the new ${facts.column ? "files" : "file"}, so ${
        n === 1 ? "it" : "they"
      } won’t work there.`,
      ar: `لن تعمل الروابط التي تشير إلى أوراق ليست في ${
        facts.column ? "الملفات الجديدة" : "الملف الجديد"
      } (${n}).`,
    });
  }
  if (facts.savedFormulas > 0)
    lines.push({
      en: "Formulas are now their saved values, not recalculated.",
      ar: "الصيغ أصبحت قيمها المحفوظة دون إعادة حساب.",
    });
  const lost = facts.notCarried.filter((loss) => loss !== "formulas");
  if (lost.length) {
    lines.push({
      en: `The new ${
        facts.column ? "files don’t" : "file doesn’t"
      } keep the ${enList(
        lost.map((loss) => LOSS_WORDS[loss].en),
        "or"
      )}.`,
      ar: `${
        facts.column ? "الملفات الجديدة لا تحتفظ" : "الملف الجديد لا يحتفظ"
      } بما يلي من الأصل: ${arList(lost.map((loss) => LOSS_WORDS[loss].ar))}.`,
    });
  }
  if (facts.hiddenTabsLeftOut > 0) {
    const n = facts.hiddenTabsLeftOut;
    lines.push({
      en: `I left out ${n} hidden ${n === 1 ? "tab" : "tabs"}.`,
      ar: `لم أنسخ الأوراق المخفية (${n}).`,
    });
  }
  return lines;
}

export function copyDone(facts: SheetFacts): Line {
  const matched: Line =
    facts.links > 0
      ? {
          en: "All the values and link addresses match the original.",
          ar: "كل القيم وعناوين الروابط مطابقة للأصل.",
        }
      : {
          en: "All the values match the original.",
          ar: "كل القيم مطابقة للأصل.",
        };
  return join([
    { en: "I made a copy.", ar: "أعددت نسخة." },
    matched,
    ...extras(facts),
  ]);
}

/** "B7 and D12 on Orders", tab by tab. */
function places(cells: ReadonlyArray<{ tab: string; cell: string }>): Line {
  const byTab = new Map<string, string[]>();
  for (const one of cells)
    byTab.set(one.tab, [...(byTab.get(one.tab) ?? []), one.cell]);
  return {
    en: enList(
      [...byTab].map(([tab, list]) => `${enList(list)} on ${fileWord(tab)}`)
    ),
    ar: arList(
      [...byTab].map(
        ([tab, list]) => `${arList(list)} في ورقة ${q(fileWord(tab))}`
      )
    ),
  };
}

function editExtras(facts: SheetFacts): Line[] {
  const lines: Line[] = [];
  if (facts.already?.length) {
    const list = facts.already.map((one) => one.cell);
    lines.push({
      en: `${enList(list)} already had that value.`,
      ar: `${arList(list)} كانت فيها هذه القيمة أصلاً.`,
    });
  }
  if (facts.linksKept?.length) {
    lines.push({
      en: `The link on ${enList(
        facts.linksKept
      )} still opens the same address as before.`,
      ar: `الرابط في ${arList(facts.linksKept)} ما زال يفتح العنوان نفسه.`,
    });
  }
  if (facts.linksRemoved?.length) {
    lines.push({
      en: `I removed the link on ${enList(
        facts.linksRemoved
      )}, because it went with the old value.`,
      ar: `أزلت الرابط من ${arList(
        facts.linksRemoved
      )} لأنه كان تابعاً للقيمة القديمة.`,
    });
  }
  return lines;
}

export function editDone(facts: SheetFacts): Line {
  const where = places(facts.changed ?? []);
  return join([
    {
      en: `I changed ${where.en} and checked that nothing else changed.`,
      ar: `غيّرت ${where.ar} وتأكدت أنه لم يتغير شيء آخر.`,
    },
    { en: "Your original is unchanged.", ar: "ملفك الأصلي كما هو." },
    ...editExtras(facts),
  ]);
}

export function valuesCopyDone(facts: SheetFacts): Line {
  const where = places(facts.changed ?? []);
  return join([
    {
      en: `I made a copy with just the values, with ${where.en} changed.`,
      ar: `أعددت نسخة بالقيم فقط، وفيها التغيير في ${where.ar}.`,
    },
    { en: "Your original is unchanged.", ar: "ملفك الأصلي كما هو." },
    ...editExtras(facts),
    ...extras({ ...facts, savedFormulas: facts.savedFormulas }),
  ]);
}

export function unchanged(
  already: ReadonlyArray<{ tab: string; cell: string }>
): Line {
  const where = places(already);
  return {
    en: `${where.en} already had that, so I didn’t make a new file.`,
    ar: `القيمة المطلوبة موجودة أصلاً: ${where.ar}، لذلك لم أُنشئ ملفاً جديداً.`,
  };
}

export function editRefused(
  losses: readonly Loss[],
  valuesCopyPossible: boolean
): Line {
  const words = losses.map((loss) => LOSS_WORDS[loss]);
  const without: Line = {
    en: `I can’t change this one without losing its ${enList(
      words.map((word) => word.en)
    )}.`,
    ar: `لا أستطيع تغيير هذا الملف دون أن يفقد ${arList(
      words.map((word) => word.ar)
    )}.`,
  };
  return join([
    without,
    valuesCopyPossible
      ? {
          en: "I can make a copy with just the values instead. Want that?",
          ar: "يمكنني بدلاً من ذلك عمل نسخة بالقيم فقط. هل تريدها؟",
        }
      : {
          en: "Some formulas have no saved value, so a values-only copy isn’t possible either. Open and save it in a spreadsheet app, then send it again.",
          ar: "بعض الصيغ ليست لها قيمة محفوظة، لذلك لا يمكن عمل نسخة بالقيم أيضاً. افتح الملف واحفظه في تطبيق جداول ثم أرسله مرة أخرى.",
        },
  ]);
}

export function askColumn(options: readonly string[]): Line {
  const { shown, more } = few(options);
  return {
    en: `Should I split by ${enList(shown, "or")}?${unlisted(more).en}`,
    ar: `هل أقسّم حسب ${arList(shown.map(q), "أم")}؟${unlisted(more).ar}`,
  };
}

/** Which of the rows that could be the column names holds them: each row with its number and the first things it says. */
export function askHeaderRow(
  rows: ReadonlyArray<{ row: number; names: string[] }>,
  asked: { none?: boolean } = {}
): Line {
  const shown = rows.slice(0, MAX_HEADER_CHOICES).map(({ row, names }) => {
    const some = names.slice(0, MAX_HEADER_NAMES).map(fileWord);
    const rest = names.length > some.length ? ", …" : "";
    return {
      en: `row ${row} (${some.join(", ")}${rest})`,
      ar: `الصف ${row} (${some.map(q).join("، ")}${rest})`,
    };
  });
  const more = unlisted(Math.max(0, rows.length - shown.length));
  if (asked.none && shown.length === 1) {
    return {
      en: `Does ${shown[0].en} have the column names, or are there none?`,
      ar: `هل ${shown[0].ar} فيه أسماء الأعمدة، أم لا توجد أسماء أعمدة؟`,
    };
  }
  const orNone = asked.none
    ? { en: " Or say there are none.", ar: " أو قل إنه لا توجد أسماء أعمدة." }
    : { en: "", ar: "" };
  return {
    en: `Which row has the column names: ${enList(
      shown.map((one) => one.en),
      "or"
    )}?${more.en}${orNone.en}`,
    ar: `أي صف فيه أسماء الأعمدة: ${arList(
      shown.map((one) => one.ar),
      "أم"
    )}؟${more.ar}${orNone.ar}`,
  };
}

/** A tab with no row of column names: it can be split by a column's letter. */
export function askLetter(options: readonly string[]): Line {
  const { shown, more } = few(options);
  return {
    en: `I need a row of column names, or a column letter to split by: ${enList(
      shown,
      "or"
    )}?${unlisted(more).en} With a letter, every row counts as data.`,
    ar: `أحتاج إلى صف بأسماء الأعمدة، أو إلى حرف العمود الذي أقسّم حسبه: ${arList(
      shown.map(q),
      "أم"
    )}؟${unlisted(more).ar} مع الحرف تُحتسب كل الصفوف بيانات.`,
  };
}

export function askTab(options: readonly string[]): Line {
  const { shown, more } = few(options);
  return {
    en: `Which tab should I split: ${enList(shown, "or")}?${unlisted(more).en}`,
    ar: `أي ورقة أقسّم: ${arList(shown.map(q), "أم")}؟${unlisted(more).ar}`,
  };
}

/** Some files of a set went with this reply and the others wait. */
export function partsWaiting(
  total: number,
  going: readonly string[],
  waiting: readonly string[]
): Line {
  const { shown, more } = few(waiting);
  return {
    en: `I made and checked ${total} files. ${going.length} ${
      going.length === 1 ? "is" : "are"
    } with this message. Still to go: ${shown.join(", ")}${
      more ? `, and ${more} more` : ""
    }. Say “send the rest” and I’ll send them.`,
    ar: `أعددت ${arFiles(total)} وتحققت منها. المرفق مع هذه الرسالة: ${
      going.length
    }. المتبقي: ${shown.map(whole).join("، ")}${
      more ? `، و${more} غيرها` : ""
    }. قل «أرسل الباقي» وسأرسلها.`,
  };
}

/** The last files of a set whose first ones went before. */
export function restDone(total: number, going: number): Line {
  return {
    en: `${going} more ${
      going === 1 ? "file is" : "files are"
    } with this message, so that’s all ${total}.`,
    ar: `المرفق مع هذه الرسالة: ${going}. وبذلك تكتمل الملفات كلها: ${total}.`,
  };
}

/** Said after the words, when a direct message's file did not go after all. */
export function notSentAfterAll(count: number, joined: boolean): Line {
  if (joined)
    return {
      en: "Someone else joined this chat, so I didn’t send your files.",
      ar: "انضم شخص آخر إلى هذه المحادثة، لذلك لم أرسل ملفاتك.",
    };
  return {
    en: `${count} of those files didn’t go through. Say “send the rest” and I’ll try again.`,
    ar: `لم تُرسل بعض الملفات (${count}). قل «أرسل الباقي» وسأحاول مرة أخرى.`,
  };
}

export const NOTHING_SENT: Record<
  "full" | "joined" | "access" | "failed" | "stale" | "stopped",
  Line
> = {
  stopped: {
    en: "I stopped, so I didn’t send the rest.",
    ar: "توقفت، لذلك لم أرسل الباقي.",
  },
  full: {
    en: "This message already carries as many files as it can. Say “send the rest” and I’ll send them.",
    ar: "هذه الرسالة تحمل أقصى عدد من الملفات. قل «أرسل الباقي» وسأرسلها.",
  },
  joined: {
    en: "Someone else just joined, so I didn’t send it. Ask me again.",
    ar: "انضم شخص آخر للتو، لذلك لم أرسله. اطلب مني مرة أخرى.",
  },
  access: {
    en: "I can’t use that file any more, so I didn’t send anything.",
    ar: "لم يعد بإمكاني استخدام ذلك الملف، لذلك لم أرسل شيئاً.",
  },
  failed: {
    en: "I couldn’t send it just now. Ask me again in a moment.",
    ar: "تعذّر الإرسال الآن. اطلب مني مرة أخرى بعد لحظات.",
  },
  stale: {
    en: "The file isn’t the same as the one the first files came from, so I sent nothing. Should I make them all again?",
    ar: "الملف لم يعد كما كان عند إعداد الملفات الأولى، لذلك لم أرسل شيئاً. هل أعدّها كلها من جديد؟",
  },
};

/** The made file did not check out, in this tab when that is known. */
function notChecked(tab: string): Line {
  return tab
    ? {
        en: `I couldn’t check ${tab}, so I haven’t sent the copy.`,
        ar: `لم أستطع التحقق من ${q(tab)}، لذلك لم أرسل النسخة.`,
      }
    : {
        en: "I couldn’t check the copy, so I haven’t sent it.",
        ar: "لم أستطع التحقق من النسخة، لذلك لم أرسلها.",
      };
}

/** Why one thing could not be done, naming the tab and cell. */
function why(problem: Problem, names: readonly string[]): Line {
  const tab = fileWord(problem.tab ?? "");
  const cell = fileWord(problem.cell ?? "");
  const { shown: tabs, more } = few(names);
  const reasons: Record<DeclineReason, Line> = {
    old_format: {
      en: "This is the old spreadsheet format (.xls). Save it as .xlsx and send it again.",
      ar: "هذا بصيغة الجداول القديمة (‎.xls). احفظه بصيغة ‎.xlsx وأرسله مرة أخرى.",
    },
    locked: {
      en: "This file is password-protected. Send me an unprotected copy.",
      ar: "هذا الملف محمي بكلمة مرور. أرسل لي نسخة غير محمية.",
    },
    no_such_tab: {
      en: `${tab ? `There’s no tab called ${tab}.` : "Tell me which tab."}${
        tabs.length ? ` The tabs are ${enList(tabs)}.${unlisted(more).en}` : ""
      }`,
      ar: `${tab ? `لا توجد ورقة باسم ${q(tab)}.` : "حدّد الورقة."}${
        tabs.length
          ? ` الأوراق هي: ${arList(tabs.map(q))}.${unlisted(more).ar}`
          : ""
      }`,
    },
    hidden_tab: {
      en: `${tab} is a hidden tab, so I don’t read or copy it.`,
      ar: `${q(tab)} ورقة مخفية، لذلك لا أقرؤها ولا أنسخها.`,
    },
    empty_tab: {
      en: `There’s nothing in ${tab || "it"} to copy.`,
      ar: tab ? `لا يوجد في ${q(tab)} ما أنسخه.` : "لا يوجد فيه ما أنسخه.",
    },
    formula_without_value: {
      en: `${cell} on ${tab} is a formula with no saved value, so a copy would lose it. Open and save the file in a spreadsheet app, then send it again.`,
      ar: `الخلية ${cell} في ${q(
        tab
      )} صيغة بلا قيمة محفوظة، والنسخة ستفقدها. افتح الملف واحفظه في تطبيق جداول ثم أرسله مرة أخرى.`,
    },
    link_formula: {
      en: `${cell} on ${tab} builds its link with a formula, which a copy can’t keep.`,
      ar: `الخلية ${cell} في ${q(
        tab
      )} تبني رابطها بصيغة، ولا يمكن للنسخة الاحتفاظ به.`,
    },
    unreliable_read: notChecked(tab),
    mismatch: notChecked(tab),
    merged_rows: {
      en: `${tab} has cells merged across rows, so I can’t split its rows apart.`,
      ar: `في ${q(tab)} خلايا مدمجة عبر عدة صفوف، لذلك لا أستطيع فصل صفوفها.`,
    },
    unclear_key: {
      en: `${cell} on ${tab} holds an error where the ID should be. Fix it, then ask me again.`,
      ar: `الخلية ${cell} في ${q(
        tab
      )} فيها خطأ مكان المعرّف. صحّحه ثم اطلب مني مرة أخرى.`,
    },
    bad_header_row: {
      en: `Row ${
        problem.row ?? ""
      } on ${tab} has no column names with rows under them. Tell me another row number.`,
      ar: `الصف ${problem.row ?? ""} في ${q(
        tab
      )} ليس فيه أسماء أعمدة تحتها صفوف. أعطني رقم صف آخر.`,
    },
    too_many_parts: {
      en: "That would make more than 50 files, the most one split makes.",
      ar: "سينتج عن ذلك أكثر من 50 ملفاً، وهو الحد الأقصى للتقسيم الواحد.",
    },
    too_many_cells: {
      en: "Its filled area is bigger than one file can take.",
      ar: "المساحة المستخدمة فيه أكبر مما يتسع له ملف واحد.",
    },
    too_many_tabs: {
      en: "It has more than 50 tabs, the most one file takes.",
      ar: "فيه أكثر من 50 ورقة، وهو الحد الأقصى للملف الواحد.",
    },
    too_big: {
      en: "The new file would be too big for a chat file.",
      ar: "سيكون الملف الجديد أكبر من أن يُرسل في المحادثة.",
    },
    bad_cell: {
      en: `“${cell}” isn’t a cell address.`,
      ar: `${q(cell)} ليس عنوان خلية.`,
    },
    duplicate_cell: {
      en: `${cell} was listed twice, so I changed nothing. Which value do you want?`,
      ar: `ذُكرت الخلية ${cell} مرتين، لذلك لم أغيّر شيئاً. أي قيمة تريد؟`,
    },
    merged_cell: {
      en: `${cell} is inside a merged block. Give me the block’s first cell.`,
      ar: `الخلية ${cell} داخل خلايا مدمجة. أعطني أول خلية فيها.`,
    },
    bad_value: {
      en: `I didn’t get a value ${cell} can take, so I changed nothing.`,
      ar: `لم تصلني قيمة صالحة للخلية ${cell}، لذلك لم أغيّر شيئاً.`,
    },
  };
  return reasons[problem.reason];
}

export function declinedLine(
  problems: readonly Problem[],
  otherTabs: readonly string[],
  tabs: readonly string[]
): Line {
  const lines = problems.slice(0, 3).map((problem) => why(problem, tabs));
  if (otherTabs.length)
    lines.push({
      en: "I can do the other tabs on their own.",
      ar: "يمكنني عمل الأوراق الأخرى وحدها.",
    });
  return join(lines);
}

export const NOT_A_SPREADSHEET: Line = {
  en: "I can only do this with a spreadsheet (.xlsx).",
  ar: "أستطيع فعل ذلك مع ملف جدول (‎.xlsx) فقط.",
};
export const TOO_MANY_CHANGES: Line = {
  en: "That’s too many changes at once. Give me fewer and I’ll do them in turns.",
  ar: "هذه تغييرات كثيرة دفعة واحدة. أعطني عدداً أقل وسأنفذها على دفعات.",
};

/** The reader did not finish: told apart, never guessed. */
export const READER_STOPPED: Record<
  "busy" | "timeout" | "safety_limit" | "other",
  Line
> = {
  busy: {
    en: "I’m busy with other files just now. Ask me again in a moment.",
    ar: "أنا مشغول بملفات أخرى الآن. اطلب مني مرة أخرى بعد لحظات.",
  },
  timeout: {
    en: "It took too long, so I haven’t sent anything.",
    ar: "استغرق الأمر وقتاً طويلاً، لذلك لم أرسل شيئاً.",
  },
  safety_limit: {
    en: "It needs more memory than is safe to use here, so I haven’t sent anything.",
    ar: "يحتاج ذلك إلى ذاكرة أكثر من الحد الآمن هنا، لذلك لم أرسل شيئاً.",
  },
  other: {
    en: "Something stopped part-way, so I haven’t sent anything.",
    ar: "توقف شيء في منتصف العملية، لذلك لم أرسل شيئاً.",
  },
};
