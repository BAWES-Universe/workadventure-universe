/**
 * What a visiting Brick tells its owner when a host of the room asked it to leave (game #2406), in the owner's language.
 * Fixed words, no AI call. `left` is also the title of the Orbit notice where there is no chat to say it in.
 */
interface Words {
    left: (brick: string, place: string) => string;
    /** `host` is not said today: the other wording under discussion is "{host} hosts {place} and asked me to leave, ...". */
    why: (place: string, host: string) => string;
    /** Only where it has to wait: `when` is one of the four below. */
    back: (when: string) => string;
    today: (time: string) => string;
    tomorrow: (time: string) => string;
    onDay: (day: string, time: string) => string;
    inHours: (hours: number) => string;
    still: string;
}

const WORDS: Record<string, Words> = {
    en: {
        left: (brick, place) => `${brick} left ${place}`,
        why: (place) => `A host of ${place} asked me to leave, so I went home.`,
        back: (when) => `I can go back there ${when}.`,
        today: (time) => `today at ${time}`,
        tomorrow: (time) => `tomorrow at ${time}`,
        onDay: (day, time) => `on ${day} at ${time}`,
        inHours: (hours) => `in ${hours} ${hours === 1 ? 'hour' : 'hours'}`,
        still: 'We can still talk here any time.',
    },
    ar: {
        left: (brick, place) => `${brick} غادر ${place}`,
        why: (place) => `طلب مني أحد مضيفي ${place} المغادرة، فعدت إلى البيت.`,
        back: (when) => `يمكنني العودة إلى هناك ${when}.`,
        today: (time) => `اليوم الساعة ${time}`,
        tomorrow: (time) => `غدًا الساعة ${time}`,
        onDay: (day, time) => `يوم ${day} الساعة ${time}`,
        inHours: (hours) => `بعد ${hours} ساعة`,
        still: 'ما زال بإمكاننا التحدث هنا في أي وقت.',
    },
    ca: {
        left: (brick, place) => `${brick} ha marxat de ${place}`,
        why: (place) => `Un amfitrió de ${place} m'ha demanat que marxés, així que he tornat a casa.`,
        back: (when) => `Hi puc tornar ${when}.`,
        today: (time) => `avui a les ${time}`,
        tomorrow: (time) => `demà a les ${time}`,
        onDay: (day, time) => `el ${day} a les ${time}`,
        inHours: (hours) => `d'aquí a ${hours} h`,
        still: 'Aquí podem continuar parlant quan vulguis.',
    },
    de: {
        left: (brick, place) => `${brick} hat ${place} verlassen`,
        why: (place) => `Ein Gastgeber von ${place} hat mich gebeten zu gehen, also bin ich nach Hause gegangen.`,
        back: (when) => `Ich kann ${when} wieder dorthin.`,
        today: (time) => `heute um ${time}`,
        tomorrow: (time) => `morgen um ${time}`,
        onDay: (day, time) => `am ${day} um ${time}`,
        inHours: (hours) => `in ${hours} Std.`,
        still: 'Hier können wir jederzeit weiterreden.',
    },
    dsb: {
        left: (brick, place) => `${brick} jo ${place} spušćił`,
        why: (place) => `Góspodaŕ w ${place} jo mě pšosył wótejś, tak som šeł domoj.`,
        back: (when) => `Móžom ${when} tam zasej hyś.`,
        today: (time) => `źinsa w ${time}`,
        tomorrow: (time) => `witśe w ${time}`,
        onDay: (day, time) => `${day} w ${time}`,
        inHours: (hours) => `za ${hours} góź.`,
        still: 'How móžomy pśecej hyšći powědaś.',
    },
    es: {
        left: (brick, place) => `${brick} salió de ${place}`,
        why: (place) => `Un anfitrión de ${place} me pidió que me fuera, así que volví a casa.`,
        back: (when) => `Puedo volver allí ${when}.`,
        today: (time) => `hoy a las ${time}`,
        tomorrow: (time) => `mañana a las ${time}`,
        onDay: (day, time) => `el ${day} a las ${time}`,
        inHours: (hours) => `dentro de ${hours} h`,
        still: 'Aquí podemos seguir hablando cuando quieras.',
    },
    fr: {
        left: (brick, place) => `${brick} a quitté ${place}`,
        why: (place) => `Un hôte de ${place} m'a demandé de partir, alors je suis rentré.`,
        back: (when) => `Je peux y retourner ${when}.`,
        today: (time) => `aujourd'hui à ${time}`,
        tomorrow: (time) => `demain à ${time}`,
        onDay: (day, time) => `le ${day} à ${time}`,
        inHours: (hours) => `dans ${hours} h`,
        still: 'On peut toujours se parler ici.',
    },
    hsb: {
        left: (brick, place) => `${brick} je ${place} wopušćił`,
        why: (place) => `Hospodar w ${place} je mje prosył wotejć, tak sym domoj šoł.`,
        back: (when) => `Móžu ${when} tam zaso hić.`,
        today: (time) => `dźensa w ${time}`,
        tomorrow: (time) => `jutře w ${time}`,
        onDay: (day, time) => `${day} w ${time}`,
        inHours: (hours) => `za ${hours} hodź.`,
        still: 'Tu móžemy přeco hišće rěčeć.',
    },
    it: {
        left: (brick, place) => `${brick} ha lasciato ${place}`,
        why: (place) => `Un host di ${place} mi ha chiesto di andare, così sono tornato a casa.`,
        back: (when) => `Posso tornarci ${when}.`,
        today: (time) => `oggi alle ${time}`,
        tomorrow: (time) => `domani alle ${time}`,
        onDay: (day, time) => `il ${day} alle ${time}`,
        inHours: (hours) => `tra ${hours} h`,
        still: 'Qui possiamo parlare quando vuoi.',
    },
    ja: {
        left: (brick, place) => `${brick}は${place}を出ました`,
        why: (place) => `${place}のホストに退出を頼まれたので、家に帰りました。`,
        back: (when) => `${when}にはまた行けます。`,
        today: (time) => `今日の${time}`,
        tomorrow: (time) => `明日の${time}`,
        onDay: (day, time) => `${day}の${time}`,
        inHours: (hours) => `${hours}時間後`,
        still: 'ここではいつでも話せます。',
    },
    ko: {
        left: (brick, place) => `${brick}이(가) ${place}에서 나갔습니다`,
        why: (place) => `${place}의 호스트가 나가 달라고 해서 집으로 돌아왔어요.`,
        back: (when) => `${when}에 다시 갈 수 있어요.`,
        today: (time) => `오늘 ${time}`,
        tomorrow: (time) => `내일 ${time}`,
        onDay: (day, time) => `${day} ${time}`,
        inHours: (hours) => `${hours}시간 후`,
        still: '여기서는 언제든 이야기할 수 있어요.',
    },
    nl: {
        left: (brick, place) => `${brick} heeft ${place} verlaten`,
        why: (place) => `Een host van ${place} vroeg me te vertrekken, dus ik ben naar huis gegaan.`,
        back: (when) => `Ik kan ${when} weer daarheen.`,
        today: (time) => `vandaag om ${time}`,
        tomorrow: (time) => `morgen om ${time}`,
        onDay: (day, time) => `op ${day} om ${time}`,
        inHours: (hours) => `over ${hours} uur`,
        still: 'We kunnen hier altijd blijven praten.',
    },
    pt: {
        left: (brick, place) => `${brick} saiu de ${place}`,
        why: (place) => `Um anfitrião de ${place} pediu que eu saísse, então voltei para casa.`,
        back: (when) => `Posso voltar lá ${when}.`,
        today: (time) => `hoje às ${time}`,
        tomorrow: (time) => `amanhã às ${time}`,
        onDay: (day, time) => `em ${day} às ${time}`,
        inHours: (hours) => `daqui a ${hours} h`,
        still: 'Aqui podemos continuar conversando quando quiser.',
    },
    zh: {
        left: (brick, place) => `${brick}离开了${place}`,
        why: (place) => `${place}的一位主人请我离开，所以我回家了。`,
        back: (when) => `我${when}可以再去那里。`,
        today: (time) => `今天${time}`,
        tomorrow: (time) => `明天${time}`,
        onDay: (day, time) => `${day}${time}`,
        inHours: (hours) => `${hours}小时后`,
        still: '我们随时都可以在这里聊天。',
    },
};

