import type { brickJobs as english } from "../en-US/brickJobs";
import type { Translations } from "../i18n-types";

export const brickJobs: typeof english = {
    heading: "على حاسوبي",
    open: "فتح المهام",
    at: (time: string) => `المهام في ${time}`,
};

// The Arabic dictionary still falls back to English for the jobs sheet. Supply the same row templates here.
export const jobRows = {
    untitledJob: "مهمتك",
    rowWorking: "قيد التنفيذ · {step}",
    rowWaking: "قيد التنفيذ · {step}",
    rowPaused: "متوقفة مؤقتًا · حُفظ التقدم ولا يُستهلك وقت الحاسوب",
    rowPausedMonth: "متوقفة مؤقتًا · نفد وقت الحاسوب لهذا الشهر",
    rowPausedRule: "متوقفة مؤقتًا · بلغت حد الإنفاق الذي حددته",
    rowComesBack: "متوقفة مؤقتًا · ستُستأنف تلقائيًا بعد المهمة الحالية",
    rowNext: "التالية في قائمة الانتظار",
    rowInLine: "في انتظار دورها",
    rowUsedUp: "في الانتظار · نفد وقت الحاسوب لهذا الشهر",
    rowBusy: "في انتظار حاسوب متاح",
    barAskYou: "بانتظارك · {what}",
    waitingDetails: "بياناتك",
    waitingSignin: "تسجيل دخولك",
    waitingUpload: "مستندك",
    waitingPay: "دفعك",
    waitingSubmit: "موافقتك على الإرسال",
    waitingAnswer: "إجابتك",
    stepOf: "الخطوة {done} من {total}",
    gettingReady: "جارٍ التجهيز",
    withFiles: "عدد الملفات: {count}",
} satisfies Partial<Translations["chat"]["brick"]["computer"]>;
