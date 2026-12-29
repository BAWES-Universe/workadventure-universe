/** Follow the current viewer language. Every other locale gets the English copy. */
export function slideLabels(locale: string) {
    return locale.startsWith("ar")
        ? {
              language: "ar",
              list: "الشرائح",
              slide: (page: number) => `الشريحة ${page}`,
              count: (count: number) =>
                  count === 1
                      ? "شريحة واحدة"
                      : count === 2
                      ? "شريحتان"
                      : count <= 10
                      ? `${count} شرائح`
                      : `${count} شريحة`,
              progress: (page: number, count: number) => `الشريحة ${page} من ${count}`,
              failed: "لا يمكن فتح هذه الشرائح هنا",
              password: "الملف محمي بكلمة مرور. نزّله لفتحه على جهازك.",
              invalid: "تعذّرت قراءة ملف الشرائح. نزّله وحاول فتحه على جهازك.",
              unsupported: "تحتوي هذه الشرائح على عناصر لا يمكن عرضها هنا. نزّل الملف لفتحه على جهازك.",
              size: "الملف كبير جدًا للعرض هنا. نزّله لفتحه على جهازك.",
              download: "تنزيل",
          }
        : {
              language: "en",
              list: "Slides",
              slide: (page: number) => `Slide ${page}`,
              count: (count: number) => `${count} ${count === 1 ? "slide" : "slides"}`,
              progress: (page: number, count: number) => `Slide ${page} of ${count}`,
              failed: "These slides can't open here",
              password: "The file has a password. Download it to open it on your device.",
              invalid: "The slide file couldn't be read. Download it and try opening it on your device.",
              unsupported:
                  "These slides include content this viewer can't show. Download the file to open it on your device.",
              size: "The file is too large to show here. Download it to open it on your device.",
              download: "Download",
          };
}
