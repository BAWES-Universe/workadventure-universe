# The scored rounds: every set of tasks, in each way, three times, in one random order that is written down before the first run.
# Runs one after the other (there is one test computer) and carries on where it stopped. Usage: rounds.py <work folder> [floor in dollars]
# Stops by itself when the shared wallet reaches the floor: live computers use the same wallet.
import json, os, pathlib, random, secrets, subprocess, sys, time, urllib.request
work = pathlib.Path(sys.argv[1]); floor = float(sys.argv[2]) if len(sys.argv) > 2 else 15
here = pathlib.Path(__file__).parent; work.mkdir(parents=True, exist_ok=True)
plan = work / 'order.json'
if not plan.exists():
    seed = secrets.randbits(32)
    runs = [{'way': way, 'tasks': tasks, 'repeat': n} for n in (1, 2, 3) for way in ('today', 'hands', 'hermes') for tasks in ('1+2+8', '3', '4', '5', '6', '7')]
    random.Random(seed).shuffle(runs)
    commit = subprocess.check_output(['git', '-C', str(here), 'rev-parse', 'HEAD'], text=True).strip()
    plan.write_text(json.dumps({'seed': seed, 'frozen_at': commit, 'runs': runs}, indent=1))
order = json.loads(plan.read_text())
def wallet():
    req = urllib.request.Request('https://api.agent37.com/v1/billing', headers={'authorization': f"Bearer {os.environ['AGENT37_API_KEY']}", 'user-agent': 'curl/8'})
    return float(json.load(urllib.request.urlopen(req, timeout=60))['balance_usd'])
for n, run in enumerate(order['runs'], 1):
    out = work / f"run-{n:02d}"
    if (out / 'finished').exists(): continue
    left = wallet()
    if left < floor: raise SystemExit(f'stopped before run {n}: the wallet is at ${left:.2f}')
    # A run that was cut off keeps its record, under its own name, and is reported as broken
    if out.exists(): out.rename(work / f"run-{n:02d}-broken-{int(time.time())}")
    began = time.time()
    subprocess.run([str(here / 'one-run.sh'), run['way'], run['tasks'], str(out)])
    log = pathlib.Path(f'{out}.log'); ended = log.read_text().strip().split('\n')[-1] if log.exists() else 'never started'
    if ended != 'finished with 0':
        with open(work / 'progress.log', 'a') as f: f.write(f"{time.strftime('%H:%M')} run {n} BROKE ({ended})\n")
        raise SystemExit(f'run {n} broke: {ended}')
    (out / 'finished').write_text(str(round(time.time() - began)))
    with open(work / 'progress.log', 'a') as f: f.write(f"{time.strftime('%H:%M')} run {n} of {len(order['runs'])} done in {(time.time() - began) / 60:.0f} min, wallet ${wallet():.2f}\n")
