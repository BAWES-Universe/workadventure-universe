"""Build the test's own copy of the computer image and make the one throwaway computer. Run: python3 make-computer.py CONTEXT.tar.gz OUT.json

The template name is the test's own. The computer gets no AI budget (0) and no `creation_id`, so live Orbit never counts it as a Brick's.
"""
import json, os, sys, time, urllib.request, urllib.error

API = "https://api.agent37.com"
NAME = "universe-brick-testa"
KEY = os.environ["AGENT37_API_KEY"]

def call(method, url, body=None, headers=None, raw=None, timeout=120):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(url, data=data, method=method, headers=headers if headers is not None else {"Authorization": f"Bearer {KEY}", "Content-Type": "application/json", "User-Agent": "test-client"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            text = r.read().decode()
            return json.loads(text) if text.strip().startswith(("{", "[")) else text
    except urllib.error.HTTPError as e:
        raise SystemExit(f"{method} {url.split('?')[0]} -> {e.code} {e.read().decode()[:300]}")

def main(context, out):
    if os.path.exists(out):
        raise SystemExit(f"{out} exists: the one test computer was already made")
    data = open(context, "rb").read()
    build = call("POST", f"{API}/v1/template-builds", {"name": NAME, "size_bytes": len(data), "default_port": 3737})
    call("PUT", build["upload_url"], raw=data, headers={"Content-Length": str(len(data)), "User-Agent": "test-client"})
    call("POST", f"{API}/v1/template-builds/{build['id']}/start")
    while True:
        state = call("GET", f"{API}/v1/template-builds/{build['id']}/logs?offset=0")
        if state.get("status") in ("succeeded", "failed"):
            break
        time.sleep(10)
    if state["status"] != "succeeded":
        raise SystemExit("image build failed: " + str(state.get("error")) + str(state.get("data", ""))[-800:])
    started = time.time()
    made = call("POST", f"{API}/v1/instances", {
        "template": NAME, "name": "testa-throwaway", "region": "us",
        "resources": {"cpu": 2, "memory": 4, "disk": 4}, "metadata": {"purpose": "test-a"},
        "budget": {"monthly_cap_micros": 0, "credit_micros": 0},
        "auto_sleep": True, "idle_timeout_seconds": 900, "network": "allow-all",
    })
    with open(out, "w") as f:
        json.dump({"id": made["id"], "url": made.get("url"), "template": NAME, "template_revision": state.get("template", {}).get("revision"), "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "create_seconds": round(time.time() - started, 1)}, f, indent=2)
    print(open(out).read())

if __name__ == "__main__":
    main(*sys.argv[1:3])
