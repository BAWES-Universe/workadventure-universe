import type { PublishState } from "./publishState";

export const sharePictureWords = (locale: string) =>
    locale.startsWith("ar")
        ? {
              title: "هذا ما سيراه الآخرون",
              preparing: "جارٍ إعداد الصورة",
              unavailable: "لا توجد صورة بعد",
              change: "تغيير",
              choose: "اختر الصورة",
              automatic: "صورة البداية",
              moment: "لقطة",
              own: "صورة من جهازك",
              reset: "العودة إلى الاختيار التلقائي",
              done: "تم",
              cancel: "إلغاء",
              back: "رجوع",
              line: "أضف وصفًا قصيرًا",
              changeCover: "تغيير الغلاف",
              editLine: "تغيير الوصف",
              of: "{count} من {max}",
              save: "حفظ",
              suggests: "يقترح {name}",
              use: "استخدام",
              invalid: "اختر صورة بصيغة PNG أو JPEG أو WebP بحجم لا يتجاوز 10 ميغابايت.",
              failed: "تعذر الحفظ. حاول مرة أخرى.",
              previous: "قد تحتفظ التطبيقات الأخرى بالصورة السابقة.",
              stopped: "قد تحتفظ التطبيقات الأخرى بصورة الروابط التي أرسلتها من قبل.",
              saving: "جارٍ الحفظ",
          }
        : {
              title: "This is what people see",
              preparing: "Making the picture",
              unavailable: "No picture yet",
              change: "Change",
              choose: "Pick the picture",
              automatic: "Title screen",
              moment: "Moment",
              own: "Your own",
              reset: "Back to automatic",
              done: "Done",
              cancel: "Cancel",
              back: "Back",
              line: "Add a short description",
              changeCover: "Change cover",
              editLine: "Change the description",
              of: "{count} of {max}",
              save: "Save",
              suggests: "{name} suggests",
              use: "Use",
              invalid: "Choose a PNG, JPEG or WebP picture up to 10 MB.",
              failed: "Couldn’t save. Try again.",
              previous: "Other apps may keep the earlier picture.",
              stopped: "Links you already sent may keep their picture in other apps.",
              saving: "Saving",
          };

export const publicVersion = (state: PublishState, latest: number) =>
    state.kind === "published" ? state.version : latest;

export function characters(input: string): number {
    const Segmenter = (
        Intl as unknown as {
            Segmenter?: new (language: undefined, settings: { granularity: "grapheme" }) => {
                segment: (text: string) => Iterable<unknown>;
            };
        }
    ).Segmenter;
    return Segmenter
        ? [...new Segmenter(undefined, { granularity: "grapheme" }).segment(input)].length
        : Array.from(input).length;
}

export async function ownPicture(file: File): Promise<string> {
    if (
        file.size === 0 ||
        file.size > 10 * 1024 * 1024 ||
        !["image/png", "image/jpeg", "image/webp"].includes(file.type)
    )
        throw new Error("invalid_picture");
    const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
    const magic = Array.from(header)
        .map((n) => String.fromCharCode(n))
        .join("");
    if (
        !(file.type === "image/png" && magic.startsWith("\x89PNG\r\n\x1a\n")) &&
        !(file.type === "image/jpeg" && magic.startsWith("\xff\xd8\xff")) &&
        !(file.type === "image/webp" && magic.startsWith("RIFF") && magic.endsWith("WEBP"))
    )
        throw new Error("invalid_picture");
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
            typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("invalid_picture"));
        reader.onerror = reader.onabort = () => reject(new Error("invalid_picture"));
        reader.readAsDataURL(file);
    });
}
