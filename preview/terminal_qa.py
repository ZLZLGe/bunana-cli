"""Drive the packaged SSH wizard in a real pseudo-terminal on macOS/Linux."""
import json
import os
import pathlib
import pty
import re
import select
import subprocess
import tarfile
import tempfile
import time
import urllib.request

site = os.getenv("PREVIEW_URL", "http://127.0.0.1:41325")
if not re.fullmatch(r"http://127\.0\.0\.1:\d+", site):
    raise ValueError("Local preview only")
root = pathlib.Path.cwd()

def post(route, body, access=None):
    headers = {"Content-Type": "application/json"}
    if access:
        headers["Authorization"] = "Bearer " + access
    request = urllib.request.Request(site + route, data=json.dumps(body).encode(), headers=headers)
    return json.load(urllib.request.urlopen(request))["data"]

with tempfile.TemporaryDirectory(dir=root / ".work") as tmp:
    folder = pathlib.Path(tmp)
    (folder / "home").mkdir()
    version = json.loads((root / "package.json").read_text())["version"]
    with tarfile.open(root / "artifacts" / f"bunana-{version}.tgz") as archive:
        archive.extractall(folder, filter="data")
    auth = post("/api/user/login", {"username":"preview", "password":os.getenv("PREVIEW_PASSWORD", "BuNaNa-Preview-2026")})
    code = post("/api/client/auth/code", {}, auth["access_token"])["code"]
    cmd = ["node", str(folder / "package/dist/bin/bunana.mjs"), "--local-preview="+site]
    env = {**os.environ, "HOME":str(folder/"home"), "SSH_CONNECTION":"local QA", "TERM":"dumb"}
    master, slave = pty.openpty()
    p = subprocess.Popen([*cmd,"--code="+code], stdin=slave,stdout=slave,stderr=slave,env=env)
    os.close(slave)
    try:
        buffer = bytearray()
        def wait_for(text):
            needle = text.encode()
            until = time.monotonic() + 25
            while needle not in buffer:
                if time.monotonic() >= until:
                    raise RuntimeError("Missing terminal text " + text)
                if select.select([master], [], [], 0.25)[0]:
                    buffer.extend(os.read(master,16384))
            end = buffer.index(needle) + len(needle)
            chunk = bytes(buffer[:end])
            del buffer[:end]
            return chunk
        wait_for("4. OpenCode")
        menu = wait_for("退出：").decode()
        assert "5. Claude 桌面版" in menu and "签到" not in menu and "充值" in menu and "分组" in menu
        os.write(master, "充值\r".encode())
        wait_for(site + "/wallet")
        wait_for("退出：")
        os.write(master, "诊断\r".encode())
        wait_for("BuNaNa CLI · 配置诊断")
        wait_for("4. OpenCode")
        wait_for("退出：")
        os.write(master, b"q\r")
        # Drain the PTY while Node restores terminal settings (TCSADRAIN on macOS).
        deadline=time.monotonic()+12
        while p.poll() is None and time.monotonic()<deadline:
            if select.select([master],[],[],0.1)[0]:
                try: os.read(master,16384)
                except OSError: break
        assert p.wait(timeout=2)==0
    finally:
        if p.poll() is None:
            p.terminate()
        os.close(master)
        subprocess.run([*cmd,"logout"],env=env,stdout=subprocess.DEVNULL)
print("PASS SSH-style pseudo-terminal menu, wallet, diagnostics and exit")
