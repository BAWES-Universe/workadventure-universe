import type { BotConfiguration } from '../server/AdminApiService';
import type { ReplyLimitReached } from '../ai/types';
import { REFUSALS_BEFORE_NOTICE, UNKNOWN_PROVIDER, hasWayOut, reasonLine, type KeyFailReason } from '../ai/keyRefusal';

/**
 * Plain notes a bot leaves in a direct chat when it can't answer, so nobody mistakes a resting or deleted bot for a
 * bug. The game draws them as a status card from the `universe.bot_status` field; other Matrix apps show the body.
 * Notes follow the language of the person's message, guessed offline from its script and common words.
 */

export const BOT_STATUS_KEY = 'universe.bot_status';

/** What a person sees about a bot before they write: the chat header and the People list. */
export type BotAvailability = 'online' | 'resting' | 'unready' | 'gone';

/**
 * Why the bot left a note instead of an answer. `unsure` (GPT's seventh note G2): its server went away in the middle of an answer that had begun paid work, and no reply that names the message
 * proves the answer got out; some of the work may be done, so the person is asked to check before sending it again (FINAL words: Fable, 23 Nov, under Khalid's delegation).
 */
export type BotNoteState = 'resting' | 'unready' | 'trouble' | 'unsure' | 'gone' | 'no_access' | 'limited';

export type NoteLanguage = 'en' | 'ar' | 'ca' | 'de' | 'es' | 'fr' | 'it' | 'ja' | 'ko' | 'nl' | 'pt' | 'zh';

export function availabilityOf(config: BotConfiguration | null): BotAvailability {
    if (!config) return 'gone';
    if (config.enabled === false) return 'resting';
    if (!config.aiProviderRef) return 'unready';
    return 'online';
}

interface NoteWords {
    /** Short heading on the game's card. */
    title: string;
    /** The sentence itself. `{name}` is the bot's name. */
    text: string;
    /** Opening for apps without the card, when the sentence does not already name the bot. */
    lead?: string;
}

