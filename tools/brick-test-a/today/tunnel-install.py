# Puts the far end of the tunnel on the ONE test computer (as root, outside the home folder, so a fresh home keeps it) and starts it.
import hashlib, json, os, subprocess, sys, base64, secrets, time, pathlib, urllib.request
here = pathlib.Path(__file__).parent
computer = json.load(open(sys.argv[1])); keep = pathlib.Path(sys.argv[2]); keep.mkdir(parents=True, exist_ok=True)
plain = sys.argv[3] if len(sys.argv) > 3 else ''
assert computer['template'] == 'universe-brick-testa' and computer['id']
def sh(*a): subprocess.run(a, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
if not (keep/'cert.pem').exists():
    sh('openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','30','-keyout',str(keep/'ca.key'),'-out',str(keep/'ca.pem'),'-subj','/CN=Test A CA')
    sh('openssl','req','-newkey','rsa:2048','-nodes','-keyout',str(keep/'key.pem'),'-out',str(keep/'csr.pem'),'-subj','/CN=universe.testa.example')
    (keep/'ext').write_text('subjectAltName=DNS:universe.testa.example\n')
    sh('openssl','x509','-req','-in',str(keep/'csr.pem'),'-CA',str(keep/'ca.pem'),'-CAkey',str(keep/'ca.key'),'-CAcreateserial','-days','30','-out',str(keep/'cert.pem'),'-extfile',str(keep/'ext'))
    (keep/'secret').write_text(secrets.token_hex(24))
def b(p): return base64.b64encode(pathlib.Path(p).read_bytes()).decode()
def run(command, **more):
    req = urllib.request.Request(f"https://sandbox.agent37.app/v1/instances/{computer['id']}/exec", data=json.dumps({'command': command, 'user': 'root', **more}).encode(), headers={'X-Agent37-Key': os.environ['AGENT37_API_KEY'], 'content-type': 'application/json', 'user-agent': 'curl/8'})
    return json.load(urllib.request.urlopen(req, timeout=120))
files = {'far.mjs': here/'tunnel-far.mjs', 'key.pem': keep/'key.pem', 'cert.pem': keep/'cert.pem', 'secret': keep/'secret'}
cmd = 'set -e; mkdir -p /opt/test-tunnel; chmod 700 /opt/test-tunnel; ' + ''.join(f"echo {b(p)} | base64 -d > /opt/test-tunnel/{n}; " for n, p in files.items())
cmd += f"echo {b(keep/'ca.pem')} | base64 -d > /usr/local/share/ca-certificates/test-a.crt; update-ca-certificates >/dev/null 2>&1; "
cmd += "grep -q universe.testa.example /etc/hosts || echo '127.0.0.1 universe.testa.example' >> /etc/hosts; grep -q hillside.example /etc/hosts || echo '127.0.0.1 hillside.example' >> /etc/hosts; "
cmd += "pkill -f '^node /opt/test-tunnel/far.mjs' || true; sleep 0.5; echo installed"
# In real life the road to Universe and to websites is there from the computer's first second. So the far end also starts with the computer itself: every start
# begins with entrypoint.sh, which now opens this road first, and universe-up (run before today's way uses the computer) waits until a call has come through, 20 s at most
start = f"""#!/bin/sh
exec 9>/opt/test-tunnel/lock; flock 9
grep -q universe.testa.example /etc/hosts || echo '127.0.0.1 universe.testa.example' >> /etc/hosts
grep -q hillside.example /etc/hosts || echo '127.0.0.1 hillside.example' >> /etc/hosts
pgrep -f '^node /opt/test-tunnel/far.mjs' >/dev/null && exit 0
PLAIN_PORTS={plain} PATH=/usr/local/bin:/usr/bin:/bin setsid nohup node /opt/test-tunnel/far.mjs /opt/test-tunnel >/opt/test-tunnel/log 2>&1 9>&- </dev/null &
for i in $(seq 1 20); do curl -ksS -m 1 -o /dev/null https://universe.testa.example:8443/ 2>/dev/null && break; sleep 0.3; done
"""
cmd += f"; echo {base64.b64encode(start.encode()).decode()} | base64 -d > /opt/test-tunnel/start; chmod 755 /opt/test-tunnel/start; "
cmd += "grep -q test-tunnel/start /usr/local/bin/entrypoint.sh || sed -i '1a (sudo -n /opt/test-tunnel/start >/dev/null 2>&1 &)' /usr/local/bin/entrypoint.sh; "
cmd += "grep -q test-tunnel/start /usr/local/bin/universe-up || sed -i '1a [ \"$1\" = \"--child\" ] || sudo -n /opt/test-tunnel/start >/dev/null 2>&1' /usr/local/bin/universe-up"
def answers(tries):
    for _ in range(tries):
        seen = run(f"for n in 1 2 3; do curl -sS -m 15 -o /dev/null -w '%{{http_code}} ' http://hillside.example:{port}/ || true; done").get('stdout', '').split()
        if len(seen) == 3 and '000' not in seen: print('tunnel answers', seen); return True
        if tries > 1: time.sleep(3)
    return False
port = plain.split(',')[0] if plain else ''
if port and 'yes' in run(f"pgrep -f '^node /opt/test-tunnel/far.mjs' >/dev/null && grep -q test-tunnel/start /usr/local/bin/entrypoint.sh && echo {hashlib.sha256((here/'tunnel-far.mjs').read_bytes()).hexdigest()}'  /opt/test-tunnel/far.mjs' | sha256sum -c --quiet && echo yes").get('stdout', '') and answers(1): sys.exit(0)
print(run(cmd))
print(run('/opt/test-tunnel/start'))
# Nothing goes on before calls from the computer have really come through (any answer counts: no test site may be up yet)
if port and not answers(20): raise SystemExit('the tunnel does not answer')
