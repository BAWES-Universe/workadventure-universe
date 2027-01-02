/**
 * How often and when a goal or task comes, between what a Brick's tools are told and what Orbit keeps (its cadence). Pure.
 *
 * One set of fields for all four kinds: `repeat` says the shape, and `when`, `times`, `days`, `month_days`, `hours`, `from` and
 * `to` fill it in. Orbit keeps the rule and works out when it comes; nothing here counts a next time.
 */
import type { BrickItemView } from '../server/AdminApiService';
import { localToInstant, timeOfDayOf } from './BrickTime';

export type Cadence = BrickItemView['cadence'];
type Args = Record<string, unknown>;

export const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const HOURS_MAX = 24 * 30;
/** Every few hours on chosen days or between set hours is kept within a day. */
const HOURS_IN_A_DAY = 23;
const TIMES_MAX = 24;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

export const REPEATS = ['none', 'every_day', 'workdays', 'weekly', 'monthly', 'yearly', 'every_hours'] as const;
export type Repeat = (typeof REPEATS)[number];
export const repeatOf = (value: unknown): Repeat => (REPEATS.includes(value as Repeat) ? (value as Repeat) : 'none');

/** The fields that say something about the time. */
export const TIMING_FIELDS = ['when', 'in_minutes', 'repeat', 'days', 'month_days', 'times', 'hours', 'from', 'to'];

/** Whether a field says something: models fill the fields they do not use with null, "", 0, false or an empty list. */
export const said = (value: unknown): boolean =>
    value !== undefined && value !== null && value !== '' && value !== 0 && value !== false && !(typeof value === 'object' && Object.keys(value).length === 0);

/** The wait "in N minutes" means, whole minutes, or null when none was given or it is not one a reminder can wait. */
export function inMinutesOf(args: Args): number | null {
    const value = args.in_minutes;
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 && value <= 525_600 ? Math.round(value) : null;
}

/** The hours between two runs, or null when none were given or they are not a wait a check can have. */
function hoursOf(args: Args): number | null {
    const value = args.hours;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= HOURS_MAX ? value : null;
}

const problem = (error: string): { problem: Args } => ({ problem: { error } });

/** The tool fields: the same for every tool that sets or changes a time. */
export const TIMING_PROPERTIES = {
    days: {
        type: 'array',
        items: { type: 'string', enum: [...DAY_NAMES, 'workdays'] },
        description: 'weekly or every_hours: which days. "workdays" is the days they work.',
    },
    month_days: { type: 'array', items: { type: 'string' }, description: 'monthly: "1" to "31", or "last".' },
    times: { type: 'array', items: { type: 'string' }, description: 'Several times a day, 24 hour on THEIR clock: ["09:00","17:00"].' },
    from: { type: 'string', description: 'every_hours: the first time of day, like "09:00".' },
    to: { type: 'string', description: 'every_hours: the last, like "18:00"; may be past midnight.' },
};

/** The same fields for the tools listed after set_reminder, which explains them: every reply carries these lists, so once is enough. */
export const SAME_TIMING_PROPERTIES = Object.fromEntries(
    Object.entries(TIMING_PROPERTIES).map(([name, { description: _explained, ...shape }]) => [name, shape])
);

/** What is said in a field that its "repeat" has no place for, as a sentence, or null when every field belongs. */
export function misplaced(args: Args): string | null {
    const repeat = repeatOf(args.repeat);
    if (said(args.hours) && repeat !== 'every_hours') return '"hours" only counts with repeat every_hours.';
    if ((said(args.from) || said(args.to)) && repeat !== 'every_hours') return '"from" and "to" are the hours that every_hours keeps to. For a time of day use "when" or "times".';
    if (said(args.days) && repeat !== 'weekly' && repeat !== 'every_hours') return '"days" goes with repeat weekly or every_hours.';
    if (said(args.month_days) && repeat !== 'monthly') return '"month_days" goes with repeat monthly.';
    if (said(args.times) && (repeat === 'none' || repeat === 'every_hours')) return '"times" are for something that comes on days at set times.';
    if (repeat === 'every_hours' && (said(args.when) || said(args.in_minutes))) {
        return 'Every few hours takes no single start time: give "from" and "to" for the hours it keeps to, or leave them out and it counts from now.';
    }
    if (repeat !== 'none' && said(args.in_minutes)) return 'Something that repeats takes a time of day in "when", not in_minutes.';
    const time = timeOfDayOf(args.when);
    if (repeat !== 'none' && repeat !== 'yearly' && Array.isArray(args.times) && time && said(args.times) && !args.times.includes(time)) {
        return 'Give every time it comes in "times"; "when" names another one.';
    }
    return null;
}

