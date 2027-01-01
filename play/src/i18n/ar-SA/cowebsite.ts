import type { DeepPartial } from "../DeepPartial";
import type { Translation } from "../i18n-types";

const cowebsite: DeepPartial<Translation["cowebsite"]> = {
    open: "افتح", // open
    close: "أغلق", // close
    bigBlueButton: "Big Blue Button",
    copyLink: "نسخ الرابط",
    openInBrowserTab: "فتح في علامة تبويب بالمتصفح",
    openCount: "المفتوحة: {count}",
    openList: "العناصر المفتوحة",
    closeItem: "إغلاق {name}",
    closeAll: "إغلاق الكل",
    closedItems: "أُغلقت عناصر (العدد: {count})",
    undo: "تراجع",
    sheetHandle: "ارتفاع النافذة: اسحب لتغيير الحجم، أو اسحب لأسفل لإخفائها",
    compactView: "العودة إلى العرض المصغّر",
    fullScreenView: "فتح العرض بملء الشاشة",
    resize: "تغيير الحجم",
};

export default cowebsite;
