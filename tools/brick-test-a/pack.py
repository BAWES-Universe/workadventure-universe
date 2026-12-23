# Makes one finished run ready for blind scoring: a random code per task, the chat as the person read it, the delivered files and pictures.
# What would show the way (cards, buttons, folder names, tool names) stays out and goes to the closed files, with the timings.
# Usage: pack.py <run folder> <results folder> <closed raw folder>
import datetime, json, pathlib, re, secrets, shutil, sys
run, results, raw = map(pathlib.Path, sys.argv[1:4])
rows = [json.loads(line) for line in (run / 'record.jsonl').read_text().splitlines()]
head = next(row for row in rows if row['kind'] == 'run')
key_file = results.parent / 'key-do-not-open-before-scoring.json'
key = json.loads(key_file.read_text()) if key_file.exists() else {}
HIDE = [(r'/home/node/[^\s`"\')]*', '(a folder on the computer)'), (r'~/[^\s`"\')]*', '(a folder on the computer)'), (r'(?i)\bhermes\b', 'the assistant'), (r'(?i)\bagent37\b', 'the computer')]
def clean(text):
    for pattern, put in HIDE: text = re.sub(pattern, put, text)
    return text
raw_run = raw / f"{run.name}-{secrets.token_hex(3)}"
shutil.copytree(run, raw_run, ignore=shutil.ignore_patterns('person-*.json'))
for folder in sorted(run.glob('task-*')):
    code = secrets.token_hex(4)
    out = results / code
    (out / 'files').mkdir(parents=True)
    lines, last = json.loads((folder / 'chat.json').read_text()), {}
    # A message written further replaces what it said before: only its last text stays on the person's screen
    for n, line in enumerate(lines):
        if line.get('id'): last[line['id']] = n
    start = lines[0]['at'] if lines else 0
    chat = [f"# Task {folder.name[5:]}", '']
    for n, line in enumerate(lines):
        if line.get('tap') and line['tap'] not in ('Stop', 'Take over', 'Hand back'): continue
        if line.get('id') and last[line['id']] != n: continue
        if line.get('step') and not line['files']: continue
        if not (line['text'].strip() or line['files'] or line.get('tap')): continue
        who = 'Person' if line['from'] == 'person' else 'Brick'
        chat.append(f"**{who}**, {(line['at'] - start) / 1000:.0f} s: " + (f"(presses {line['tap']})" if line.get('tap') else clean(line['text'])))
        for file in line['files']:
            chat.append(f"  (file: {file['name']}, {file['bytes']:,} bytes)")
            if file['saved']: shutil.copyfile(folder / file['saved'], out / 'files' / pathlib.Path(file['name']).name)
        chat.append('')
    (out / 'chat.md').write_text('\n'.join(chat))
    checked = run / f"check-{folder.name}"
    if checked.exists():
        for picture in checked.glob('*.jpg'): shutil.copyfile(picture, out / picture.name)
        if (checked / 'check.json').exists(): (out / 'page-check.json').write_text(re.sub(r'"[\w.\- ]+/([\w.\-]+)"', r'"\1"', clean((checked / 'check.json').read_text())))
    # What the test websites really got while this task ran (never from which program: that would show the way)
    began = next((row['at'] for row in rows if row['kind'] == 'task' and row['id'] == folder.name[5:]), None)
    ended = next((row['at'] for row in rows if row['kind'] == 'task_done' and row['id'] == folder.name[5:]), '9')
    asked = [json.loads(line) for line in (run / 'sites.jsonl').read_text().splitlines()]
    asked = [a for a in asked if began and began <= a['at'] <= ended and a['method'] != 'HEAD' and a['path'] not in ('/', '/favicon.ico')]
    if asked:
        when = lambda at: (datetime.datetime.fromisoformat(at.replace('Z', '+00:00')).timestamp() * 1000 - start) / 1000
        (out / 'what-the-websites-got.txt').write_text('\n'.join(f"{when(a['at']):7.1f} s  {a['method']} {a['path']}  {a['body'][:200]}{'reading ' + str(a['reading']) if a.get('reading') else ''}" for a in asked))
    # What was really on the computer when this task ended, and which known file each one is
    there = next((row['files'] for row in rows if row['kind'] == 'on_the_computer' and row['id'] == folder.name[5:]), None)
    if there is not None and folder.name == 'task-8':
        known = {}
        for other in sorted(run.glob('task-*')):
            for line in json.loads((other / 'chat.json').read_text()):
                for file in line['files']: known.setdefault(file['sha256'], f"the same bytes as {file['name']}, {'sent by the person' if line['from'] == 'person' else 'delivered by the Brick'} in task {other.name[5:]}")
        (out / 'what-was-on-the-computer.txt').write_text('\n'.join(f"{pathlib.Path(f['path']).name}  {known.get(f['sha256'], '')}" for f in there))
    done = next((row for row in rows if row['kind'] == 'task_done' and row['id'] == folder.name[5:]), {})
    key[code] = {'way': head['way'], 'task': folder.name[5:], 'raw': raw_run.name, 'first_word_s': done.get('first_word_s'), 'last_word_s': done.get('last_word_s'), 'taps': done.get('taps')}
    print(code, 'task', folder.name[5:])
key_file.write_text(json.dumps(key, indent=1))