/** The weekdays named, in order; 'unkept' when they say "workdays" and none are kept; null when the list is not days. */
function daysOf(value: unknown, workdays: number[] | null): number[] | 'unkept' | null {
    if (!Array.isArray(value)) return null;
    const days: number[] = [];
    for (const one of value) {
        const name = String(one).trim().toLowerCase();
        if (name === 'workdays') {
            if (!workdays?.length) return 'unkept';
            days.push(...workdays);
            continue;
        }
        const day = DAY_NAMES.indexOf(name.slice(0, 3));
        if (day < 0) return null;
        days.push(day);
    }
    return days.length ? [...new Set(days)].sort((a, b) => a - b) : null;
}

function monthDaysOf(value: unknown): (number | 'last')[] | null {
    if (!Array.isArray(value)) return null;
    const days: (number | 'last')[] = [];
    for (const one of value) {
        const word = String(one).trim().toLowerCase();
        if (word === 'last') days.push('last');
        else if (/^([1-9]|[12]\d|3[01])$/.test(word)) days.push(Number(word));
        else return null;
    }
    return days.length ? [...new Set(days)] : null;
}

const WORKDAYS_NEEDED = {
    problem: { needs: 'workdays', note: 'Their workdays are not kept. Ask once, in one line: "Sun to Thu, Mon to Fri, or other?" Then call keep_workdays, then set this again. Never guess them.' },
};

type Built = { cadence: Cadence } | { problem: Args };

function everyFew(args: Args, workdays: number[] | null, reminder: boolean): Built {
    const hours = hoursOf(args);
    if (hours === null) return problem('Every how many hours? Ask them once, then pass hours (a whole number).');
    const minutes = Math.round(hours * 60);
    let days: number[] | null = null;
    if (said(args.days)) {
        const read = daysOf(args.days, workdays);
        if (read === 'unkept') return WORKDAYS_NEEDED;
        if (!read) return problem('Name the days like ["sun","mon"], or ["workdays"].');
        days = read.length === 7 ? null : read;
    }
    const from = said(args.from) ? String(args.from) : null;
    const to = said(args.to) ? String(args.to) : null;
    if (!from !== !to) return problem('The hours need both ends: "from" and "to". Ask them for the one that is missing.');
    if (from && to && (!CLOCK.test(from) || !CLOCK.test(to) || from === to)) return problem('Write "from" and "to" as two different times like "09:00" and "18:00".');
    // A reminder that comes every few hours would otherwise come through the night, which is rarely what was meant
    if (reminder && !from) return problem('Between which hours? Ask them once, then pass "from" and "to" (all day and night is from "00:00" to "23:59").');
    if ((from || days) && hours > HOURS_IN_A_DAY) return problem('Set hours and chosen days go with a wait shorter than a day. For once a day or less often, use a time of day.');
    if (reminder || days) {
        return { cadence: { type: 'calendar', days: { weekdays: days ?? ALL_DAYS }, times: { every: minutes, from: from ?? '00:00', to: to ?? '23:59' } } };
    }
    return { cadence: { type: 'every', minutes, ...(from && to ? { from, to } : {}) } };
}

