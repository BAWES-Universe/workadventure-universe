import type { firstChatEnglish } from "../en-US/brickFirstChat";

export const firstChatArabic: typeof firstChatEnglish = {
    computer: "لديّ حاسوبي الخاص، فأستطيع العمل حتى في غيابك",
    apps: "بإذنك، أستخدم تطبيقاتك مثل البريد الإلكتروني والتقويم",
    ask: "ما الاسم الذي تحب أن تناديني به؟",
    later: "يمكنك تغييره لاحقًا.",
    names: ["قطرة", "شعاع", "غيمة"],
    type: "اكتب اسمًا",
    save: "حفظ",
    cancel: "إلغاء",
    saved: (name) => `اسمي الآن ${name}.`,
    failed: "تعذّر حفظ الاسم. حاول مرة أخرى.",
    email: "أقرأ بريدك وأكتب مسودات الردود",
    calendar: "أراجع جدولك وأرتّب اجتماعاتك",
    other: "اربط هذا التطبيق لأستخدمه معك",
    connect: "ربط",
    allow: "اسمح لي باستخدامه",
    more: "المزيد من التطبيقات",
    stopped: "توقّف تسجيل الدخول. يمكنك إعادة المحاولة متى شئت.",
    unchecked: "لم أستطع التأكد من نجاح الربط. حاول مرة أخرى.",
    blocked: "لم تفتح نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة وحاول مجددًا.",
    notLet: "تمّ الربط، لكن تعذّر منحي الإذن. حاول مرة أخرى.",
};

// The general chat translations still fall back to English for these first words.
export const arabicWelcome = {
    hello: (brick: string, person?: string | null) =>
        `مرحبًا${
            person?.trim() ? " " + person.trim() : ""
        }، أنا ${brick}، مساعدك الخاص في Universe. اسألني عمّا تريد، أو كلّفني بمهمة، أو أعطني هدفًا أتابعه في غيابك.`,
    suggests: (name: string) => `اقتراحات ${name}`,
    placeholder: "اكتب إجابتك",
    title: "من أين نبدأ؟",
    ideas: { label: "ماذا يمكنك أن تفعل؟", line: "أفكار تساعدك على البدء" },
    goal: { label: "أعطني هدفًا", line: "أخطط له وأتابعه في غيابك" },
    make: { label: "أنشئ Brick آخر", line: "لمهمة محدّدة مثل حفظ وصفاتك" },
};
