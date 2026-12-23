"""Run after npm run build in backend. Pass a Chromium executable as the only argument."""
import json
import os
from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import time

import requests

from test_laptop_fans import STATES, VENDORS, expected, sample

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"


def collect_cases(port):
    rows = []
    url = f"http://127.0.0.1:{port}/api/telemetry"
    with requests.Session() as session:
        session.trust_env = False
        for vendor in VENDORS:
            for state, cpu, gpu in STATES:
                body = sample(vendor, cpu, gpu)
                body.update(timestamp=datetime.now(timezone.utc).isoformat(), cpu={}, ram={}, disk={},
                            host_profile={"hostname": vendor})
                session.post(url, json=body, timeout=5).raise_for_status()
                response = session.get(url + "/latest", params={"host": vendor}, timeout=5)
                response.raise_for_status()
                latest = response.json()
                case = vendor + "/" + state
                want = (expected(vendor, cpu), expected(vendor, gpu))
                actual = (latest["cpuFanRpm"], latest["gpuAdapters"][0]["gpuFanRpm"])
                if actual != want:
                    raise AssertionError(f"{case}: API returned {actual}, expected {want}")
                rows.append({"case": case, "latest": latest, "cpu": want[0], "gpu": want[1]})
    return rows


def check_panel(browser, temp, rows):
    site = temp / "site"
    site.mkdir()
    for module in ("studio-overview.js", "studio-hardware-case.js", "studio-alert-copy.js"):
        shutil.copy(BACKEND / "public" / module, site)
    html = (BACKEND / "test/laptop-fan-panel.html").read_text(encoding="utf-8-sig")
    (site / "index.html").write_text(html.replace("FIXTURES", json.dumps(rows)), encoding="utf-8")
    handler = partial(SimpleHTTPRequestHandler, directory=str(site))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            result = subprocess.run([browser, "--headless", "--disable-gpu", "--no-first-run",
                                     f"--user-data-dir={temp / 'profile'}", "--dump-dom",
                                     f"http://127.0.0.1:{server.server_port}/"],
                                    capture_output=True, encoding="utf-8", errors="replace", timeout=45, check=True)
        finally:
            server.shutdown()
    if f"<body>PASS {len(rows) * 2}</body>" not in result.stdout:
        raise AssertionError(result.stdout[-2000:])
    print(f"{len(rows)} API samples and {len(rows) * 2} rendered fan readings passed.")


def main(browser):
    with TemporaryDirectory() as directory:
        temp = Path(directory)
        ready = temp / "port"
        env = dict(os.environ, DONANIM_READY_FILE=str(ready), DB_TYPE="sqlite", SQLITE_PATH=str(temp / "test.sqlite"),
                   PORT="0", BIND_HOST="127.0.0.1")
        with subprocess.Popen(["node", "dist/main.js"], cwd=BACKEND, env=env, stdin=subprocess.PIPE,
                              stdout=subprocess.DEVNULL) as backend:
            try:
                deadline = time.monotonic() + 25
                while not ready.exists():
                    if backend.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("Test backend did not start")
                    time.sleep(0.1)
                check_panel(browser, temp, collect_cases(int(ready.read_text())))
            finally:
                backend.stdin.close()
                try:
                    backend.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    backend.kill()


if __name__ == "__main__":
    main(sys.argv[1])
