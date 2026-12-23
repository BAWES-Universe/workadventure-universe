import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const you: DeepPartial<Translation["you"]> = {
    title: "أنت في هذه الغرفة",
    close: "إغلاق",
    save: "حفظ",
    saving: "جارٍ الحفظ…",
    retry: "إعادة المحاولة",
    tabs: {
        name: "الاسم",
        avatar: "الصورة الرمزية",
        companion: "الرفيق",
    },
    name: {
        question: "بماذا يناديك الناس؟",
        hint: "يرى كل من في الغرفة هذا الاسم فوق صورتك الرمزية.",
        failed: "لم يُحفظ اسمك، وما زال اسمك كما كان. تحقّق من اتصالك ثم اضغط حفظ مرة أخرى.",
        empty: "اكتب اسمًا",
        tooLong: "الاسم طويل جدًا",
        notValid: "صيغة الاسم غير صحيحة",
    },
    avatar: {
        surprise: "فاجئني",
        build: "اصنع صورتك",
        readyMade: "الجاهزة",
        rotate: "استدر",
        choose: "اختر صورتك الرمزية",
        recent: "ارتديتها مؤخرًا، ومسموحة هنا",
        now: "الآن",
        yours: "صورتك الرمزية",
        collections: "المجموعات",
        parts: {
            body: "الجسم",
            eyes: "العينان",
            hair: "الشعر",
            clothes: "الملابس",
            hat: "القبعة",
            accessory: "الإكسسوار",
        },
        loadError: "تعذّر تحميل الصور الرمزية.",
        failed: "لم تُحفظ صورتك الرمزية، وما زلت ترتدي السابقة. تحقّق من اتصالك ثم اضغط حفظ مرة أخرى.",
        notAllowed: "هذه الصورة الرمزية غير متاحة هنا. اختر غيرها.",
    },
    companion: {
        question: "من يرافقك؟",
        hint: "يتبعك أينما مشيت.",
        none: "بدون",
        loadError: "تعذّر تحميل الرفقاء.",
        failed: "لم يُحفظ رفيقك، وما زال معك السابق. تحقّق من اتصالك ثم اضغط حفظ مرة أخرى.",
        notAllowed: "هذا الرفيق غير متاح هنا. اختر غيره.",
    },
    notShown: "تم الحفظ، لكن من هنا لا يرونه بعد. اضغط حفظ مرة أخرى.",
};

export default you;
