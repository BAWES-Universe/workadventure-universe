import { firstChatEnglish } from "./en-US/brickFirstChat";
import { firstChatArabic, arabicWelcome } from "./ar-SA/brickFirstChat";

export const firstChatWords = (locale: string) => (locale === "ar-SA" ? firstChatArabic : firstChatEnglish);
export const firstChatWelcome = (locale: string) => (locale === "ar-SA" ? arabicWelcome : undefined);