const wordsFor = (language: string | null | undefined): Words => WORDS[(language ?? '').split('-')[0].toLowerCase()] ?? WORDS.en;

/** The language for dates and clock times. Sorbian has none everywhere, so German stands in; Arabic keeps the same calendar as the rest. */
function formatLocale(language: string | null | undefined): string {
    const tag = language && WORDS[language.split('-')[0].toLowerCase()] ? language : 'en';
    return `${tag.replace(/^(dsb|hsb)\b.*/, 'de-DE')}-u-ca-gregory`;
}

/**
 * When it can come back, on its owner's own clock: "today at", "tomorrow at" or the date. Without a time zone kept for
 * them, how long from now, so no clock is guessed.
 */
export function backWhen(language: string | null | undefined, backAt: string, timeZone: string | null | undefined, now: Date = new Date()): string {
    const words = wordsFor(language);
    const at = new Date(backAt);
    const hours = Math.max(1, Math.round((at.getTime() - now.getTime()) / 3_600_000));
    if (!timeZone) return words.inHours(hours);
    try {
        const locale = formatLocale(language);
        const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone }).format(at);
        const dayNumber = (date: Date) => Date.parse(new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(date)) / 86_400_000;
        const days = dayNumber(at) - dayNumber(now);
        if (days <= 0) return words.today(time);
        if (days === 1) return words.tomorrow(time);
        return words.onDay(new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', timeZone }).format(at), time);
    } catch {
        // A time zone or language this server does not know
        return words.inHours(hours);
    }
}

export function brickLeftWords(
    language: string | null | undefined,
    brick: string,
    host: string,
    place: string,
    wait?: { backAt: string | null | undefined; timeZone?: string | null; now?: Date }
): { line: string; said: string; why: string } {
    const words = wordsFor(language);
    const back = wait?.backAt ? words.back(backWhen(language, wait.backAt, wait.timeZone, wait.now)) : '';
    // Japanese and Chinese put no space between sentences
    const space = /^(ja|zh)/i.test(language ?? '') ? '' : ' ';
    const why = [words.why(place, host), back].filter(Boolean).join(space);
    return { line: words.left(brick, place), why, said: `${why}${space}${words.still}` };
}
