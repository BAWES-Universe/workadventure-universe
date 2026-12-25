// Builds the compact emoji list the chat's emoji panel loads, so that no outside site is asked for it.
//
//   node play/scripts/build-emoji-data.mjs
//
// The emoji, their English names and search words come from emojibase. The names a person types between colons
// follow the lists people already know. Discord's comes first (its names are JoyPixels'), and its first name is the
// one shown. Slack's (iamcal) and GitHub's names work too, so :poop:, :shit: and :hankey: all give the same emoji.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as discordGroups from "discord-emoji";

const require = createRequire(import.meta.url);
const preset = (name) =>
    JSON.parse(readFileSync(require.resolve(`emoji-picker-element-data/en/${name}/data.json`), "utf8"));

/** Lists differ on whether they write the "show as an emoji" mark (U+FE0F), so it is left out when matching. */
const bare = (emoji) => emoji.replace(/\uFE0F/g, "");

/** Component emoji (skin tone and hair swatches) are not offered on their own. */
const COMPONENT_GROUP = 2;

const base = preset("emojibase")
    .filter((entry) => entry.group !== undefined && entry.group !== COMPONENT_GROUP)
    .sort((a, b) => a.order - b.order);

const namesOf = new Map(base.map((entry) => [bare(entry.emoji), []]));
const taken = new Set();

/** The bare two-letter country codes that Slack and GitHub accept for a flag. Other flags are :flag_xx:. */
const COUNTRY_CODES = new Set(["cn", "de", "es", "fr", "gb", "it", "jp", "kr", "ru", "us"]);
const isFlag = (emoji) => /^\p{Regional_Indicator}{2}$/u.test(emoji);

/** A name belongs to one emoji only: the first list that gives it wins. Names use underscores, not hyphens. */
function give(emoji, listed) {
    const names = namesOf.get(bare(emoji));
    // Plain letters, so every name can be typed on any keyboard (:pinata:, not :piñata:).
    const plain = listed.normalize("NFD").replace(/\p{Diacritic}/gu, "");
    const name = plain.length > 2 ? plain.replace(/-/g, "_") : plain;
    if (!names || taken.has(name) || /\s|:/.test(name)) return;
    if (isFlag(emoji) && name.length === 2 && !COUNTRY_CODES.has(name)) return;
    taken.add(name);
    names.push(name);
}

const giveList = (list) => {
    for (const entry of preset(list)) {
        for (const name of entry.shortcodes ?? []) give(entry.emoji, name);
    }
};

// Every emoji's Discord main name first, so that no other list's spelling takes it.
const discord = Object.values(discordGroups).flatMap((group) => Object.entries(group));
for (const [name, emoji] of discord) if (namesOf.get(bare(emoji))?.length === 0) give(emoji, name);
for (const [name, emoji] of discord) give(emoji, name);
for (const list of ["joypixels", "iamcal", "github"]) giveList(list);
// The newest emoji may be on none of those lists yet: emojibase names them.
for (const entry of preset("emojibase")) {
    if (namesOf.get(bare(entry.emoji))?.length === 0)
        for (const name of entry.shortcodes ?? []) give(entry.emoji, name);
}

const rows = base.map((entry) => {
    const names = namesOf.get(bare(entry.emoji));
    if (names.length === 0) throw new Error(`No name for ${entry.emoji} (${entry.annotation})`);
    const words = new Set([...(entry.tags ?? []), ...(entry.emoticon ? [entry.emoticon].flat() : [])]);
    const row = [
        entry.emoji,
        entry.group,
        entry.version,
        entry.annotation,
        names.join(" "),
        [...words].join(" ").toLowerCase(),
    ];
    // The five skin tones, lightest first. An emoji with two people keeps the same tone for both.
    const skins = [1, 2, 3, 4, 5].map((tone) => entry.skins?.find((skin) => skin.tone === tone));
    if (skins.every(Boolean)) {
        row.push(skins.map((skin) => skin.emoji));
        // The tones can be newer than the emoji itself (🤝 is old, 🤝🏽 is not): a device can have one without them.
        const release = Math.max(...skins.map((skin) => skin.version));
        if (release > entry.version) row.push(release);
    }
    return row;
});

const out = new URL("../src/front/Components/EmojiPicker/emojiData.json", import.meta.url);
writeFileSync(out, JSON.stringify(rows) + "\n");
console.info(`${rows.length} emoji, ${taken.size} names`);
