export function doorWords(locale: string) {
    return locale.startsWith("ar")
        ? {
              call: "اتصال",
              callPerson: (name: string) => `اتصل بـ${name}`,
              accepted: "وافقت على الرسالة. يمكنكما الآن تبادل الرسائل.",
              cannotCall: (name: string) => `لا يمكن لـ${name} الاتصال بك.`,
              allow: "السماح بالاتصال",
              who: "من يمكنه الاتصال بك",
              friends: "الأصدقاء",
              also: "ومن سمحت لهم بالاتصال بك",
              nobody: "لا أحد",
              quiet: "لن يرنّ الهاتف في حالتي مشغول وعدم الإزعاج. ستظهر مكالمة فائتة بعد ذلك.",
              list: "المسموح لهم بالاتصال",
              friend: "صديق.",
              other: "ليس صديقًا.",
              person: "مستخدم",
              granted: (when: string) => `سمحت له بالاتصال ${when}`,
              stop: "إيقاف",
              stopPerson: (name: string) => `إيقاف السماح لـ${name} بالاتصال`,
              failed: "تعذّر حفظ التغيير. حاول مرة أخرى.",
          }
        : {
              call: "Call",
              callPerson: (name: string) => `Call ${name}`,
              accepted: "You accepted. You can write to each other now.",
              cannotCall: (name: string) => `${name} can't call you.`,
              allow: "Allow calls",
              who: "Who can call you",
              friends: "Friends",
              also: "And people you tapped Allow calls for",
              nobody: "Nobody",
              quiet: "Busy and Do not disturb never ring. You see a missed call after.",
              list: "Allowed to call",
              friend: "Friend.",
              other: "Not a friend.",
              person: "User",
              granted: (when: string) => `You allowed calls ${when}`,
              stop: "Stop",
              stopPerson: (name: string) => `Stop allowing calls from ${name}`,
              failed: "Couldn't save your change. Try again.",
          };
}

export function allowedWhen(time: number, now: number, locale: string): string {
    const day = new Date(time);
    const today = new Date(now);
    const lang = locale.startsWith("ar") ? "ar" : "en";
    return day.toDateString() === today.toDateString()
        ? new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(0, "day")
        : day.toLocaleDateString(lang, { dateStyle: "medium" });
}
