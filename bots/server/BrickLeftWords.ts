/**
 * What a visiting Brick tells its owner when a host of the room asked it to leave (game #2406), in the owner's language.
 * Fixed words, no AI call. `left` is also the title of the Orbit notice where there is no chat to say it in.
 */
interface Words {
    left: (brick: string, place: string) => string;
    why: (host: string, place: string) => string;
    still: string;
}

const WORDS: Record<string, Words> = {
    en: {
        left: (brick, place) => `${brick} left ${place}`,
        why: (host, place) => `${host} hosts ${place} and asked me to leave, so I went home.`,
        still: 'We can still talk here any time.',
    },
    ar: {
        left: (brick, place) => `${brick} غادر ${place}`,
        why: (host, place) => `${host} يستضيف ${place} وطلب مني المغادرة، فعدت إلى البيت.`,
        still: 'ما زال بإمكاننا التحدث هنا في أي وقت.',
    },
    ca: {
        left: (brick, place) => `${brick} ha marxat de ${place}`,
        why: (host, place) => `${host} és l'amfitrió de ${place} i m'ha demanat que marxés, així que he tornat a casa.`,
        still: 'Aquí podem continuar parlant quan vulguis.',
    },
    de: {
        left: (brick, place) => `${brick} hat ${place} verlassen`,
        why: (host, place) => `${host} ist Gastgeber von ${place} und hat mich gebeten zu gehen, also bin ich nach Hause gegangen.`,
        still: 'Hier können wir jederzeit weiterreden.',
    },
    dsb: {
        left: (brick, place) => `${brick} jo ${place} spušćił`,
        why: (host, place) => `${host} jo góspodaŕ w ${place} a jo mě pšosył wótejś, tak som šeł domoj.`,
        still: 'How móžomy pśecej hyšći powědaś.',
    },
    es: {
        left: (brick, place) => `${brick} salió de ${place}`,
        why: (host, place) => `${host} es anfitrión de ${place} y me pidió que me fuera, así que volví a casa.`,
        still: 'Aquí podemos seguir hablando cuando quieras.',
    },
    fr: {
        left: (brick, place) => `${brick} a quitté ${place}`,
        why: (host, place) => `${host} est l'hôte de ${place} et m'a demandé de partir, alors je suis rentré.`,
        still: 'On peut toujours se parler ici.',
    },
    hsb: {
        left: (brick, place) => `${brick} je ${place} wopušćił`,
        why: (host, place) => `${host} je hospodar w ${place} a je mje prosył wotejć, tak sym domoj šoł.`,
        still: 'Tu móžemy přeco hišće rěčeć.',
    },
    it: {
        left: (brick, place) => `${brick} ha lasciato ${place}`,
        why: (host, place) => `${host} ospita ${place} e mi ha chiesto di andare, così sono tornato a casa.`,
        still: 'Qui possiamo parlare quando vuoi.',
    },
    ja: {
        left: (brick, place) => `${brick}は${place}を出ました`,
        why: (host, place) => `${place}のホストの${host}さんに退出を頼まれたので、家に帰りました。`,
        still: 'ここではいつでも話せます。',
    },
    ko: {
        left: (brick, place) => `${brick}이(가) ${place}에서 나갔습니다`,
        why: (host, place) => `${place}의 호스트 ${host}님이 나가 달라고 해서 집으로 돌아왔어요.`,
        still: '여기서는 언제든 이야기할 수 있어요.',
    },
    nl: {
        left: (brick, place) => `${brick} heeft ${place} verlaten`,
        why: (host, place) => `${host} is host van ${place} en vroeg me te vertrekken, dus ik ben naar huis gegaan.`,
        still: 'We kunnen hier altijd blijven praten.',
    },
    pt: {
        left: (brick, place) => `${brick} saiu de ${place}`,
        why: (host, place) => `${host} é anfitrião de ${place} e pediu que eu saísse, então voltei para casa.`,
        still: 'Aqui podemos continuar conversando quando quiser.',
    },
    zh: {
        left: (brick, place) => `${brick}离开了${place}`,
        why: (host, place) => `${host}是${place}的主人，请我离开，所以我回家了。`,
        still: '我们随时都可以在这里聊天。',
    },
};

export function brickLeftWords(language: string | null | undefined, brick: string, host: string, place: string): { line: string; said: string; why: string } {
    const words = WORDS[(language ?? '').split('-')[0].toLowerCase()] ?? WORDS.en;
    const why = words.why(host, place);
    return { line: words.left(brick, place), why, said: `${why} ${words.still}` };
}
