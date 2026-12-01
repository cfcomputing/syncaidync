"""Exercise an extracted release binary with a temporary home and an empty workspace."""

import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen


def smoke(binary, home):
    key = secrets.token_hex(32)
    env = dict(os.environ, SYNCAIDYNC_HOME=str(home), SYNCAIDYNC_KEY=key,
               SYNCAIDYNC_ROOTS=str(home), SYNCAIDYNC_NO_UPDATE_CHECK="1", SHELL="/bin/sh")
    env.pop("SYNCAIDYNC_WEB_DIR", None)
    init = home / "shell-init"
    init.write_text('printf "started\\n" >> smoke-starts\n')
    env["ENV"] = str(init)
    proc = subprocess.Popen([binary, "--port", "0", "--no-open"], env=env, cwd=home,
                            stdout=subprocess.PIPE, text=True)
    try:
        line = proc.stdout.readline().strip()
        if not line.startswith("SyncAiDync is listening on 127.0.0.1:"):
            raise RuntimeError("The packaged server did not start on loopback")
        base = "http://" + line.split()[-1]

        def request(path, body=None):
            data = None if body is None else json.dumps(body).encode()
            headers = {"Origin": base, "Authorization": "Bearer " + key,
                       "Content-Type": "application/json"}
            with urlopen(Request(base + path, data=data, headers=headers), timeout=10) as res:
                return res.read()

        assert b"/js/main.js" in request("/")
        assert request("/js/main.js").strip()
        sessions = "/api/v1/sessions"
        session = json.loads(request(sessions, {"agent": "shell", "workspace": {"kind": "scratch"}}))
        path = sessions + "/" + session["id"]
        marker = Path(session["workspace"]["path"]) / "smoke-starts"

        def await_start(count):
            for _ in range(100):
                if marker.exists() and len(marker.read_text().splitlines()) == count:
                    return
                time.sleep(0.05)
            raise RuntimeError("Shell did not start in the expected workspace")

        assert session["live"]
        await_start(1)
        assert json.loads(request(path + "/stop", {}))["state"] == "ended"
        resumed = json.loads(request(path + "/resume", {}))
        assert resumed["live"] and resumed["id"] == session["id"]
        await_start(2)
        request(path + "/stop", {})
        print("Embedded board, Shell and resume passed")
    finally:
        proc.send_signal(signal.SIGINT)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as folder:
        smoke(str(Path(sys.argv[1]).resolve()), Path(folder))
