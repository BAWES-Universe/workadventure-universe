import english from "./en-US/discover";
import arabic from "./ar-SA/discover";

export type DiscoverWords = typeof english;
export const discoverWords = (locale: string): DiscoverWords => (locale.startsWith("ar") ? arabic : english);