function onDays(repeat: Repeat, args: Args, workdays: number[] | null): Built {
    const one = timeOfDayOf(args.when);
    let times: string[];
    if (said(args.times)) {
        const list = Array.isArray(args.times) ? [...new Set(args.times.map((time) => String(time).trim()))] : [];
        if (!list.length || list.length > TIMES_MAX || !list.every((time) => CLOCK.test(time))) return problem('Write "times" like ["09:00","17:00"], at most 24 of them.');
        times = list.sort();
    } else {
        if (!one) return problem('Something that repeats needs the time of day, in "when" like "2026-11-15 09:00" or in "times". Ask them what time if they did not say.');
        times = [one];
    }
    // A time of day on chosen weekdays, once a day, is the plain kind Orbit has always kept
    const weekly = (weekdays: number[]): Built => ({
        cadence: times.length === 1 ? { type: 'daily', time: times[0], days: weekdays } : { type: 'calendar', days: { weekdays }, times: { at: times } },
    });
    if (repeat === 'every_day') return weekly(ALL_DAYS);
    if (repeat === 'workdays') return workdays?.length ? weekly([...workdays].sort((a, b) => a - b)) : WORKDAYS_NEEDED;
    if (repeat === 'weekly') {
        const days = daysOf(args.days, workdays);
        if (days === 'unkept') return WORKDAYS_NEEDED;
        return days ? weekly(days) : problem('Which day of the week? Pass it in "days", like ["thu"]. Ask them if they did not say.');
    }
    if (repeat === 'monthly') {
        const monthDays = monthDaysOf(args.month_days);
        return monthDays
            ? { cadence: { type: 'calendar', days: { monthDays }, times: { at: times } } }
            : problem('Which day of the month? Pass it in "month_days", like ["1"] or ["last"]. Ask them if they did not say.');
    }
    const date = typeof args.when === 'string' ? /^\d{4}-(\d{2}-\d{2})/.exec(args.when.trim()) : null;
    return date
        ? { cadence: { type: 'calendar', days: { date: date[1] }, times: { at: times } } }
        : problem('Which date each year? Pass it in "when" like "2027-03-03 09:00". Ask them if they did not say.');
}

/** A cadence the person's words mean, or the plain thing to tell the model when it cannot be made. */
export function cadenceFrom(args: Args, workdays: number[] | null, timeZone: string, now: number, reminder: boolean): Built {
    const repeat = repeatOf(args.repeat);
    if (repeat === 'every_hours') return everyFew(args, workdays, reminder);
    if (repeat !== 'none') return onDays(repeat, args, workdays);
    const minutes = inMinutesOf(args);
    if (minutes !== null) return { cadence: { type: 'once', at: new Date(now + minutes * 60_000).toISOString() } };
    if (!said(args.when)) return problem('There is no time yet. Ask them when, once. Never guess.');
    const at = localToInstant(args.when, timeZone);
    if (!at) return problem('That time is not written as "2026-11-15 16:00" (their clock, 24 hour). Write it that way and call again.');
    return { cadence: { type: 'once', at } };
}

const named = (days: number[]) => days.map((day) => DAY_NAMES[day]);

/** A kept timing as the fields that would set it, so a change to part of it keeps the rest. Empty for one that does not repeat. */
function argsOf(cadence: Cadence): Args {
    const everyOrSome = (days: number[]) => (days.length === 7 ? { repeat: 'every_day' } : { repeat: 'weekly', days: named(days) });
    if (cadence.type === 'daily') return { ...everyOrSome(cadence.days), times: [cadence.time] };
    if (cadence.type === 'every') return { repeat: 'every_hours', hours: cadence.minutes / 60, ...(cadence.from && cadence.to ? { from: cadence.from, to: cadence.to } : {}) };
    if (cadence.type !== 'calendar') return {};
    const { days, times } = cadence;
    if ('every' in times) {
        const some = 'weekdays' in days && days.weekdays.length < 7 ? { days: named(days.weekdays) } : {};
        return { repeat: 'every_hours', hours: times.every / 60, from: times.from, to: times.to, ...some };
    }
    if ('weekdays' in days) return { ...everyOrSome(days.weekdays), times: times.at };
    if ('monthDays' in days) return { repeat: 'monthly', month_days: days.monthDays.map(String), times: times.at };
    return { repeat: 'yearly', when: `2028-${days.date} ${times.at[0]}`, times: times.at };
}

/** The parts of a kept timing that still mean the same under a newly said "repeat". */
function carried(kept: Args, repeat: Repeat): Args {
    const from = repeatOf(kept.repeat);
    const pick = (...keys: string[]) => Object.fromEntries(keys.filter((key) => said(kept[key])).map((key) => [key, kept[key]]));
    if (repeat === 'every_hours') return from === 'every_hours' ? pick('hours', 'from', 'to', 'days') : pick('days');
    if (from === 'none' || from === 'every_hours') return {};
    if (repeat === 'weekly') return pick('times', 'days');
    if (repeat === 'monthly') return pick('times', 'month_days');
    if (repeat === 'yearly') return pick('times', 'when');
    return pick('times');
}

const repeating = (cadence: Cadence | undefined): boolean => cadence?.type === 'daily' || cadence?.type === 'every' || cadence?.type === 'calendar';

/**
 * The whole timing a change asks for: what it says, over what is kept. A thing that repeats keeps repeating when only a part of
 * its time is named, and nothing kept is lost on the way.
 */