const NOTES: Record<NoteLanguage, Record<BotNoteState, NoteWords>> = {
    en: {
        resting: { title: 'Resting', lead: '{name} is resting.', text: "The Brick's owner turned it off for now, so it can't reply until it's back on." },
        unready: { title: 'Not ready yet', lead: "{name} isn't ready to chat yet.", text: "The Brick's owner still needs to finish setting it up. Try again another day." },
        trouble: { title: "Couldn't answer", text: "{name} couldn't answer that just now. Send it again in a minute." },
        unsure: { title: "Cut off", text: "{name} was cut off while answering, so some of the work may already be done. Nothing is sent again by itself. Check first, and send it again only if you still need it." },
        gone: { title: 'Gone', text: "{name} isn't around anymore. The Brick was removed, so this chat is closed." },
        no_access: { title: "Can't chat", text: "You can chat with {name} once you can visit the Brick's room." },
        limited: { title: "Can't chat", text: "{name}'s owner limits who can message it." },
    },
    ar: {
        resting: { title: 'في استراحة', lead: '{name} في استراحة.', text: 'أوقف صاحب الـ Brick تشغيله مؤقتًا، لذلك لا يستطيع الرد حتى يعود.' },
        unready: { title: 'ليس جاهزًا بعد', lead: '{name} ليس جاهزًا للدردشة بعد.', text: 'ما زال على صاحب الـ Brick إكمال إعداده. حاول مرة أخرى في يوم آخر.' },
        trouble: { title: 'تعذّر الرد', text: 'لم يتمكن {name} من الرد على ذلك الآن. أرسلها مرة أخرى بعد دقيقة.' },
        unsure: { title: "انقطع الرد", text: "انقطع {name} أثناء الرد، وربما اكتمل جزء من العمل. لن يُعاد إرسال شيء تلقائيًا. تحقّق أولًا، ولا ترسلها مرة أخرى إلا إذا كنت ما زلت بحاجة إليها." },
        gone: { title: 'غادر', text: '{name} لم يعد موجودًا. تمت إزالة الـ Brick، لذلك أُغلقت هذه الدردشة.' },
        no_access: { title: 'لا يمكن الدردشة', text: 'يمكنك الدردشة مع {name} عندما تتمكن من زيارة غرفة الـ Brick.' },
        limited: { title: 'لا يمكن الدردشة', text: 'يحدد صاحب {name} من يمكنه مراسلته.' },
    },
    ca: {
        resting: { title: 'Descansant', lead: '{name} està descansant.', text: "El propietari del Brick l'ha apagat de moment, així que no pot respondre fins que torni a estar actiu." },
        unready: { title: 'Encara no està a punt', lead: '{name} encara no està a punt per xatejar.', text: "El propietari del Brick encara ha d'acabar de configurar-lo. Torna-ho a provar un altre dia." },
        trouble: { title: 'No ha pogut respondre', text: "{name} no ha pogut respondre ara mateix. Torna a enviar-ho d'aquí a un minut." },
        unsure: { title: "S'ha tallat", text: "{name} s'ha tallat mentre responia, així que potser una part de la feina ja està feta. No es torna a enviar res automàticament. Comprova-ho primer i torna a enviar-ho només si encara et cal." },
        gone: { title: "Se n'ha anat", text: "{name} ja no hi és. El Brick s'ha eliminat, així que aquest xat està tancat." },
        no_access: { title: 'No pots xatejar', text: 'Podràs xatejar amb {name} quan puguis visitar la sala del Brick.' },
        limited: { title: 'No pots xatejar', text: 'El propietari de {name} limita qui li pot enviar missatges.' },
    },
    de: {
        resting: { title: 'Pause', lead: '{name} macht gerade Pause.', text: 'Der Besitzer des Bricks hat ihn vorerst ausgeschaltet, deshalb kann er erst antworten, wenn er wieder an ist.' },
        unready: { title: 'Noch nicht bereit', lead: '{name} ist noch nicht bereit zum Chatten.', text: 'Der Besitzer des Bricks muss ihn noch fertig einrichten. Versuch es an einem anderen Tag noch einmal.' },
        trouble: { title: 'Keine Antwort', text: '{name} konnte gerade nicht antworten. Schick die Nachricht in einer Minute noch einmal.' },
        unsure: { title: "Unterbrochen", text: "{name} wurde beim Antworten unterbrochen, ein Teil der Arbeit ist also vielleicht schon erledigt. Nichts wird von selbst noch einmal gesendet. Schau erst nach und schick die Nachricht nur dann noch einmal, wenn du sie noch brauchst." },
        gone: { title: 'Weg', text: '{name} ist nicht mehr da. Der Brick wurde entfernt, deshalb ist dieser Chat geschlossen.' },
        no_access: { title: 'Kein Chat möglich', text: 'Du kannst mit {name} chatten, sobald du den Raum des Bricks besuchen kannst.' },
        limited: { title: 'Kein Chat möglich', text: 'Der Besitzer von {name} legt fest, wer ihm schreiben kann.' },
    },
    es: {
        resting: { title: 'Descansando', lead: '{name} está descansando.', text: 'El dueño del Brick lo ha apagado por ahora, así que no puede responder hasta que vuelva a estar activo.' },
        unready: { title: 'Aún no está listo', lead: '{name} aún no está listo para chatear.', text: 'El dueño del Brick todavía tiene que terminar de configurarlo. Inténtalo otro día.' },
        trouble: { title: 'No pudo responder', text: '{name} no pudo responder a eso ahora mismo. Envíalo de nuevo en un minuto.' },
        unsure: { title: "Se cortó", text: "{name} se cortó mientras respondía, así que puede que parte del trabajo ya esté hecho. Nada se vuelve a enviar por sí solo. Compruébalo primero y envíalo de nuevo solo si todavía lo necesitas." },
        gone: { title: 'Se fue', text: '{name} ya no está. El Brick fue eliminado, así que este chat está cerrado.' },
        no_access: { title: 'No puedes chatear', text: 'Podrás chatear con {name} cuando puedas visitar la sala del Brick.' },
        limited: { title: 'No puedes chatear', text: 'El dueño de {name} limita quién puede escribirle.' },
    },
    fr: {
        resting: { title: 'En pause', lead: '{name} est en pause.', text: "Le propriétaire du Brick l'a désactivé pour le moment, il ne peut donc pas répondre avant d'être réactivé." },
        unready: { title: 'Pas encore prêt', lead: "{name} n'est pas encore prêt à discuter.", text: 'Le propriétaire du Brick doit encore finir de le configurer. Réessayez un autre jour.' },
        trouble: { title: 'Pas de réponse', text: "{name} n'a pas pu répondre pour l'instant. Renvoyez votre message dans une minute." },
        unsure: { title: "Interrompu", text: "{name} a été interrompu pendant sa réponse, une partie du travail est donc peut-être déjà faite. Rien n'est renvoyé automatiquement. Vérifiez d'abord, et ne renvoyez votre message que si vous en avez encore besoin." },
        gone: { title: 'Parti', text: "{name} n'est plus là. Le Brick a été supprimé, cette discussion est donc fermée." },
        no_access: { title: 'Discussion impossible', text: 'Vous pourrez discuter avec {name} dès que vous pourrez visiter la salle du Brick.' },
        limited: { title: 'Discussion impossible', text: 'Le propriétaire de {name} limite qui peut lui écrire.' },
    },
    it: {
        resting: { title: 'In pausa', lead: '{name} è in pausa.', text: "Il proprietario del Brick l'ha spento per ora, quindi non può rispondere finché non torna attivo." },
        unready: { title: 'Non ancora pronto', lead: '{name} non è ancora pronto a chattare.', text: 'Il proprietario del Brick deve ancora finire di configurarlo. Riprova un altro giorno.' },
        trouble: { title: 'Nessuna risposta', text: '{name} non è riuscito a rispondere in questo momento. Rimanda il messaggio tra un minuto.' },
        unsure: { title: "Interrotto", text: "{name} è stato interrotto mentre rispondeva, quindi parte del lavoro potrebbe essere già fatta. Niente viene rimandato da solo. Controlla prima e rimanda il messaggio solo se ti serve ancora." },
        gone: { title: 'Andato via', text: "{name} non c'è più. Il Brick è stato rimosso, quindi questa chat è chiusa." },
        no_access: { title: 'Chat non disponibile', text: 'Potrai chattare con {name} quando potrai visitare la stanza del Brick.' },
        limited: { title: 'Chat non disponibile', text: 'Il proprietario di {name} limita chi può scrivergli.' },
    },
    ja: {
        resting: { title: 'お休み中', lead: '{name}はお休み中です。', text: 'Brickのオーナーが一時的にオフにしているため、オンに戻るまで返信できません。' },
        unready: { title: '準備中', lead: '{name}はまだチャットの準備ができていません。', text: 'Brickのオーナーがまだ設定を終えていません。別の日にもう一度お試しください。' },
        trouble: { title: '返信できませんでした', text: '{name}は今は返信できませんでした。1分後にもう一度送ってください。' },
        unsure: { title: "途中で中断されました", text: "{name}は返信の途中で中断されたため、作業の一部はすでに完了している可能性があります。自動で再送されることはありません。まず確認し、まだ必要な場合だけもう一度送ってください。" },
        gone: { title: 'いなくなりました', text: '{name}はもういません。Brickが削除されたため、このチャットは終了しました。' },
        no_access: { title: 'チャットできません', text: 'Brickのルームを訪れられるようになると、{name}とチャットできます。' },
        limited: { title: 'チャットできません', text: '{name}のオーナーが、メッセージを送れる人を制限しています。' },
    },
    ko: {
        resting: { title: '휴식 중', lead: '{name}은(는) 휴식 중이에요.', text: 'Brick 주인이 잠시 꺼 두어서 다시 켜질 때까지 답할 수 없어요.' },
        unready: { title: '아직 준비 중', lead: '{name}은(는) 아직 채팅할 준비가 안 됐어요.', text: 'Brick 주인이 아직 설정을 마치지 않았어요. 다른 날 다시 시도해 주세요.' },
        trouble: { title: '답하지 못했어요', text: '{name}이(가) 지금은 답하지 못했어요. 1분 뒤에 다시 보내 주세요.' },
        unsure: { title: "도중에 끊겼어요", text: "{name}이(가) 답하는 도중에 끊겨서, 작업 일부는 이미 끝났을 수 있어요. 자동으로 다시 보내지지는 않아요. 먼저 확인하고, 아직 필요할 때만 다시 보내 주세요." },
        gone: { title: '떠났어요', text: '{name}은(는) 이제 없어요. Brick이 삭제되어 이 채팅은 닫혔어요.' },
        no_access: { title: '채팅할 수 없어요', text: 'Brick의 방에 갈 수 있게 되면 {name}와(과) 채팅할 수 있어요.' },
        limited: { title: '채팅할 수 없어요', text: '{name}의 주인이 메시지를 보낼 수 있는 사람을 제한하고 있어요.' },
    },
    nl: {
        resting: { title: 'Rust', lead: '{name} rust even.', text: 'De eigenaar van de Brick heeft hem voorlopig uitgezet, dus hij kan pas antwoorden als hij weer aan staat.' },
        unready: { title: 'Nog niet klaar', lead: '{name} is nog niet klaar om te chatten.', text: 'De eigenaar van de Brick moet hem nog verder instellen. Probeer het een andere dag opnieuw.' },
        trouble: { title: 'Geen antwoord', text: '{name} kon daar nu niet op antwoorden. Stuur het over een minuut opnieuw.' },
        unsure: { title: "Onderbroken", text: "{name} werd onderbroken tijdens het antwoorden, dus een deel van het werk is misschien al gedaan. Er wordt niets vanzelf opnieuw verstuurd. Kijk het eerst na en stuur het alleen opnieuw als je het nog nodig hebt." },
        gone: { title: 'Weg', text: '{name} is er niet meer. De Brick is verwijderd, dus deze chat is gesloten.' },
        no_access: { title: 'Chatten kan niet', text: 'Je kunt met {name} chatten zodra je de ruimte van de Brick kunt bezoeken.' },
        limited: { title: 'Chatten kan niet', text: 'De eigenaar van {name} bepaalt wie het berichten kan sturen.' },
    },
    pt: {
        resting: { title: 'Descansando', lead: '{name} está descansando.', text: 'O dono do Brick desligou ele por enquanto, então ele não pode responder até voltar.' },
        unready: { title: 'Ainda não está pronto', lead: '{name} ainda não está pronto para conversar.', text: 'O dono do Brick ainda precisa terminar de configurá-lo. Tente outro dia.' },
        trouble: { title: 'Não conseguiu responder', text: '{name} não conseguiu responder agora. Envie de novo daqui a um minuto.' },
        unsure: { title: "Interrompido", text: "{name} foi interrompido enquanto respondia, então parte do trabalho talvez já esteja feita. Nada é enviado de novo sozinho. Confira primeiro e envie de novo só se ainda precisar." },
        gone: { title: 'Saiu', text: '{name} não está mais por aqui. O Brick foi removido, então esta conversa está encerrada.' },
        no_access: { title: 'Não dá para conversar', text: 'Você poderá conversar com {name} quando puder visitar a sala do Brick.' },
        limited: { title: 'Não dá para conversar', text: 'O dono de {name} limita quem pode enviar mensagens.' },
    },
    zh: {
        resting: { title: '休息中', lead: '{name}正在休息。', text: 'Brick 的主人暂时关闭了它，所以在重新开启之前它无法回复。' },
        unready: { title: '尚未准备好', lead: '{name}还没准备好聊天。', text: 'Brick 的主人还需要完成设置。请改天再试。' },
        trouble: { title: '暂时无法回答', text: '{name}刚才没能回答。请一分钟后再发一次。' },
        unsure: { title: "回答中断", text: "{name}在回答时中断了，所以部分工作可能已经完成。系统不会自动重发。请先确认，仍有需要时再发一次。" },
        gone: { title: '已离开', text: '{name}已经不在了。这个 Brick 已被删除，所以此聊天已关闭。' },
        no_access: { title: '无法聊天', text: '当你可以访问 Brick 的房间时，就能和{name}聊天了。' },
        limited: { title: '无法聊天', text: '{name}的主人限制了谁可以给它发消息。' },
    },
};

