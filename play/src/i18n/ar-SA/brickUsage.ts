import type { brickUsage as english } from "../en-US/brickUsage";

export const brickUsage: typeof english = {
    split: (spent: string, held: string) => `المصروف ${spent} · المحجوز ${held}`,
    heading: "استخدامك · لا يراه أحد غيرك",
    open: "فتح الاستخدام",
    key: "إذا استخدمت Brick مفتاح الذكاء الاصطناعي الخاص بك، فلن يُخصم من رصيد Universe AI.",
};

// The original Arabic chat dictionary falls back to English for the Usage page.
// Keep the existing counts, dates and units while localizing the rows the card shares with that page.
export const usageRows = {
    universeAi: () => "Universe AI",
    computer: () => "الحاسوب",
    plenty: () => "المتبقي كثير",
    half: () => "تبقّى النصف تقريبًا",
    low: () => "أوشك على النفاد",
    out: () => "نفد حاليًا",
    fullAgain: ({ when }: { when: string }) => `يتجدد بالكامل في ${when}`,
    computerPlenty: () => "تبقّى أكثر من النصف هذا الشهر",
    computerHalf: () => "تبقّى أقل من النصف هذا الشهر",
    computerLow: () => "أوشك رصيد هذا الشهر على النفاد",
    computerOut: () => "نفد رصيد هذا الشهر",
    startsAgain: ({ day }: { day: string }) => `يتجدد يوم ${day}`,
    askForMore: () => "طلب المزيد",
    asked: () => "تم طلب المزيد",
    askFailed: () => "تعذّر إرسال الطلب. حاول مجددًا.",
    loading: () => "جارٍ تحميل استخدامك…",
    loadFailed: () => "تعذّر تحميل استخدامك.",
    unavailable: () => "الاستخدام غير متاح مؤقتًا",
    repliesOf: ({ available, total }: { available: number; total: number }) =>
        `المتاح من الردود: ${available} من ${total}`,
    repliesOfOne: ({ available }: { available: number }) => `المتاح من الردود: ${available} من 1`,
    repliesIdle: ({ count }: { count: number }) => `الردود المتاحة: ${count}`,
    repliesNone: () => "لا توجد ردود متاحة",
    repliesResets: ({ when }: { when: string }) => `يتجدد في ${when}`,
    repliesInProgress: ({ count }: { count: number }) => `ردود قيد التجهيز: ${count}`,
    windowStartsHours: ({ hours }: { hours: number }) => `تبدأ المدة عند طلب ردّ وتستمر ${hours} ساعة.`,
    windowStarts: () => "تبدأ المدة عند طلب ردّ.",
    extraTwice: ({ day }: { day: string }) => `ضعف المعتاد حتى ${day}`,
    extraTimes: ({ times, day }: { times: number; day: string }) => `${times} أضعاف المعتاد حتى ${day}`,
    noPersonalLimit: ({ day }: { day: string }) => `الردود غير محدودة لك حتى ${day}`,
    noPersonalLimitNoDay: () => "الردود غير محدودة لك حاليًا",
    creditOfTotal: ({ available, total }: { available: string; total: string }) => `المتاح ${available} من ${total}`,
    startingCredit: ({ available, total }: { available: string; total: string }) =>
        `المتاح من رصيد البداية ${available} من ${total}`,
    startingCreditUsedUp: ({ total }: { total: string }) => `نفد رصيد البداية البالغ ${total}`,
    oneTimeCredit: () => "رصيد لمرة واحدة",
    oneTimeCreditUsedUp: () => "رصيد لمرة واحدة لا يتجدد",
    renews: ({ day, time }: { day: string; time: string }) => `يتجدد يوم ${day} الساعة ${time}`,
    renewsNoTime: () => "يتجدد كل شهر",
    inProgress: ({ amount }: { amount: string }) => `${amount} محجوز ولم يُخصم بعد`,
    inProgressTiny: () => "المحجوز أقل من سنت ولم يُخصم بعد",
    lessThanCent: () => "أقل من سنت",
};
