import { doesSkill, toDoSkill } from "../Utils/SkillName";
import type { Help, Skill, Topic } from "./model";

const titles: Record<Topic, [string, string, string, string]> = {
    custom: ["A new skill", "مهارة جديدة", "a new skill", "مهارة جديدة"],
    "price-menu": ["Prices a menu", "تسعير قائمة الطعام", "price a menu", "تسعير قائمة الطعام"],
    "invoice-check": ["Checks supplier invoices", "فحص فواتير الموردين", "check invoices", "فحص الفواتير"],
    "shop-sign": ["Draws a shop sign", "رسم لافتة متجر", "draw a shop sign", "رسم لافتة متجر"],
    "event-plan": ["Plans an event", "تخطيط فعالية", "plan an event", "تخطيط فعالية"],
    "stock-check": ["Checks stock", "جرد المخزون", "check stock", "جرد المخزون"],
};

export function words(language: string, now = new Date()) {
    const rtl = language.split("-")[0] === "ar";
    const lang = rtl ? "ar" : "en";
    const number = (n: number) => n.toLocaleString(lang);
    const month = (value: string) => new Date(value).toLocaleString(rtl ? "ar-KW" : "en", { month: "long" });
    // Keep names in their own writing direction, including in a sentence in another language.
    const name = (value: string) => `\u2068${value}\u2069`;
    const week = new Date(now);
    week.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    week.setHours(0, 0, 0, 0);

    function helpTitle(line: Help): string {
        const person = name(line.person);
        if (line.kind === "skill" && line.topic && line.learner) {
            const named = line.topic === "custom" ? line.title : undefined;
            if (named) {
                const to = toDoSkill(named);
                if (rtl) return `علّم ${name(line.learner)} مهارة: ${name(named)}`;
                return to
                    ? `Taught ${name(line.learner)} ${to}`
                    : `Taught ${name(line.learner)} a skill: ${name(named)}`;
            }
            return rtl
                ? `علّم ${name(line.learner)} ${titles[line.topic][3]}`
                : line.topic === "custom"
                ? `Taught ${name(line.learner)} a new skill`
                : `Taught ${name(line.learner)} to ${titles[line.topic][2]}`;
        }
        switch (line.kind) {
            case "app":
                return rtl ? `صنع تطبيقًا لـ${person}` : `Made an app for ${person}`;
            case "page":
                return rtl ? `أنشأ صفحة لـ${person}` : `Made a page for ${person}`;
            case "markdown":
                return rtl ? `كتب مستندًا لـ${person}` : `Wrote a document for ${person}`;
            case "svg":
                return rtl ? `رسم صورة لـ${person}` : `Drew a picture for ${person}`;
            default:
                return "";
        }
    }

    return {
        lang,
        rtl,
        itsPage: rtl ? "صفحته" : "Its page",
        back: rtl ? "رجوع" : "Go back",
        close: rtl ? "إغلاق" : "Close",
        share: rtl ? "مشاركة الصفحة" : "Share page",
        copied: rtl ? "نُسخ الرابط" : "Link copied",
        sharingFailed: rtl ? "تعذّرت مشاركة الرابط. حاول مرة أخرى." : "Couldn’t share this link. Try again.",
        hello: rtl ? "قل مرحبًا" : "Say hi",
        visit: rtl ? "زيارة" : "Visit",
        since: (owner: string, date: string) =>
            !owner.trim()
                ? rtl
                    ? `منذ ${month(date)}.`
                    : `Since ${month(date)}.`
                : rtl
                ? `بريك ${name(owner)} منذ ${month(date)}.`
                : `${name(owner)}’s Brick since ${month(date)}.`,
        madeBy: (maker: string) => (rtl ? `صنعه ${name(maker)}` : `Made by ${name(maker)}`),
        made: (n: number) => (rtl ? `صنع ${number(n)} بريك` : `Made ${number(n)} ${n === 1 ? "Brick" : "Bricks"}`),
        thanks: (n: number) => (rtl ? `الشكر: ${number(n)}` : `${number(n)} thanks`),
        people: (n: number) => (rtl ? `من ${number(n)} أشخاص` : `from ${number(n)} ${n === 1 ? "person" : "people"}`),
        auto: rtl
            ? "تُملأ تلقائيًا من أعمال سبق أن شاركتها. لا شيء من محادثاتك."
            : "Fills in by itself, from work you already shared. Nothing from your chats.",
        audience: rtl ? "من يمكنه رؤيتها" : "Who can see it",
        audienceFor: (brick: string) =>
            rtl ? `من يمكنه رؤية صفحة ${name(brick)}` : `Who can see ${name(brick)}’s page`,
        options: (brick: string) => ({
            visible: rtl
                ? [`من يمكنهم رؤية ${name(brick)}`, "المسجّلون في يونيفرس"]
                : [`People who can see ${name(brick)}`, "Signed in to Universe"],
            friends: rtl ? ["أصدقائي", "من وافقتم على الصداقة معًا"] : ["My friends", "People you both said yes to"],
            onlyMe: rtl ? ["أنا فقط", "لا يستطيع أحد غيري فتحها"] : ["Only me", "Nobody else can open it"],
        }),
        good: rtl ? "يجيد" : "Good at",
        helped: rtl ? "ساعد" : "Helped",
        work: rtl ? "ما صنعه" : "What it made",
        all: (n: number) => (rtl ? `عرض الكل (${number(n)})` : `See all ${number(n)}`),
        less: rtl ? "عرض أقل" : "Show less",
        team: rtl ? "نسخة الفريق" : "Team copy",
        skillTitle: (s: Skill) =>
            s.topic === "custom" && s.title ? (rtl ? s.title : doesSkill(s.title)) : titles[s.topic][rtl ? 1 : 0],
        skillSubtitle: (s: Skill) =>
            s.from
                ? rtl
                    ? `تعلّمها من ${name(s.from)}`
                    : `Learned from ${name(s.from)}`
                : rtl
                ? `علّمها لـ${number(s.taught ?? 0)} بريك`
                : `Taught it to ${number(s.taught ?? 0)} ${s.taught === 1 ? "Brick" : "Bricks"}`,
        helpTitle,
        helpSubtitle: (line: Help) => {
            const when = new Date(line.when) >= week ? (rtl ? "هذا الأسبوع" : "this week") : month(line.when);
            return rtl ? `شكره ${name(line.person)} ${when}` : `${name(line.person)} said thanks, ${when}`;
        },
        hide: rtl ? "إخفاء من الصفحة" : "Hide from the page",
        hidden: rtl ? "مخفي" : "Hidden",
        show: rtl ? "إظهار على الصفحة" : "Show on the page",
        undo: rtl ? "يمكنك إظهاره مرة أخرى في أي وقت." : "You can show it again at any time.",
        empty: rtl ? "لا شيء هنا بعد" : "Nothing here yet",
        emptyBody: (brick: string) =>
            rtl
                ? `تُملأ عندما ينشر ${name(
                      brick
                  )} شيئًا أو يعلّم بريك آخر أو يتلقّى شكرًا. لا أحد غيرك يرى الصفحة الفارغة.`
                : `It fills in when ${name(
                      brick
                  )} publishes something, teaches a Brick or gets a thank you. Nobody else sees an empty page.`,
        unavailable: rtl ? "هذه الصفحة غير متاحة" : "This page isn’t available",
        unavailableBody: rtl ? "قد تكون فارغة أو غير متاحة لك." : "It may be empty, or not open to you.",
        loading: rtl ? "جارٍ فتح الصفحة…" : "Opening the page…",
        failed: rtl ? "تعذّر تحديث الصفحة. حاول مرة أخرى." : "Couldn’t update the page. Try again.",
        retry: rtl ? "حاول مرة أخرى" : "Try again",
    };
}
