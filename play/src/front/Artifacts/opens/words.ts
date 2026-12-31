import type { RangeKey } from "./opens";

// Use Gregorian calendar labels for Orbit's pre-bucketed local days. A viewer in another zone
// must see those same days. UTC here prevents the browser shifting midnight to the day before.
export function words(locale: string) {
    const ar = locale.toLowerCase().startsWith("ar");
    const language = ar ? "ar-EG" : "en-US";
    const number = new Intl.NumberFormat(language);
    const date = (key: string, options: Intl.DateTimeFormatOptions) =>
        new Intl.DateTimeFormat(language, { timeZone: "UTC", ...options }).format(new Date(key + "T00:00:00Z"));
    const ranges = ar
        ? { "7": "٧ أيام", "30": "٣٠ يومًا", all: "الكل" }
        : { "7": "7 days", "30": "30 days", all: "All" };
    const opened = ar ? "مرات الفتح" : "Times opened";
    const format = (value: number, capped = false) =>
        (capped ? (ar ? "على الأقل " : "At least ") : "") + number.format(value);
    return {
        language,
        dir: ar ? ("rtl" as const) : ("ltr" as const),
        ranges,
        opened,
        format,
        eye: (title: string, count: string) => [title, opened, ranges["7"], count].join(" · "),
        back: ar ? "العودة إلى أعمالك" : "Back to Your artifacts",
        people: ar ? "أشخاص بحساب" : "Signed-in people",
        sources: ar ? "من أين" : "Where from",
        game: ar ? "داخل يونيفرس" : "In Universe",
        link: ar ? "من الرابط" : "From the link",
        fewer: ar ? "أقل من ٥" : "Fewer than 5",
        small: ar
            ? "مع هذا العدد القليل، قد تكشف التفاصيل هويتهم. تظهر التفاصيل عندما يفتحه ٥ أشخاص أو أكثر."
            : "With so few people, more detail could show who they are. It appears once 5 or more have opened it.",
        limited: ar
            ? "بعض التفاصيل مخفية لحماية خصوصية المجموعات الصغيرة."
            : "Some details are hidden to protect small groups.",
        hidden: ar ? "مخفي" : "Hidden",
        withheld: ar
            ? "نخفي بعض الأرقام حتى لا تكشف مقارنة الفترات هوية من فتحه."
            : "Some numbers are hidden so comparing ranges can’t reveal who opened it.",
        privacy: ar ? "ترى العدد فقط، ولا ترى من هم." : "You see how many, never who.",
        capped: ar
            ? "في الدقائق المزدحمة جدًا نتوقف عن العد، لذلك قد يكون العدد الفعلي أكبر."
            : "On very busy minutes we stop counting, so the real number can be higher.",
        since: (key: string) => (ar ? "بدأ العد في " : "Counting since ") + date(key, { dateStyle: "medium" }),
        date: (key: string, range: RangeKey, full = false) => {
            if (range === "all") return date(key, full ? { month: "long", year: "numeric" } : { month: "short" });
            if (full) return date(key, { dateStyle: "long" });
            return date(key, range === "7" ? { weekday: "short" } : { day: "numeric", month: "short" });
        },
        loading: ar ? "جارٍ تحميل الأرقام…" : "Loading opens…",
        failed: ar ? "تعذّر تحميل الأرقام." : "We couldn’t load opens.",
        retry: ar ? "حاول مرة أخرى" : "Try again",
    };
}
