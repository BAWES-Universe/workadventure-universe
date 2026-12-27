import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const install: DeepPartial<Translation["install"]> = {
    menuRow: "تثبيت التطبيق",
    menuRowHint: "Universe على شاشتك الرئيسية",
    card: {
        title: "احصل على تطبيق Universe",
        text: "يفتح بضغطة واحدة، بملء الشاشة.",
        install: "تثبيت",
        close: "ليس الآن",
    },
    installed: "Universe على شاشتك الرئيسية",
    guide: {
        close: "إغلاق",
        iphoneSafari: {
            title: "أضف Universe إلى الشاشة الرئيسية",
            step1: "اضغط <b>⋯</b> في شريط المتصفح. في أجهزة iPhone الأقدم: اضغط «مشاركة».",
            step2: "اضغط <b>مشاركة</b>، ثم <b>إضافة إلى الشاشة الرئيسية</b>.",
            step3: "أبقِ <b>فتح كتطبيق ويب</b> مفعّلًا، ثم اضغط <b>إضافة</b>.",
        },
        ipadSafari: {
            title: "أضف Universe إلى الشاشة الرئيسية",
            step1: "اضغط <b>مشاركة</b> في أعلى Safari.",
            step2: "مرّر لأسفل واضغط <b>إضافة إلى الشاشة الرئيسية</b>.",
            step3: "أبقِ <b>فتح كتطبيق ويب</b> مفعّلًا، ثم اضغط <b>إضافة</b>.",
        },
        iosChrome: {
            title: "أضف Universe إلى الشاشة الرئيسية",
            step1: "اضغط <b>مشاركة</b> في أعلى Chrome.",
            step2: "مرّر لأسفل واضغط <b>إضافة إلى الشاشة الرئيسية</b>.",
            step3: "أبقِ <b>فتح كتطبيق ويب</b> مفعّلًا، ثم اضغط <b>إضافة</b>.",
        },
        addToHomeScreen: "إضافة إلى الشاشة الرئيسية",
        alreadyAdded: "سبق أن أضفته؟ افتح Universe من الشاشة الرئيسية.",
        openInSafari: {
            title: "افتح Universe في Safari لتثبيته",
            text: "المتصفح المدمج في هذا التطبيق لا يستطيع إضافة تطبيقات إلى الشاشة الرئيسية. انسخ الرابط وافتح Safari والصقه.",
            copy: "نسخ الرابط",
            copied: "تم نسخ الرابط",
            notNow: "ليس الآن",
        },
        browserMenu: {
            installButton: "تثبيت",
            chromeAndroid: {
                title: "ثبّت Universe من قائمة Chrome",
                step1: "اضغط <b>⋮</b> بجانب شريط العنوان.",
                step2: "اضغط <b>تثبيت التطبيق وإنشاء اختصار</b>.",
                step2Older: "في إصدارات Chrome الأقدم: إضافة إلى الشاشة الرئيسية",
                step3: "اضغط <b>تثبيت</b>.",
            },
            edgeAndroid: {
                title: "ثبّت Universe من قائمة Edge",
                step1: "اضغط <b>≡</b> في شريط Edge بالأسفل.",
                step2: "اضغط <b>إضافة إلى الهاتف</b>.",
                step3: "اضغط <b>تثبيت</b>.",
            },
            samsungAndroid: {
                title: "ثبّت Universe من قائمة المتصفح",
                step1: "اضغط <b>≡</b> في الأسفل.",
                step2: "اضغط <b>إضافة الصفحة إلى</b>، ثم <b>الشاشة الرئيسية</b>.",
                step3: "اضغط <b>تثبيت</b> (أو <b>إضافة</b>).",
            },
            otherAndroid: {
                title: "ثبّت Universe من قائمة متصفحك",
                step1: "افتح قائمة متصفحك.",
                step2: "اضغط <b>تثبيت التطبيق</b> أو <b>إضافة إلى الشاشة الرئيسية</b>.",
                step3: "اضغط <b>تثبيت</b>.",
            },
            chromeDesktop: {
                title: "ثبّت Universe من Chrome",
                step1: "انقر أيقونة <b>التثبيت</b> في طرف شريط العنوان.",
                step2: "انقر <b>تثبيت</b>.",
                noIcon: "لا توجد أيقونة؟ انقر <b>⋮</b>، ثم <b>البث والحفظ والمشاركة</b>، ثم <b>تثبيت Universe</b>.",
            },
            edgeDesktop: {
                title: "ثبّت Universe من Edge",
                step1: "انقر أيقونة <b>التطبيق متاح</b> في طرف شريط العنوان.",
                step2: "انقر <b>تثبيت</b>.",
                noIcon: "لا توجد أيقونة؟ انقر <b>…</b>، ثم <b>التطبيقات</b>، ثم <b>تثبيت هذا الموقع كتطبيق</b>.",
            },
            otherDesktop: {
                title: "ثبّت Universe من متصفحك",
                step1: "ابحث عن أيقونة <b>تثبيت</b> في طرف شريط العنوان، أو افتح قائمة المتصفح.",
                step2: "اختر <b>تثبيت</b>.",
            },
        },
        macSafari: {
            title: "أضف Universe إلى Dock",
            step1: "انقر <b>ملف</b> في شريط القوائم بالأعلى.",
            step2: "انقر <b>إضافة إلى Dock</b>، ثم <b>إضافة</b>.",
            gotIt: "حسنًا",
        },
    },
};

export default install;