/** Frequent short words per Latin-script language. A message needs at least one to count. */
const COMMON_WORDS: Record<'en' | 'ca' | 'de' | 'es' | 'fr' | 'it' | 'nl' | 'pt', string[]> = {
    en: ['the', 'and', 'you', 'are', 'is', 'what', 'where', 'how', 'hello', 'hi', 'hey', 'please', 'thanks', 'can', 'do', 'my', 'me', 'i', 'it', 'this', 'there', 'around', 'yes', 'no'],
    ca: ['hola', 'bon', 'dia', 'gràcies', 'amb', 'per', 'i', 'el', 'els', 'què', 'ets', 'estàs', 'molt', 'si', 'jo', 'tu', 'aquí', 'ara', 'com', 'on', 'puc'],
    de: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'ich', 'du', 'bist', 'wie', 'wo', 'was', 'hallo', 'danke', 'bitte', 'ja', 'nein', 'mit', 'ein', 'eine', 'kannst', 'guten', 'tag', 'moin', 'servus'],
    es: ['el', 'la', 'los', 'las', 'que', 'qué', 'y', 'es', 'estás', 'eres', 'hola', 'gracias', 'por', 'favor', 'cómo', 'dónde', 'sí', 'yo', 'tú', 'con', 'una', 'muy', 'buenas', 'puedes'],
    fr: ['le', 'la', 'les', 'et', 'est', 'je', 'tu', 'vous', 'bonjour', 'salut', 'merci', 'oui', 'non', 'pas', 'que', 'quoi', 'où', 'comment', 'avec', 'une', 'des', 'suis', 'es', 'êtes', 'ça'],
    it: ['il', 'lo', 'la', 'gli', 'che', 'e', 'è', 'sei', 'ciao', 'grazie', 'per', 'favore', 'come', 'dove', 'sì', 'io', 'tu', 'con', 'una', 'non', 'buongiorno', 'puoi', 'cosa'],
    nl: ['de', 'het', 'een', 'en', 'is', 'ik', 'jij', 'je', 'niet', 'wat', 'waar', 'hoe', 'hoi', 'hallo', 'dank', 'bedankt', 'alsjeblieft', 'ja', 'nee', 'met', 'ben', 'kun', 'goedemorgen'],
    pt: ['o', 'os', 'as', 'que', 'e', 'é', 'você', 'está', 'olá', 'oi', 'obrigado', 'obrigada', 'por', 'favor', 'como', 'onde', 'sim', 'não', 'eu', 'com', 'uma', 'muito', 'tudo', 'bem', 'pode'],
};

