// The made-up person at the chat: sends words and files the way the game's composer does (the words travel as the first file's caption),
// taps cards, and writes down everything the Brick said, with times. Talks only to the private chat server on this machine.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const HS = 'http://127.0.0.1:8008';
export class Person {
    constructor(name = 'sara-test', dir = '/tmp/today') { this.name = name; this.file = path.join(dir, `person-${name}.json`); this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}; this.heard = []; this.waiters = []; }
    async api(method, at, body, headers = {}) {
        const raw = Buffer.isBuffer(body);
        const answer = await fetch(`${HS}${at}`, { method, headers: { ...(this.state.token ? { authorization: `Bearer ${this.state.token}` } : {}), ...(raw ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
        const json = await answer.json();
        if (!answer.ok) throw Object.assign(new Error(`${method} ${at.split('?')[0]} ${answer.status} ${json.errcode ?? ''} ${json.error ?? ''}`), { json, status: answer.status });
        return json;
    }
    save() { fs.writeFileSync(this.file, JSON.stringify(this.state), { mode: 0o600 }); }
    async signIn() {
        if (this.state.token) return;
        const ask = { username: this.name, password: randomUUID(), auth: { type: 'm.login.dummy' } };
        const made = await this.api('POST', '/_matrix/client/v3/register', ask);
        this.state = { token: made.access_token, userId: made.user_id, rooms: {} }; this.save();
        await this.api('PUT', `/_matrix/client/v3/profile/${encodeURIComponent(made.user_id)}/displayname`, { displayname: 'Sara' });
    }
    /** A new direct chat with the Brick, as the game makes one; resolves once the Brick joined. */
    async openChat(brickId) {
        const bot = `@bot_${brickId}:test-a.internal`;
        const { room_id } = await this.api('POST', '/_matrix/client/v3/createRoom', { preset: 'trusted_private_chat', is_direct: true, invite: [bot] });
        this.room = room_id; this.bot = bot; this.state.rooms[brickId] = room_id; this.save();
        void this.listen();
        for (let i = 0; i < 60; i++) {
            const members = await this.api('GET', `/_matrix/client/v3/rooms/${encodeURIComponent(room_id)}/joined_members`);
            if (members.joined[bot]) return room_id;
            await new Promise((r) => setTimeout(r, 500));
        }
        throw new Error('the Brick did not join the chat');
    }
    async listen() {
        let since;
        while (!this.stopped) {
            try {
                const filter = encodeURIComponent(JSON.stringify({ room: { rooms: [this.room], timeline: { limit: 100 } }, presence: { types: [] } }));
                const next = await this.api('GET', `/_matrix/client/v3/sync?timeout=20000&filter=${filter}${since ? `&since=${since}` : ''}`);
                since = next.next_batch;
                const room = next.rooms?.join?.[this.room];
                for (const event of room?.timeline?.events ?? []) {
                    const kept = { at: event.origin_server_ts, id: event.event_id, from: event.sender === this.bot ? 'brick' : 'person', type: event.type, content: event.content };
                    this.heard.push(kept);
                    for (const waiter of this.waiters) waiter(kept);
                }
                const typing = room?.ephemeral?.events?.find((one) => one.type === 'm.typing');
                if (typing) { this.typing = typing.content.user_ids.includes(this.bot); this.typedAt = Date.now(); }
            } catch (error) { if (!this.stopped) { console.error('sync', error.message); await new Promise((r) => setTimeout(r, 1000)); } }
        }
    }
    on(waiter) { this.waiters.push(waiter); }
    send(type, content) { return this.api('PUT', `/_matrix/client/v3/rooms/${encodeURIComponent(this.room)}/send/${type}/${randomUUID()}`, content); }
    async say(text, files = []) {
        if (!files.length) return this.send('m.room.message', { body: text, msgtype: 'm.text', formatted_body: text });
        const contents = [];
        for (const [at, file] of files.entries()) {
            const up = await this.api('POST', `/_matrix/media/v3/upload?filename=${encodeURIComponent(file.name)}`, file.bytes, { 'content-type': file.type });
            const caption = at === 0 && text ? text : undefined;
            contents.push({ body: caption ?? file.name, formatted_body: caption ?? file.name, info: { size: file.bytes.length, mimetype: file.type }, msgtype: file.type.startsWith('audio/') ? 'm.audio' : file.type.startsWith('image/') ? 'm.image' : 'm.file', url: up.content_uri, ...(caption ? { filename: file.name } : {}) });
        }
        if (contents.length > 1) { const mark = randomUUID(); for (const content of contents) Object.assign(content, { 'universe.send_group': mark, 'universe.send_total': contents.length }); }
        for (const content of contents) await this.send('m.room.message', content);
    }
    /** Taps an option of a card, as the game does: the card's id and revision only. */
    tap(ask, option) { return this.send('universe.ask.answer', { v: 1, ask: ask.id, revision: ask.revision, action: 'decide', option }); }
    choose(ask, picked) { return this.send('universe.ask.answer', { v: 1, ask: ask.id, revision: ask.revision, action: 'pick', choices: picked }); }
    /** "Start a new job" on Brick's card. */
    newJob(words, title) { return this.send('m.room.message', { body: words, msgtype: 'm.text', formatted_body: words, 'universe.computer_new_job': { title } }); }
    async download(mxc) {
        const answer = await fetch(`${HS}/_matrix/client/v1/media/download/${mxc.slice(6)}`, { headers: { authorization: `Bearer ${this.state.token}` } });
        if (!answer.ok) throw new Error(`download ${answer.status}`);
        return Buffer.from(await answer.arrayBuffer());
    }
    stop() { this.stopped = true; }
}
