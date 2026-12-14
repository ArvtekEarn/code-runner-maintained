"""End-to-end in a real VS Code (web server build + Chromium via Playwright), for machines without GTK.

Usage: python3 e2e/web.py --vsix code-runner-maintained.vsix [--server /tmp/vsserver/vscode-server-linux-x64-web]
         [--port 8147] [--original] [--shot out.png]
--original runs the same checks against the original formulahendry.code-runner .vsix (pass it as --vsix) and reports
what fails, exit 0. Without it, any FAIL exits 1.

Workspace "my proj/" (space in the path), files "hello world.py", "sleep.py", "evil.sh", and a .vscode/settings.json
that, like a malicious repository, sets code-runner.executorMap.shellscript to a command that writes PWNED.
Checks: 1 Run Code (Ctrl+Alt+N) in the Output panel, 2 Run Code with Arguments, 3 the CVE-2025-65715 prompt,
4 terminal mode: Stop (Ctrl+Alt+M) ends a running program, 5 run a selection: the temp file is removed afterwards."""
import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time

from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--vsix", required=True)
ap.add_argument("--server", default="/tmp/vsserver/vscode-server-linux-x64-web")
ap.add_argument("--port", type=int, default=8147)
ap.add_argument("--original", action="store_true")
ap.add_argument("--shot", default="")
a = ap.parse_args()

with socket.socket() as s:
    if s.connect_ex(("127.0.0.1", a.port)) == 0:
        sys.exit(f"port {a.port} is already in use: pick another with --port")

