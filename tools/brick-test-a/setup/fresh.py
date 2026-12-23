# A fresh home folder on the ONE test computer, the same for every way: everything in the home is removed, the computer restarts and
# writes its own first files again, Universe's parts are brought up once, and it restarts once more so the agent reads its model settings.
# The tunnel (outside the home) is started again last. Usage: fresh.py <test-computer.json> <tunnel keep folder> <plain ports>
import json, os, subprocess, sys, time, urllib.request, pathlib
computer = json.load(open(sys.argv[1])); ID = computer['id']
assert computer['template'] == 'universe-brick-testa' and ID == 'edgdiwczev'
KEY = os.environ['AGENT37_API_KEY']
def call(url, body=None, headers=None, timeout=180):
    req = urllib.request.Request(url, data=None if body is None else json.dumps(body).encode(), headers={'content-type': 'application/json', 'user-agent': 'curl/8', **headers})
    return json.load(urllib.request.urlopen(req, timeout=timeout))
def run(command, user=None):
    return call(f'https://sandbox.agent37.app/v1/instances/{ID}/exec', {'command': command, **({'user': user} if user else {})}, {'X-Agent37-Key': KEY})
def api(path, body=None): return call(f'https://api.agent37.com/v1/instances/{ID}{path}', body, {'Authorization': f'Bearer {KEY}'})
def boot():
    try: return run('cat /proc/sys/kernel/random/boot_id; date +%s').get('stdout', '').split('\n')[0]
    except Exception: return ''
def restart():
    before = boot(); api('/restart', {})
    for _ in range(80):
        time.sleep(3)
        now = boot()
        if now and now != before: break
    else: raise SystemExit('the computer did not restart')
    for _ in range(60):
        try:
            if call(f"{computer['url']}/v1/health", None, {'X-Agent37-Key': KEY}, 15).get('healthy') is True: return
        except Exception: pass
        time.sleep(3)
    raise SystemExit('the computer is not healthy')
began = time.time()
print('home had', run("find /home/node -xdev -type f | wc -l")['stdout'].strip(), 'files')
run("pkill -KILL -u node -f 'chromium|universe-|hermes|agent37-gateway' ; sleep 1; find /home/node -mindepth 1 -maxdepth 1 -exec rm -rf {} + ; rm -rf /var/lib/universe/marks /tmp/* 2>/dev/null; true", 'root')
restart()
print('first start:', run('universe-up')['stdout'].strip().split('\n')[-1])
# The test websites live on this computer's own loopback (it cannot be given another address), which its agent refuses as private.
# Real sites are public, so the agent's own setting lets them through: the same in every way
print('test sites allowed:', run("cd ~/.hermes && printf 'security:\n  allow_private_urls: true\n' >> config.yaml && grep -c allow_private_urls config.yaml")['stdout'].strip())
restart()
up = run('universe-up')['stdout'].strip().split('\n')[-1]
print('second start:', up)
if 'ready=1 restart=0' not in up: time.sleep(5); up = run('universe-up')['stdout'].strip().split('\n')[-1]; print(up)
assert 'ready=1 restart=0' in up
subprocess.run([sys.executable, str(pathlib.Path(__file__).parent.parent / 'today/tunnel-install.py'), sys.argv[1], sys.argv[2], sys.argv[3]], check=True)
print(run('ls -A /home/node | tr "\\n" " "; ls ~/Outputs | wc -l; grep default: ~/.hermes/config.yaml')['stdout'])
print(f'fresh in {time.time() - began:.0f}s')
