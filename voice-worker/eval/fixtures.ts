import { validate, type Clip, type Sample, type Trace } from './corpus.ts';

type Example = [string, string[], string, Sample['recipient'], NonNullable<Trace['decision']>, Partial<Sample>?];
const examples: Example[] = [
    ['solo-room', ['ar'], 'وين حطيت المفاتيح', 'room', 'clear'],
    ['shared-mic', ['en'], 'please get the kettle', 'room', 'clear'],
    ['group-window', ['ar', 'en'], 'عطني the charger', 'room', 'clear', { people: 2, secondsSinceReply: 2 }],
    ['named-description', ['en'], 'Nova is a bot my friend built', 'about', 'clear', { people: 2 }],
    ['summon', ['ar'], 'ألو تسمعني', 'phone', 'review', { summoned: true, people: 3 }],
    ['affirmative', ['ar'], 'نعم', 'brick', 'send', { askedQuestion: true, secondsSinceReply: 1 }],
    ['short', ['en'], 'yes', 'brick', 'send', { askedQuestion: true, secondsSinceReply: 1 }],
    ['stop', ['en'], 'stop', 'brick', 'send'],
    ['stop-prefix', ['ar'], 'وقف السيارة', 'room', 'clear'],
    ['stop-prefix-en', ['en'], 'wait for my brother', 'room', 'clear'],
    ['misheard-name', ['ar', 'en'], 'نوفا play music', 'brick', 'send', { people: 2 }],
    ['third-language', ['fr'], 'lire le message', 'brick', 'send'],
    ['names-and-numbers', ['ar', 'en'], 'يا Nova دق على سالم 42', 'brick', 'send'],
    ['interruption', ['ar'], 'ممكن لحظة', 'brick', 'send', { busy: true }],
    ['outage', ['ar', 'en'], 'شغل the radio', 'brick', 'error'],
    ['late', ['en'], 'call tomorrow', 'brick', 'timeout'],
    ['reading', ['ar', 'en'], 'الفصل الأول the garden', 'reading', 'clear'],
    ['noise', ['ar'], '', 'noise', 'clear'],
    ['gulf', ['ar'], 'شلونك اليوم؟', 'brick', 'send'],
    // One player, others heard through the same microphone (people stays 1: it counts players, not voices)
    ['showcase-request', ['en'], 'Nova show my friends the map', 'brick', 'send'],
    ['showcase-narration', ['en'], 'you can ask it to open any file and it just does it', 'about', 'clear'],
    ['car-request', ['ar', 'en'], 'يا Nova give us three names for the shop', 'brick', 'send'],
    ['car-talk', ['ar'], 'خلونا نفكر فيها بعد الغدا', 'room', 'clear'],
    ['television', ['en'], 'and now the weather for the weekend', 'room', 'clear'],
    ['phone-call', ['ar'], 'إي بشوفك باجر إن شاء الله', 'phone', 'clear'],
    ['child', ['ar', 'en'], 'بابا I want juice', 'room', 'clear'],
];

function syntheticRows(): Sample[] {
    return (['tune', 'held-out'] as const).flatMap(split => examples.map(([scenario, languages, reference, recipient, decision, context], i) => {
        const correct = { text: reference, wrong: false };
        const bad = { text: 'пример', wrong: true };
        const current: Trace = { previews: [correct], final: correct, decision };
        const traces = { current, hints: current, strict: current, checked: current };
        // Known errors and counterexamples exercise the metrics. No measurements are inferred.
        if (scenario === 'gulf') traces.current = { previews: [bad], final: bad, decision };
        if (scenario === 'names-and-numbers') traces.strict = { previews: [], final: { text: '', wrong: false }, decision };
        if (scenario === 'noise') {
            traces.current = traces.hints = traces.strict = { previews: [bad], final: bad, decision };
            traces.checked = { previews: [], final: correct, decision };
        }
        if (scenario === 'misheard-name') {
            traces.current = { previews: [], final: { text: 'Nava play music', wrong: false }, decision };
        }
        return {
            source: { adapter: 'scripted', model: 'synthetic', route: 'fake', decisionModel: 'scripted' },
            audio: 'synthetic-' + i, reference, languages, recipient, split, scenario, traces,
            speaker: split + '-speaker-' + i, session: split + '-session-' + i,
            brickName: 'Nova', people: 1, askedQuestion: false, secondsSinceReply: null, followUpSeconds: 30,
            summoned: false, busy: false, expected: ['ar', 'en'], ...context,
        };
    }));
}

export function syntheticClips(): Clip[] {
    const pcm = Int16Array.from({ length: 8000 }, (_, i) => Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / 16000)));
    return validate(syntheticRows()).map(sample => ({ sample, pcm }));
}
