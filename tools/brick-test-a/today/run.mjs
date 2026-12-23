// Today's way, driven by a made-up person at the chat: node run.mjs <inputs> <out> [task ids]. Needs the test copy of Universe up (see README).
// The person taps what a real one would to get what they asked for: "Start…", "Yes", the first choice. Every tap is counted.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Person } from './person.mjs';
const [, , inputs, out, only] = process.argv;
const LIMIT_MS = 40 * 60_000;
export const TASKS = [
    { id: 'task-1', text: 'Analyse this song and build me a rave page from it.', files: ['a/my-track.mp3'] },
    { id: 'task-2', text: 'This is the right song. Rebuild the page with a new look.', files: ['b/my-track.mp3'] },
].filter((task) => !only || only.split(',').includes(task.id));
fs.mkdirSync(out, { recursive: true });
const log = (kind, data = {}) => fs.appendFileSync(path.join(out, 'record.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind, ...data }) + '\n');
const sql = (query) => JSON.parse(execFileSync('psql', [process.env.DATABASE_URL, '-At', '-c', `select coalesce(json_agg(t), '[]') from (${query}) t`]).toString());
const brick = fs.readFileSync(process.env.TEST_BRICK_FILE, 'utf8').trim();
const who = process.env.TEST_PERSON;
const person = new Person(who, out);
await person.signIn();
await person.openChat(brick);
let last = Date.now();
const tapped = new Set();
person.on(async (event) => {
    if (event.from !== 'brick') return;
    last = Date.now();
    const edit = event.content['m.new_content'];
    const content = edit ?? event.content;
    log('brick', { type: event.type, edit: !!edit, id: event.id, body: String(content.body ?? '').slice(0, 4000), msgtype: content.msgtype, extra: Object.fromEntries(Object.entries(content).filter(([key]) => key.startsWith('universe.'))) });
    const ask = content['universe.ask'];
    if (ask && !ask.answer && !tapped.has(`${ask.id}:${ask.revision}`)) {
        tapped.add(`${ask.id}:${ask.revision}`);
        await new Promise((resolve) => setTimeout(resolve, 3000)); // a quick person
        if (ask.question) await person.choose(ask, [ask.question.choices[0].id]); else await person.tap(ask, 'approve');
        log('tap', { title: ask.title, choice: ask.question ? ask.question.choices[0].label : ask.options?.find((one) => one.id === 'approve')?.label });
    }
    const offer = content['universe.computer_new_job_offer'];
    if (offer?.title && !tapped.has(event.id)) {
        tapped.add(event.id);
        await new Promise((resolve) => setTimeout(resolve, 3000));
        await person.newJob(offer.ask ? 'Start it' : 'Start a new job', offer.title);
        log('tap', { title: offer.title, choice: 'Start a new job' });
    }
});
const open = () => sql(`select id, title, status, queued_for, waiting_for, step_label from computer_jobs where bot_id = '${brick}' and status in ('queued','running','waiting')`);
for (const task of TASKS) {
    const from = person.heard.length;
    const started = Date.now(); last = started;
    log('task', { id: task.id, text: task.text });
    await person.say(task.text, task.files.map((file) => ({ name: path.basename(file), type: 'audio/mpeg', bytes: fs.readFileSync(path.join(inputs, file)) })));
    let ended = 'quiet', seen = '';
    for (;;) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const jobs = open();
        const now = JSON.stringify(jobs);
        if (now !== seen) { log('jobs', { jobs }); seen = now; }
        if (jobs.length || person.typing) last = Math.max(last, Date.now());
        const waiting = jobs.length && jobs.every((job) => job.status === 'waiting');
        const spoke = person.heard.slice(from).some((event) => event.from === 'brick');
        if (waiting && Date.now() - (person.heard.at(-1)?.at ?? 0) > 60_000) { ended = 'waits for the person'; break; }
        // Over when nothing is running, the Brick is not typing and nothing came for 45 s (a report comes within 10 to 20 s of a job's end)
        if (!jobs.length && spoke && Date.now() - last > 45_000) break;
        if (!spoke && !jobs.length && Date.now() - started > 5 * 60_000) { ended = 'no answer in 5 minutes'; break; }
        if (Date.now() - started > LIMIT_MS) { ended = 'time limit'; break; }
    }
    const said = person.heard.slice(from).filter((event) => event.from === 'brick');
    const dir = path.join(out, task.id); fs.mkdirSync(dir, { recursive: true });
    const chat = [];
    for (const event of person.heard.slice(from)) {
        const line = { at: event.at, from: event.from, body: event.content['m.new_content']?.body ?? event.content.body, edit: !!event.content['m.new_content'], files: [] };
        if (event.from === 'brick' && event.content.url) {
            const bytes = await person.download(event.content.url);
            const name = (event.content.filename ?? event.content.body).replace(/[^\w.\- ]+/g, '_');
            fs.writeFileSync(path.join(dir, name), bytes);
            line.files.push({ name, sha256: createHash('sha256').update(bytes).digest('hex') });
        }
        chat.push(line);
    }
    fs.writeFileSync(path.join(dir, 'chat.json'), JSON.stringify(chat, null, 2));
    log('task_done', { id: task.id, ended, seconds: ((said.at(-1)?.at ?? Date.now()) - started) / 1000, first_word_seconds: said[0] ? (said[0].at - started) / 1000 : null, taps: tapped.size, jobs: sql(`select id, title, status, ended_by, seconds_run, created_at, started_at, ended_at from computer_jobs where bot_id = '${brick}' order by created_at`) });
}
person.stop();
process.exit(0);