export function changedArgs(args: Args, stored: Cadence | undefined): { args: Args } | { problem: Args } {
    if (args.repeat === 'none') return { args };
    const given = Object.fromEntries(TIMING_FIELDS.concat('time_zone').filter((key) => key !== 'repeat' && said(args[key])).map((key) => [key, args[key]]));
    const repeat = repeatOf(args.repeat);
    const kept = stored ? argsOf(stored) : {};
    const oneTime = said(given.when) && !said(given.times) ? timeOfDayOf(given.when) : null;
    if (repeat !== 'none') {
        return { args: { ...carried(kept, repeat), ...given, ...(oneTime && repeat !== 'every_hours' ? { times: [oneTime] } : {}), repeat } };
    }
    if (!repeating(stored)) return { args };
    const single = problem(
        'That repeats, so a single new time would turn it into a one-off. Ask them: a new time of day for every time it comes, only the next one (snooze it), or a different how often. Then call again with repeat set.'
    );
    if (said(given.in_minutes) || (said(given.when) && repeatOf(kept.repeat) === 'every_hours')) return single;
    if (said(given.when)) {
        if (!oneTime) return problem('The new time is not written as "2026-11-16 09:00" (their clock, 24 hour; only the time of day counts). Write it that way and call again.');
        if (!said(given.times) && Array.isArray(kept.times) && kept.times.length > 1) {
            return problem(`It comes at several times (${kept.times.join(', ')}). Pass every time it should come in "times".`);
        }
    }
    const merged: Args = { ...kept, ...given };
    if (oneTime) {
        merged.times = [oneTime];
        if (kept.repeat !== 'yearly') delete merged.when;
    } else if (said(given.times) && !said(given.when) && kept.repeat === 'yearly') {
        merged.when = String(kept.when);
    }
    // "every_day" with named days is those days
    if (said(given.days) && merged.repeat === 'every_day') merged.repeat = 'weekly';
    return { args: merged };
}

const DAY_ORDER = (a: number | 'last', b: number | 'last') => (a === 'last' ? 32 : a) - (b === 'last' ? 32 : b);

function weekdayWords(days: number[], workdays: number[] | null): string {
    if (days.length === 7) return 'every day';
    const work = workdays ? [...workdays].sort((a, b) => a - b) : null;
    if (work && days.length === work.length && days.every((day, index) => day === work[index])) return 'on their workdays';
    return `on ${named(days).join(', ')}`;
}

function stepWords(minutes: number, from?: string, to?: string): string {
    const wait = minutes % 60 === 0 ? (minutes === 60 ? 'every hour' : `every ${minutes / 60} hours`) : `every ${minutes} minutes`;
    return from && to && !(from === '00:00' && to === '23:59') ? `${wait} from ${from} to ${to}` : wait;
}

/** The rule in a few words, for the Brick to say back; null for one that does not repeat. */
export function cadenceWords(cadence: Cadence, workdays: number[] | null): string | null {
    if (cadence.type === 'every') return stepWords(cadence.minutes, cadence.from, cadence.to);
    if (cadence.type === 'daily') return weekdayWords(cadence.days, workdays);
    if (cadence.type !== 'calendar') return null;
    const { days, times } = cadence;
    let on: string;
    if ('weekdays' in days) on = weekdayWords(days.weekdays, workdays);
    else if ('monthDays' in days) on = `every month on ${[...days.monthDays].sort(DAY_ORDER).map((day) => (day === 'last' ? 'the last day' : `day ${day}`)).join(', ')}`;
    else {
        const [month, day] = days.date.split('-').map(Number);
        on = `every year on ${day} ${MONTH_NAMES[month - 1]}`;
    }
    return `${on}, ${'at' in times ? `at ${times.at.join(', ')}` : stepWords(times.every, times.from, times.to)}`;
}

/** The most times in one day a timing comes. */
export function runsADay(cadence: Cadence): number {
    const between = (from: string, to: string) => {
        const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
        return (minute(to) - minute(from) + 24 * 60) % (24 * 60);
    };
    if (cadence.type === 'every') {
        return cadence.from && cadence.to ? Math.floor(between(cadence.from, cadence.to) / cadence.minutes) + 1 : Math.max(1, Math.ceil((24 * 60) / cadence.minutes));
    }
    if (cadence.type !== 'calendar') return 1;
    return 'at' in cadence.times ? cadence.times.at.length : Math.floor(between(cadence.times.from, cadence.times.to) / cadence.times.every) + 1;
}
