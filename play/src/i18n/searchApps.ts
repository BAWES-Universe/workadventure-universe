import { searchApps as english } from "./en-US/searchApps";
import { searchApps as arabic } from "./ar-SA/searchApps";

export const searchAppsWords = (locale: string | undefined) => (locale === "ar-SA" ? arabic : english);
