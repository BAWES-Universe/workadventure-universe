# The scored rounds: three full rounds, each with every set of tasks in each way, in a random order inside the round that is written down
# before the first run. If the money runs out, the finished rounds still compare fairly.
# Runs one after the other (there is one test computer) and carries on where it stopped. Usage: rounds.py <work folder> <last round to run> [floor in dollars]
# WAYS=hands runs only that way (a repair round). SONGS names the folder with the songs
# With SAFE_COPY set to a folder, every run is also kept there as one archive (the shared folder changes mp3 files, and this container can go away)
# Stops by itself when the shared wallet reaches the floor (live computers use the same wallet) or the test computer's own limit is near.
import json, os, pathlib, random, secrets, subprocess, sys, time, urllib.request
work = pathlib.Path(sys.argv[1]); upto = int(sys.argv[2]); floor = float(sys.argv[3]) if len(sys.argv) > 3 else 15
here = pathlib.Path(__file__).parent; work.mkdir(parents=True, exist_ok=True)
plan = work / 'order.json'
if not plan.exists():
    seed = secrets.randbits(32)
    dice = random.Random(seed); runs = []
    for n in (1, 2, 3):
        one = [{'way': way, 'tasks': tasks, 'repeat': n} for way in os.environ.get('WAYS', 'today,hands,hermes').split(',') for tasks in ('1+2+8', '3', '4', '5', '6', '7')]
        dice.shuffle(one); runs += one
    commit = subprocess.check_output(['git', '-C', str(here), 'rev-parse', 'HEAD'], text=True).strip()
    plan.write_text(json.dumps({'seed': seed, 'frozen_at': commit, 'runs': runs}, indent=1))
order = json.loads(plan.read_text())
computer = json.load(open(os.environ.get('TEST_COMPUTER_FILE', '/mnt/project-files/one-brick-23-dec/test-a/build/test-computer.json')))['id']
def ask(path):
    req = urllib.request.Request(f'https://api.agent37.com{path}', headers={'authorization': f"Bearer {os.environ['AGENT37_API_KEY']}", 'user-agent': 'curl/8'})
    return json.load(urllib.request.urlopen(req, timeout=60))
def wallet(): return float(ask('/v1/billing')['balance_usd'])
def room():
    return ask(f'/v1/instances/{computer}/budget')['monthly_remaining_micros'] / 1e6
def keep(name):
    safe = os.environ.get('SAFE_COPY')
    if not safe: return
    pathlib.Path(safe).mkdir(parents=True, exist_ok=True); target = pathlib.Path(safe) / f'{name}.tar.gz'
    parts = [p.name for p in sorted(work.glob(f'{name}*')) if p.name == name or p.name.startswith(f'{name}.')]
    subprocess.run(['tar', '-czf', '/tmp/safe-copy.tar.gz', '-C', str(work), *parts, 'order.json', 'progress.log'], check=True)
    target.write_bytes(pathlib.Path('/tmp/safe-copy.tar.gz').read_bytes())
for n, run in enumerate(order['runs'], 1):
    out = work / f"run-{n:02d}"
    if (out / 'finished').exists(): continue
    if run['repeat'] > upto: print(f'rounds 1 to {upto} are done'); break
    left = wallet()
    if left < floor: raise SystemExit(f'stopped before run {n}: the wallet is at ${left:.2f}')
    if room() < 0.5: raise SystemExit(f"stopped before run {n}: the computer's own limit has ${room():.2f} left")
    for again in (False, True):
        # A run that was cut off keeps its record, under its own name, and is reported as broken
        if out.exists():
            broken = work / f"run-{n:02d}-broken-{int(time.time())}"; out.rename(broken)
            log = pathlib.Path(f'{out}.log')
            if log.exists(): log.rename(f'{broken}.log')
        began = time.time()
        subprocess.run([str(here / 'one-run.sh'), run['way'], run['tasks'], str(out)])
        log = pathlib.Path(f'{out}.log'); ended = log.read_text().strip().split('\n')[-1] if log.exists() else 'never started'
        if ended == 'finished with 0': break
        with open(work / 'progress.log', 'a') as f: f.write(f"{time.strftime('%H:%M')} run {n} BROKE ({ended})\n")
        keep(f'run-{n:02d}')
        if pathlib.Path(os.environ.get('SAFE_COPY') or '/nowhere').exists(): (pathlib.Path(os.environ['SAFE_COPY']) / f'run-{n:02d}.tar.gz').rename(pathlib.Path(os.environ['SAFE_COPY']) / f'run-{n:02d}-broken-{int(time.time())}.tar.gz')
        # The test's own machinery failed. Once more by itself; twice in a row needs a look
        if again or room() < 0.5 or wallet() < floor: raise SystemExit(f'run {n} broke: {ended}')
    (out / 'finished').write_text(str(round(time.time() - began)))
    with open(work / 'progress.log', 'a') as f: f.write(f"{time.strftime('%H:%M')} run {n} of {len(order['runs'])} done in {(time.time() - began) / 60:.0f} min, wallet ${wallet():.2f}\n")
    keep(f'run-{n:02d}')
