/**
 * A helper sees an inert question and (sometimes) the calendar's free/busy intervals.
 * It has no model, App, caller, memory, or way to start another ask. The only text
 * eligible for automatic delivery is constructed below from dates and fixed words.
 */
type Slot = { start: string; end: string };
type Span = { from: number; to: number };

export type Availability = Slot & { timeZone: string; busy: Slot[]; free: Slot[] };
export type Preview =
    | { topic: 'private'; privateCategory: 'address' | 'money' | 'health' | 'other'; words: null }
    | { topic: 'availability' | 'general'; words: string | null };

/** Compare complete sentences. Neither a name nor a question is a regular expression. */
export function asksForTimes(question: string, ownerName?: string): boolean {
    const text = question.trim().toLowerCase();
    const name = ownerName?.trim().toLowerCase();
    const en = ['when are you free'];
    const ar = ['متى تكون متفرغ', 'متى تكونين متفرغة'];
    if (name) {
        en.push(`when is ${name} free`);
        ar.push(`متى تكون ${name} متفرغة`, `متى يكون ${name} متفرغ`);
    }
    return (
        en.some((start) => text.startsWith(start) && /^(?: for dinner)?(?: this week)?\?$/.test(text.slice(start.length))) ||
        ar.some((start) => text.startsWith(start) && /^(?: للعشاء)?(?: هذا الأسبوع)?؟$/.test(text.slice(start.length)))
    );
}

// The wire uses UTC instants (https://www.rfc-editor.org/rfc/rfc3339#section-5.6).
// Round-trip to reject impossible dates which Date.parse would silently advance.
function instant(value: string): number {
    if (typeof value !== 'string') return NaN;
    const n = Date.parse(value);
    return Number.isFinite(n) && new Date(n).toISOString() === value.replace(/(:\d\d)Z$/, '$1.000Z') ? n : NaN;
}

function span(slot: Slot): Span | null {
    const from = instant(slot?.start);
    const to = instant(slot?.end);
    return from < to ? { from, to } : null;
}

/** Use only intervals explicitly published as FREE. Never infer free time from gaps.
 * Orbit has already scoped these intervals to the request window. Recheck the shape
 * and mirror its conservative rule: any overlapping busy period rules out that slot. */
function freeTimes(data: Availability, arabic: boolean): string | null {
    const window = span(data);
    if (!window || !data.timeZone || !Array.isArray(data.free) || !Array.isArray(data.busy)) return null;
    const busy: Span[] = [];
    for (const slot of data.busy) {
        const range = span(slot);
        if (!range) return null;
        busy.push(range);
    }
    // Resolve the zone using Intl. Never copy a zone, summary, location, attendee or other calendar text.
    const time = new Intl.DateTimeFormat(arabic ? 'ar-EG' : 'en-GB', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: data.timeZone,
        timeZoneName: 'short',
    });
    const lines = new Set<string>();
    // Round inwards, so a partly busy minute is never promised as free.
    const minute = 60 * 1000;
    for (const slot of data.free) {
        const range = span(slot);
        if (!range || range.from < window.from || range.to > window.to) return null;
        if (busy.some((busyTime) => busyTime.from < range.to && busyTime.to > range.from)) continue;
        const from = Math.ceil(range.from / minute) * minute;
        const to = Math.floor(range.to / minute) * minute;
        if (from < to) lines.add(`${time.format(from)} – ${time.format(to)}`);
    }
    return lines.size ? [arabic ? 'أوقات الفراغ' : 'Free times', ...lines].join('\n') : null;
}

export function draftFor(input: { question: string; ownerName?: string; availability?: Availability; locale?: string }): Preview {
    const question = input.question.trim();
    const ar = input.locale === 'ar';
    if (asksForTimes(question, input.ownerName)) {
        try {
            return { topic: 'availability', words: input.availability ? freeTimes(input.availability, ar) : null };
        } catch {
            // Unreadable calendar, e.g. unknown time zone. Ask the person, never assume free.
            return { topic: 'availability', words: null };
        }
    }
    if (/^can we talk\?$/i.test(question) || question === 'هل يمكننا التحدث؟') {
        return { topic: 'general', words: ar ? 'هل يمكننا التحدث لاحقاً؟' : 'Can we talk later?' };
    }
    // The category only changes the helper's explanation. No draft for *any* unrecognized
    // question, even in another language, even when it also looks like a calendar request.
    const privateCategory = /address|home|location|where .*live|عنوان|منزل|بيت|مكان|سكن/i.test(question)
        ? 'address'
        : /money|bank|salary|pay|cash|دينار|راتب|فلوس|مال|بنك/i.test(question)
          ? 'money'
          : /health|doctor|medical|diagnos|illness|medicine|صحة|صحي|مرض|دواء|طبيب/i.test(question)
            ? 'health'
            : 'other';
    return { topic: 'private', privateCategory, words: null };
}