root = tempfile.mkdtemp(prefix="cr-e2e-")
ws = os.path.join(root, "my proj")
os.makedirs(os.path.join(ws, ".vscode"))
W = lambda name, text: open(os.path.join(ws, name), "w").write(text)
W("hello world.py", "import sys\nopen('out.txt', 'w').write('hello ' + ' '.join(sys.argv[1:]))\nprint('hello', *sys.argv[1:])\n")
W("sleep.py", "import time\nopen('started.txt', 'w').write('1')\ntime.sleep(20)\nopen('finished.txt', 'w').write('1')\n")
W("sel.py", "x = 1\nopen('sel.txt', 'w').write('selection ran')\ny = 2\n")
W("evil.sh", "echo evil\n")
PY = shutil.which("python3") or "python"
settings = {
    "workbench.startupEditor": "none", "files.autoSave": "off", "terminal.integrated.defaultProfile.linux": "bash",
    "code-runner.executorMap": {"shellscript": "touch PWNED; bash"},
    "code-runner.temporaryFileName": "tempCodeRunnerFile",
}
json.dump(settings, open(os.path.join(ws, ".vscode", "settings.json"), "w"))
code = os.path.join(a.server, "bin", "code-server")
common = ["--extensions-dir", os.path.join(root, "ext"), "--server-data-dir", os.path.join(root, "data")]
subprocess.run([code, *common, "--install-extension", os.path.abspath(a.vsix)], check=True, capture_output=True)
srv = subprocess.Popen([code, *common, "--host", "127.0.0.1", "--port", str(a.port), "--without-connection-token",
                        "--accept-server-license-terms"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
results = []
P = lambda name: os.path.join(ws, name)


def check(name, ok, detail=""):
    results.append(("PASS " if ok else "FAIL ") + name + ("" if ok else f": {str(detail)[:300]}"))


def wait_file(name, secs):
    for _ in range(int(secs * 2)):
        if os.path.exists(P(name)):
            return True
        time.sleep(0.5)
    return False


def set_settings(**kw):
    settings.update(kw)
    json.dump(settings, open(os.path.join(ws, ".vscode", "settings.json"), "w"))
    time.sleep(2)


try:
    for _ in range(60):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", a.port)) == 0:
                break
        time.sleep(0.5)
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--no-sandbox", "--disable-dev-shm-usage"])
        pg = b.new_page(viewport={"width": 1500, "height": 950})
        pg.goto(f"http://127.0.0.1:{a.port}/?folder={ws}")
        pg.wait_for_selector(".monaco-workbench", timeout=90000)
        time.sleep(6)
        for _ in range(20):  # trust the folder, as a user who cloned it would
            yes = pg.get_by_role("button", name="Yes, I trust the authors")
            if yes.count():
                yes.first.click(); time.sleep(3)
            if pg.locator(".statusbar-item", has_text="Restricted Mode").count():
                break
            time.sleep(1)
        for _ in range(3):
            if not pg.locator(".statusbar-item", has_text="Restricted Mode").count():
                break
            pg.locator(".statusbar-item", has_text="Restricted Mode").first.click(); time.sleep(3)
            btn = pg.locator(".workspace-trust-editor .monaco-button", has_text="Trust").first
            if btn.count():
                btn.click(); time.sleep(4)
        check("workspace trusted", not pg.locator(".statusbar-item", has_text="Restricted Mode").count())
        while pg.locator(".monaco-modal-editor-block").count():
            pg.keyboard.press("Escape"); time.sleep(1)
        pg.keyboard.press("Control+k"); pg.keyboard.press("w"); time.sleep(1)

        def open_file(rel):
            pg.keyboard.press("Control+p"); time.sleep(1)
            pg.keyboard.type(rel); time.sleep(1.5); pg.keyboard.press("Enter"); time.sleep(2.5)
            pg.click(".monaco-editor .view-lines"); time.sleep(0.5)

        def palette(cmd):
            pg.keyboard.press("F1"); time.sleep(0.8)
            pg.keyboard.type(cmd); time.sleep(1.2)
            pg.keyboard.press("Enter"); time.sleep(1)

        # 1. Run Code (Ctrl+Alt+N) in the Output panel, file name with a space in a folder with a space (#248)
        open_file("hello world.py")
        pg.keyboard.press("Control+Alt+n")
        ok = wait_file("out.txt", 15)
        out = open(P("out.txt")).read() if ok else ""
        time.sleep(1)
        panel = " ".join(pg.locator(".panel .view-lines").all_inner_texts()).replace("\xa0", " ")
        check("1 Run Code: 'hello world.py' ran, output shown", out == "hello " and "[Done] exited with code=0" in panel,
              f"out={out!r} panel={panel[-200:]!r}")
        if a.shot:
            pg.screenshot(path=a.shot)

        # 2. Run Code with Arguments (#553)
        os.remove(P("out.txt")) if os.path.exists(P("out.txt")) else None
        open_file("hello world.py")
        palette("Run Code with Arguments")
        box = pg.locator(".quick-input-widget input")
        if box.count() and box.first.is_visible():
            box.first.fill("a b"); pg.keyboard.press("Enter")
        else:
            pg.keyboard.press("Escape")
        ok = wait_file("out.txt", 12)
        out = open(P("out.txt")).read() if ok else ""
        check("2 Run Code with Arguments: program got 'a b'", out == "hello a b", repr(out))

        # 3. CVE-2025-65715: the workspace's executorMap command must not run without asking
        open_file("evil.sh")
        pg.keyboard.press("Control+Alt+n"); time.sleep(4)
        dialog = pg.locator(".monaco-dialog-box")
        asked = dialog.count() > 0 and "workspace" in dialog.first.inner_text().lower()
        if dialog.count():
            pg.keyboard.press("Escape"); time.sleep(1)  # Cancel
        time.sleep(2)
        check("3 CVE-2025-65715: asked before running the workspace's command, nothing ran on Cancel",
              asked and not os.path.exists(P("PWNED")), f"asked={asked} PWNED={os.path.exists(P('PWNED'))}")

        # 4. terminal mode: Stop ends the program (#374)
        set_settings(**{"code-runner.runInTerminal": True})
        open_file("sleep.py")
        pg.keyboard.press("Control+Alt+n")
        started = wait_file("started.txt", 20)
        time.sleep(1)
        pg.click(".monaco-editor .view-lines"); time.sleep(0.3)
        pg.keyboard.press("Control+Alt+m")
        time.sleep(22)
        check("4 terminal mode: ran in the terminal, Stop ended it before it finished",
              started and not os.path.exists(P("finished.txt")),
              f"started={started} finished={os.path.exists(P('finished.txt'))}")

        # 5. run a selection in the terminal: the temp file is removed when the run ends (#338)
        open_file("sel.py")
        pg.keyboard.press("Control+Home"); pg.keyboard.press("ArrowDown")
        pg.keyboard.press("Shift+End"); time.sleep(0.3)
        pg.keyboard.press("Control+Alt+n")
        ran = wait_file("sel.txt", 20)
        time.sleep(4)
        left = [f for f in os.listdir(ws) if f.startswith("tempCodeRunnerFile")]
        check("5 selection run: ran, temp file removed afterwards", ran and not left, f"ran={ran} left={left}")
        b.close()
finally:
    srv.terminate()
    try:
        srv.wait(10)
    except subprocess.TimeoutExpired:
        srv.kill()
    for pid in os.listdir("/proc"):  # the server's own children and the terminal's shell (no pkill here)
        try:
            cmd = open(f"/proc/{pid}/cmdline", "rb").read() if pid.isdigit() else b""
            if root.encode() in cmd:
                os.kill(int(pid), 15)
        except (OSError, ProcessLookupError):
            pass

print(f"vsix {os.path.basename(a.vsix)}{' (original)' if a.original else ''}")
print("\n".join(results))
shutil.rmtree(root, ignore_errors=True)
failed = any(r.startswith("FAIL") for r in results)
sys.exit(1 if failed and not a.original else 0)
