import english from "./en-US/discoverShare";
import arabic from "./ar-SA/discoverShare";

export type ShareWords = typeof english;
export const discoverWords = (locale: string): ShareWords => (locale.toLowerCase().startsWith("ar") ? arabic : english);