/** Letters only some of these languages use, as a tie-breaker for short messages. */
const TELLTALE_LETTERS: Array<[RegExp, keyof typeof COMMON_WORDS]> = [
    [/ß/, 'de'],
    [/[ñ¿¡]/, 'es'],
    [/[ãõ]/, 'pt'],
    [/ŀl|l·l/, 'ca'],
    [/[ĳ]/, 'nl'],
];

/** Guess the language of a message from its script and common words. English when unsure. */
export function detectLanguage(text: string): NoteLanguage {
    const sample = (text || '').slice(0, 500);
    if (/[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(sample)) return 'ar';
    if (/[぀-ヿ]/.test(sample)) return 'ja';
    if (/[가-힯ᄀ-ᇿ]/.test(sample)) return 'ko';
    if (/[一-鿿]/.test(sample)) return 'zh';

    const words = sample.toLowerCase().match(/[\p{L}·']+/gu) ?? [];
    const scores = new Map<keyof typeof COMMON_WORDS, number>();
    for (const [language, list] of Object.entries(COMMON_WORDS) as Array<[keyof typeof COMMON_WORDS, string[]]>) {
        const set = new Set(list);
        scores.set(language, words.filter((word) => set.has(word)).length);
    }
    for (const [pattern, language] of TELLTALE_LETTERS) {
        if (pattern.test(sample)) scores.set(language, (scores.get(language) ?? 0) + 2);
    }
    let best: keyof typeof COMMON_WORDS = 'en';
    let bestScore = scores.get('en') ?? 0;
    let tie = false;
    for (const [language, score] of scores) {
        if (language === 'en') continue;
        if (score > bestScore) {
            best = language;
            bestScore = score;
            tie = false;
        } else if (score === bestScore && score > 0) {
            tie = true;
        }
    }
    return tie || bestScore === 0 ? 'en' : best;
}

/** The Matrix content of a note: a notice everyone can read, plus the parts the game draws as a card. */
export function statusNoteContent(state: BotNoteState, language: NoteLanguage, botName: string): Record<string, unknown> {
    const words = NOTES[language][state];
    const fill = (value: string) => value.split('{name}').join(botName);
    const text = fill(words.text);
    const body = words.lead ? `${fill(words.lead)} ${text}` : text;
    return {
        msgtype: 'm.notice',
        body,
        [BOT_STATUS_KEY]: { state, title: words.title, text, lang: language },
    };
}

/** The field a reply limit card travels in (#1159): the game draws the fixed card from it, in the person's own clock. */
export const REPLY_LIMIT_KEY = 'universe.reply_limit';

/**
 * The Matrix content of a reply limit card (#1159): a notice other apps show as plain English, plus what the game needs
 * to draw the card (which limit, when it ends, which button fits the person).
 */
export function replyLimitContent(limit: ReplyLimitReached, botName: string): Record<string, unknown> {
    const noTime = limit.noTime === true && limit.limit === 'universe-ai' && limit.who !== 'guest';
    const at = new Date(limit.resetsAt);
    const time = `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')} UTC`;
    // The same titles as the game's card (approved mock, 26 Oct 2026); the game draws the card from the field below
    const title =
        limit.limit === 'bot'
            ? `You've reached ${botName}'s reply limit for now.`
            : limit.who === 'guest'
              ? "You've used your guest replies for now."
              : "You've used your Universe AI replies for now.";
    return {
        msgtype: 'm.notice',
        body: noTime ? 'No Universe AI replies are available for your account.' : `${title} ${botName} answers you again at ${time}.`,
        [REPLY_LIMIT_KEY]: { limit: limit.limit, resetsAt: limit.resetsAt, who: limit.who, ...(noTime ? { noTime: true } : {}) },
    };
}

/** The field a "your key's model refused" card travels in: the game draws the card from it, with the buttons for the owner. */
export const KEY_REFUSED_KEY = 'universe.key_refused';

export interface KeyRefusedCard {
    /** `reply`: the failed reply itself. `notice`: told once after the third refusal in a row. */
    kind: 'reply' | 'notice';
    reason: KeyFailReason;
    provider: string;
    model: string;
}

/** The words of the card in plain English, for apps that do not draw it (the game draws its own from the fields, in the person's language). */
function keyRefusedWords(card: KeyRefusedCard): { title: string; text: string } {
    const provider = card.provider === UNKNOWN_PROVIDER ? 'Your AI provider' : card.provider;
    if (card.kind === 'notice') {
        const on = card.model ? ` on ${card.model}` : '';
        return {
            title: `Your ${card.provider === UNKNOWN_PROVIDER ? 'AI' : card.provider} key's model refused ${REFUSALS_BEFORE_NOTICE} replies`,
            text: card.reason === 'model_no_tools' ? reasonLine(card.reason, card.provider)
                : `Your Brick tried to answer${on} and ${provider} turned each one down. Pick another model, or let this Brick use Universe AI. Nothing moves unless you press.`,
        };
    }
    if (card.reason === 'model_refused') {
        return {
            title: "Couldn't answer: this model can't run a Brick yet",
            text: `${provider} turned this request down${card.model ? ` for ${card.model}` : ''} on your key. Sending it again won't help.`,
        };
    }
    return { title: "Couldn't answer", text: reasonLine(card.reason, card.provider) };
}

/**
 * The Matrix content of the owner's "Couldn't answer" card with its reason (and, after the third refusal in a row, the notice). The card only
 * ever holds what the code decided: a reason from the fixed list, the provider's name from a fixed list, the model's name. No chat text, no
 * words from the provider. A game that does not know the field shows the same words as an ordinary "Couldn't answer" note, never the old
 * advice to send it again.
 */
export function keyRefusedContent(card: KeyRefusedCard): Record<string, unknown> {
    const words = keyRefusedWords(card);
    return {
        msgtype: 'm.notice',
        body: `${words.title}. ${words.text}`,
        [KEY_REFUSED_KEY]: { kind: card.kind, reason: card.reason, provider: card.provider, model: card.model, wayOut: hasWayOut(card.reason) },
        ...(card.kind === 'reply' ? { [BOT_STATUS_KEY]: { state: 'trouble', title: words.title, text: words.text, lang: 'en' } } : {}),
    };
}
