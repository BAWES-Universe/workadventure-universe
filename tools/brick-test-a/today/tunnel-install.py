# Puts the far end of the tunnel on the ONE test computer (as root, outside the home folder, so a fresh home keeps it) and starts it.
import json, os, subprocess, sys, base64, secrets, pathlib, urllib.request
here = pathlib.Path(__file__).parent
computer = json.load(open(sys.argv[1])); keep = pathlib.Path(sys.argv[2]); keep.mkdir(parents=True, exist_ok=True)
plain = sys.argv[3] if len(sys.argv) > 3 else ''
assert computer['template'] == 'universe-brick-testa' and computer['id']
def sh(*a): subprocess.run(a, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
if not (keep/'cert.pem').exists():
    sh('openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','30','-keyout',str(keep/'ca.key'),'-out',str(keep/'ca.pem'),'-subj','/CN=Test A CA')
    sh('openssl','req','-newkey','rsa:2048','-nodes','-keyout',str(keep/'key.pem'),'-out',str(keep/'csr.pem'),'-subj','/CN=universe.test-a.internal')
    (keep/'ext').write_text('subjectAltName=DNS:universe.test-a.internal\n')
    sh('openssl','x509','-req','-in',str(keep/'csr.pem'),'-CA',str(keep/'ca.pem'),'-CAkey',str(keep/'ca.key'),'-CAcreateserial','-days','30','-out',str(keep/'cert.pem'),'-extfile',str(keep/'ext'))
    (keep/'secret').write_text(secrets.token_hex(24))
def b(p): return base64.b64encode(pathlib.Path(p).read_bytes()).decode()
def run(command, **more):
    req = urllib.request.Request(f"https://sandbox.agent37.app/v1/instances/{computer['id']}/exec", data=json.dumps({'command': command, 'user': 'root', **more}).encode(), headers={'X-Agent37-Key': os.environ['AGENT37_API_KEY'], 'content-type': 'application/json', 'user-agent': 'curl/8'})
    return json.load(urllib.request.urlopen(req, timeout=120))
files = {'far.mjs': here/'tunnel-far.mjs', 'key.pem': keep/'key.pem', 'cert.pem': keep/'cert.pem', 'secret': keep/'secret'}
cmd = 'set -e; mkdir -p /opt/test-tunnel; chmod 700 /opt/test-tunnel; ' + ''.join(f"echo {b(p)} | base64 -d > /opt/test-tunnel/{n}; " for n, p in files.items())
cmd += f"echo {b(keep/'ca.pem')} | base64 -d > /usr/local/share/ca-certificates/test-a.crt; update-ca-certificates >/dev/null 2>&1; "
cmd += "grep -q universe.test-a.internal /etc/hosts || echo '127.0.0.1 universe.test-a.internal' >> /etc/hosts; grep -q marina.example /etc/hosts || echo '127.0.0.1 marina.example' >> /etc/hosts; "
cmd += "pkill -f '^node /opt/test-tunnel/far.mjs' || true; sleep 0.5; echo installed"
print(run(cmd))
print({k: v for k, v in run(f'PLAIN_PORTS={plain} exec node /opt/test-tunnel/far.mjs /opt/test-tunnel >/opt/test-tunnel/log 2>&1', background=True).items() if k != 'stdout'})
