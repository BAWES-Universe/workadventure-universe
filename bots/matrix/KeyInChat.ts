import type { NoteLanguage } from './BotStatusNotes';

/**
 * A key typed to a Brick, in a chat or nearby (Keys for Apps, game #2044). Keys are added on the safe form, never in chat: a key in chat would sit
 * in the conversation, in the model's input and in the Brick's memory. A message that holds something shaped like a key from a
 * known provider is not answered, is not remembered and never reaches the model; the Brick says where keys go instead.
 *
 * The shapes are deliberately narrow (named providers, long bearer tokens). The message box in the game holds back the same shapes before
 * they are sent (play/src/front/Chat/Bricks/Apps/KeyShapes.ts): keep the two lists the same.
 */
const KEY_SHAPES: RegExp[] = [
    /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}\b/,
    // Where a digit is asked for, it keeps a class name or a placeholder from being taken for a key. Each look ahead is
    // bounded, so a long line of look-alikes costs a set amount at each place it is tried.
    /\bsk-(?:proj-|ant-|svcacct-)(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{24,}\b/,
    // A bare `sk-`: one part of it, at least 8 long, mixes letters and digits, which a name made of words does not
    /\bsk-(?=[A-Za-z0-9_-]{0,200}?(?<![A-Za-z0-9])(?=[A-Za-z0-9]{8})(?=[A-Za-z]{0,200}\d)(?=\d{0,200}[A-Za-z]))[A-Za-z0-9_-]{24,}\b/,
    /\bsk_(?=[a-f]{0,200}\d)[a-f0-9]{40,}\b/,
    /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/,
    /\bglpat-(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{20,}/,
    /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bASIA(?=[A-Z]{0,15}\d)[0-9A-Z]{16}\b/,
    /\bxapp-(?=[A-Za-z-]{0,200}\d)[A-Za-z0-9-]{30,}\b/,
    /\bnpm_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{36,}\b/,
    /\bGOCSPX-[A-Za-z0-9_-]{28,}/,
    /\bya29\.[A-Za-z0-9_-]{30,}/,
    /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{30,}/,
    /\bntn_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{40,}\b/,
    /\bsecret_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{43}\b/,
    /\blin_(?:api|oauth)_[A-Za-z0-9]{32,}\b/,
    /\bAIza(?=[A-Za-z_-]{0,200}\d)[A-Za-z0-9_-]{35}/,
    /\b(?:gsk|r8)_(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{30,}\b/,
    /\bxai-(?=[A-Za-z]{0,200}\d)[A-Za-z0-9]{20,}\b/,
    // A Hugging Face token is often letters only, so no digit is asked of it
    /\bhf_[A-Za-z0-9]{30,}\b/,
    /\bwhsec_(?=[A-Za-z+/=]{0,200}\d)[A-Za-z0-9+/=]{24,}/,
    // The header alone is only talk about keys: a key has its body behind it
    /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,300}?[A-Za-z0-9+/]{40}/,
    // A token may be letters only. Words in capitals joined up (YOUR_ACCESS_TOKEN_GOES_HERE) are a placeholder
    /\b[Bb][Ee][Aa][Rr][Ee][Rr]\s+(?!(?:[A-Z]+[_-])+[A-Z]+(?![A-Za-z0-9_~+/=-]|\.[A-Za-z0-9_~+/=-]))[A-Za-z0-9._~+/=-]{24,}/,
];

/** What stands for a key in anything kept for later. */
export const KEY_REMOVED = '[a key was here and is not kept]';

/**
 * The mark for a voice note's words, with the language they were said in where that is not English, so the answer can
 * still be in it. The code is all that is kept of them.
 */
export function keyRemovedMark(language: NoteLanguage): string {
    return language === 'en' ? KEY_REMOVED : `${KEY_REMOVED} (${language})`;
}

/** The language a kept mark carries; undefined for anything that is not a mark with one. */
export function markedLanguage(text: string): NoteLanguage | undefined {
    return (Object.keys(WORDS) as NoteLanguage[]).find((language) => language !== 'en' && text === keyRemovedMark(language));
}

export function holdsAKey(text: string | undefined | null): boolean {
    if (!text) return false;
    // The mark left where a key was taken out still says there was one (a voice note's words, read back from where they are kept)
    return text.includes(KEY_REMOVED) || KEY_SHAPES.some((shape) => shape.test(text));
}

/** How many values of an event are looked at when it is searched for a key without recursion (a Matrix event is at most 64 KB, so it has far fewer values than this; the cap only keeps a hostile one from costing more than a moment). */
const SCAN_BUDGET = 200_000;

/**
 * Whether any text anywhere in `value` (a string, a property NAME, at any depth) holds a key. An explicit stack, so a very deep value cannot blow this function's own stack, and a budget, so a
 * huge one costs a bounded time: past the budget (no real event gets there) the value is refused, as one that could not be looked at.
 */
export function holdsAKeyAnywhere(value: unknown): boolean {
    const stack: unknown[] = [value];
    let seen = 0;
    while (stack.length > 0) {
        const one = stack.pop();
        seen += 1;
        if (seen > SCAN_BUDGET) return true;
        if (typeof one === 'string') {
            if (holdsAKey(one)) return true;
        } else if (Array.isArray(one)) {
            for (const item of one) stack.push(item);
        } else if (typeof one === 'object' && one !== null) {
            for (const [name, item] of Object.entries(one)) {
                if (holdsAKey(name)) return true;
                stack.push(item);
            }
        }
    }
    return false;
}

/** The mark on a kept event that says a key was there. */
export const KEY_REDACTED_FIELD = 'universe.key_redacted';
/** How deep into an event its texts are looked at, and what stands where something deeper was left out. */
const MAX_DEPTH = 8;
const TOO_DEEP = '[nested too deeply to keep]';

/**
 * The event as it may be KEPT (the durable inbox writes it to the shared store before the Brick has looked at it): every text in it that holds a key is replaced, and the content says one
 * was there, so the Brick refuses the message when it is read back as it would have live. An event that holds none is returned as it is.
 */
export function withoutKeys<T>(event: T): T {
    let found = false;
    let trimmed = false;
    const walk = (value: unknown, depth: number): unknown => {
        if (typeof value === 'string') {
            if (!holdsAKey(value)) return value;
            found = true;
            return KEY_REMOVED;
        }
        if (typeof value !== 'object' || value === null) return value;
        // Nothing below the limit is ever kept unchecked: a subtree that deep is left out (a real event is nowhere near it), so the walk's own stack stays bounded and a key hidden down there never reaches the store
        if (depth > MAX_DEPTH) {
            trimmed = true;
            // What is left out is still LOOKED at (without recursion): a key down there is not kept, and the content says one was there, so the Brick refuses the message as it would have live.
            // Clean nested content is only left out, never taken for a key
            if (holdsAKeyAnywhere(value)) found = true;
            return TOO_DEEP;
        }
        if (Array.isArray(value)) return value.map((one) => walk(one, depth + 1));
        const kept: Array<[string, unknown]> = [];
        for (const [name, one] of Object.entries(value)) {
            // The NAME of a property is text too: one that holds a key is left out, with its value, and the content says one was there
            if (holdsAKey(name)) {
                found = true;
                continue;
            }
            kept.push([name, walk(one, depth + 1)]);
        }
        // fromEntries defines each property as its own, whatever its name (a name like `__proto__` is data here)
        return Object.fromEntries(kept);
    };
    const clean = walk(event, 0);
    if (!found) return trimmed ? (clean as T) : event;
    const out = clean as Record<string, unknown>;
    const content = typeof out.content === 'object' && out.content !== null ? (out.content as Record<string, unknown>) : {};
    return { ...out, content: { ...content, [KEY_REDACTED_FIELD]: true } } as T;
}

// One line wherever a key is met, true for typed and spoken alike
const WORDS: Record<NoteLanguage, string> = {
    en: "That looks like a key, so I didn't use it. Please change that key, because anyone who saw or heard it could use it. Keys don't go in chat.",
    ar: "يبدو هذا كمفتاح، لذلك لم أستخدمه. يرجى تغيير ذلك المفتاح، لأن أي شخص رآه أو سمعه يمكنه استخدامه. المفاتيح لا توضع في الدردشة.",
    ca: "Això sembla una clau, així que no l'he fet servir. Canvia aquesta clau, perquè qualsevol que l'hagi vist o sentit podria fer-la servir. Les claus no van al xat.",
    de: "Das sieht nach einem Schlüssel aus, deshalb habe ich ihn nicht verwendet. Bitte ändere den Schlüssel, denn jeder, der ihn gesehen oder gehört hat, könnte ihn nutzen. Schlüssel gehören nicht in den Chat.",
    es: "Eso parece una clave, así que no la usé. Cambia esa clave, porque cualquiera que la haya visto u oído podría usarla. Las claves no van en el chat.",
    fr: "Cela ressemble à une clé : je ne l'ai pas utilisée. Change cette clé, car toute personne qui l'a vue ou entendue pourrait l'utiliser. Les clés ne vont pas dans le chat.",
    it: "Sembra una chiave, quindi non l'ho usata. Cambia quella chiave, perché chiunque l'abbia vista o sentita potrebbe usarla. Le chiavi non vanno nella chat.",
    ja: "これはキーのようなので、使いませんでした。見たり聞いたりした人なら誰でも使えてしまうので、そのキーを新しいものに変更してください。キーはチャットには入力しないでください。",
    ko: "키처럼 보여서 사용하지 않았어요. 보거나 들은 사람은 누구나 쓸 수 있으니 그 키를 새로 바꿔 주세요. 키는 채팅에 입력하지 마세요.",
    nl: "Dat lijkt op een sleutel, dus ik heb hem niet gebruikt. Vervang die sleutel, want iedereen die hem heeft gezien of gehoord kan hem gebruiken. Sleutels horen niet in de chat.",
    pt: "Isso parece uma chave, então não usei. Troque essa chave, porque qualquer pessoa que a tenha visto ou ouvido poderia usá-la. Chaves não vão no chat.",
    zh: "这看起来像是密钥，所以我没有使用它。请更换该密钥，因为任何看到或听到它的人都可能使用它。密钥不要发在聊天里。",
};

/** What the Brick says in the person's language when it meets a key: under a voice message, nearby, to a guest or in a call. */
export function keyInChatReply(language: NoteLanguage): string {
    return WORDS[language] ?? WORDS.en;
}

/** A written key in a direct chat is still there to read, so this line also says to delete it (a voice message has the button). */
const STILL_IN_CHAT: Record<NoteLanguage, string> = {
    en: "That looks like a key, so I didn't use it. The message is still in this chat, though: please delete it and change that key, because anyone who saw or heard it could use it. Keys don't go in chat. Ask me to connect the app and I'll give you a safe form for the new one.",
    ar: "يبدو هذا كمفتاح، لذلك لم أستخدمه. لكن الرسالة ما زالت في هذه الدردشة: يرجى حذفها وتغيير ذلك المفتاح، لأن أي شخص رآها أو سمعها يمكنه استخدامه. المفاتيح لا توضع في الدردشة. اطلب مني ربط التطبيق وسأعطيك نموذجًا آمنًا للمفتاح الجديد.",
    ca: "Això sembla una clau, així que no l'he fet servir. Però el missatge continua en aquest xat: esborra'l i canvia aquesta clau, perquè qualsevol que l'hagi vist o sentit podria fer-la servir. Les claus no van al xat. Demana'm que connecti l'aplicació i et donaré un formulari segur per a la nova.",
    de: "Das sieht nach einem Schlüssel aus, deshalb habe ich ihn nicht verwendet. Die Nachricht steht aber noch in diesem Chat: Lösche sie bitte und ändere den Schlüssel, denn jeder, der ihn gesehen oder gehört hat, könnte ihn nutzen. Schlüssel gehören nicht in den Chat. Bitte mich, die App zu verbinden, dann bekommst du ein sicheres Formular für den neuen.",
    es: "Eso parece una clave, así que no la usé. Pero el mensaje sigue en este chat: bórralo y cambia esa clave, porque cualquiera que la haya visto u oído podría usarla. Las claves no van en el chat. Pídeme que conecte la app y te daré un formulario seguro para la nueva.",
    fr: "Cela ressemble à une clé : je ne l'ai pas utilisée. Mais le message est toujours dans ce chat : supprime-le et change cette clé, car toute personne qui l'a vue ou entendue pourrait l'utiliser. Les clés ne vont pas dans le chat. Demande-moi de connecter l'app et je te donnerai un formulaire sûr pour la nouvelle.",
    it: "Sembra una chiave, quindi non l'ho usata. Ma il messaggio è ancora in questa chat: eliminalo e cambia quella chiave, perché chiunque l'abbia vista o sentita potrebbe usarla. Le chiavi non vanno nella chat. Chiedimi di collegare l'app e ti darò un modulo sicuro per quella nuova.",
    ja: "これはキーのようなので、使いませんでした。ただ、そのメッセージはこのチャットに残っています。見たり聞いたりした人なら誰でも使えてしまうので、メッセージを削除して、そのキーを新しいものに変更してください。キーはチャットには入力しないでください。アプリの接続を頼んでくれれば、新しいキー用の安全なフォームをお渡しします。",
    ko: "키처럼 보여서 사용하지 않았어요. 하지만 그 메시지는 아직 이 채팅에 남아 있어요. 보거나 들은 사람은 누구나 쓸 수 있으니 메시지를 삭제하고 그 키를 새로 바꿔 주세요. 키는 채팅에 입력하지 마세요. 앱을 연결해 달라고 하시면 새 키를 넣을 안전한 양식을 드릴게요.",
    nl: "Dat lijkt op een sleutel, dus ik heb hem niet gebruikt. Het bericht staat wel nog in deze chat: verwijder het en vervang die sleutel, want iedereen die hem heeft gezien of gehoord kan hem gebruiken. Sleutels horen niet in de chat. Vraag me de app te koppelen en je krijgt een veilig formulier voor de nieuwe.",
    pt: "Isso parece uma chave, então não usei. Mas a mensagem continua neste chat: apague-a e troque essa chave, porque qualquer pessoa que a tenha visto ou ouvido poderia usá-la. Chaves não vão no chat. Peça para eu conectar o app e eu te dou um formulário seguro para a nova.",
    zh: "这看起来像是密钥，所以我没有使用它。不过这条消息仍然留在这个聊天里：请删除它并更换该密钥，因为任何看到或听到它的人都可能使用它。密钥不要发在聊天里。请让我连接这个应用，我会给你一个安全的表单来填写新密钥。",
};

export function keyStillInChatReply(language: NoteLanguage): string {
    return STILL_IN_CHAT[language] ?? STILL_IN_CHAT.en;
}

const WHICH_APP: Record<NoteLanguage, string> = {
    en: 'Which app is this key for?',
    ar: 'لأي تطبيق هذا المفتاح؟',
    ca: 'Per a quina aplicació és aquesta clau?',
    de: 'Für welche App ist dieser Schlüssel?',
    es: '¿Para qué app es esta clave?',
    fr: 'Pour quelle app est cette clé ?',
    it: 'Per quale app è questa chiave?',
    ja: 'このキーはどのアプリ用ですか？',
    ko: '이 키는 어떤 앱용인가요?',
    nl: 'Voor welke app is deze sleutel?',
    pt: 'Para qual app é essa chave?',
    zh: '这个密钥是给哪个应用的？',
};

/** What the Brick asks when its owner taps "Safe form": the form is made once the App is known. `locale` is the game's, like "fr-FR". */
export function whichAppReply(locale: unknown): string {
    const language = typeof locale === 'string' ? (locale.slice(0, 2).toLowerCase() as NoteLanguage) : 'en';
    return Object.prototype.hasOwnProperty.call(WHICH_APP, language) ? WHICH_APP[language] : WHICH_APP.en;
}
