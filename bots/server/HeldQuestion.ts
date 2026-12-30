import type { AdminApiService, BrickItemView } from './AdminApiService';

const english =
    /^why (?:(?:didn'?t|hasn'?t) (?:it|(?:the|my) (?:goal|check|task|schedule))|(?:did|has) (?:it|(?:the|my) (?:goal|check|task|schedule)) not|didn'?t you|did you not) run$/;
const arabic =
    /^(?:لماذا لم (?:يعمل|تعمل|ينفذ|تنفذ|يشتغل|تشتغل|يتم (?:تشغيله|تنفيذه|تشغيلها|تنفيذها|التنفيذ|تشغيل|تنفيذ))|ليش ما (?:اشتغل|اشتغلت|تنفذ|تنفذت|تم التنفيذ))(?: (?:الفحص|التحقق|المهمة|الهدف|الجدول))?$/;

/** A direct question remains answerable even when no pause message was sent. Reading never consumes a notice. */
export async function answerHeldQuestion(
    api: Pick<AdminApiService, 'listBrickItems'>,
    brickId: string,
    userId: string,
    words: string
): Promise<string | undefined> {
    const question = words
        .trim()
        .toLowerCase()
        .replace(/’/g, "'")
        .replace(/[\u064b-\u065f\u0640]/g, '')
        .replace(/[?؟!.]+$/, '')
        .trim()
        .replace(/\s+/g, ' ');
    const ar = arabic.test(question);
    if (!ar && !english.test(question)) return;

    try {
        const list = await api.listBrickItems(brickId, userId);
        if (!list.ok) return;
        const now = Date.now();
        let next: { at: number; timeZone: string } | undefined;
        for (const item of list.items) {
            // Orbit includes heldSince in the list view even when this client only declares scheduling fields.
            const { heldSince } = item as BrickItemView & { heldSince?: string | null };
            if (item.state !== 'on' || !['goal', 'watch', 'schedule'].includes(item.kind)) continue;
            if (typeof heldSince !== 'string' || !(Date.parse(heldSince) <= now)) continue;
            if (typeof item.nextDueAt !== 'string' || !item.timeZone) continue;
            const at = Date.parse(item.nextDueAt);
            if (at > now && (!next || at < next.at)) next = { at, timeZone: item.timeZone };
        }
        if (!next) return;
        const { at, timeZone } = next;
        const locale = ar ? 'ar-KW' : 'en-US';
        const clock = new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(at);
        const date = new Intl.DateTimeFormat(locale, { timeZone, month: 'short', day: 'numeric' });
        const when = date.format(now) === date.format(at) ? clock : clock + (ar ? ' يوم ' : ' on ') + date.format(at);
        return ar
            ? `استنفدت فحوصاتي حصتها من Universe AI. سأحاول مجددًا الساعة ${when}.`
            : `My checks used up their share of Universe AI. I'll try again at ${when}.`;
    } catch {
        // If Orbit or the local clock is unavailable, leave the question to the normal conversation.
        return;
    }
}
