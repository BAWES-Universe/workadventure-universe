import type { appActivity as english } from "../en-US/appActivity";

export const appActivity: typeof english = {
    sources: "البحث في المصادر",
    web: "البحث في الويب",
    pages: "قراءة الصفحات",
    search: "البحث",
    credit: "رصيد Universe",
    own: "حسابك الخاص",
    fallback: "تعذّر البحث في التطبيق الأول، فجرّب Brick تطبيقًا آخر.",
    failed: "تعذّر التنفيذ",
    uncertain: "لم يتأكد التنفيذ",
    equivalent: (value: string) => `استهلكت هذه المهمة ما يعادل ${value} من رصيد التطبيقات لهذا الشهر.`,
    private: "لا يستهلك حسابك الخاص رصيد Universe.",
    checking: "جارٍ التحقق من الاستخدام…",
    unknown: "النسبة الشهرية غير متاحة.",
    open: "عرض الاستخدام",
    useOwn: "استخدام حسابي الخاص",
    retry: "حاول مجددًا",
};
