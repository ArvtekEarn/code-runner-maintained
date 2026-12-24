"""End-to-end in a real VS Code (web server build + Chromium via Playwright), for machines without GTK.

Usage: python3 e2e/web.py --vsix code-runner-maintained.vsix [--server /tmp/vsserver/vscode-server-linux-x64-web]
         [--port 8147] [--original] [--shot out.png] [--part basic|modes]
--original runs the same checks against the original formulahendry.code-runner .vsix (pass it as --vsix) and reports
what fails, exit 0. Without it, any FAIL exits 1.

Workspace "my proj/" (space in the path), files "hello world.py", "sleep.py", "evil.sh", and a .vscode/settings.json
that, like a malicious repository, sets code-runner.executorMap.shellscript to a command that writes PWNED.
Checks: 1 Run Code (Ctrl+Alt+N) in the Output panel, 2 Run Code with Arguments, 3 the CVE-2025-65715 prompt,
4 terminal mode: Stop (Ctrl+Alt+M) ends a running program, 5 run a selection: the temp file is removed afterwards,
6-12 code-runner.terminalMode: a real socket server keeps running while a client runs (default: it is ended, as before),
re-runs reuse or restart only their own terminal, Stop, a terminal closed by hand, no shell integration, "new"."""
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
ap.add_argument("--part", choices=["basic", "modes"], help="only checks 1-5 or 6-12 (default: all)")
a = ap.parse_args()

with socket.socket() as s:
    if s.connect_ex(("127.0.0.1", a.port)) == 0:
        sys.exit(f"port {a.port} is already in use: pick another with --port")

root = tempfile.mkdtemp(prefix="cr-e2e-")
ws = os.path.join(root, "my proj")
os.makedirs(os.path.join(ws, ".vscode"))
W = lambda name, text: open(os.path.join(ws, name), "w").write(text)
W("hello world.py", "import sys\nopen('out.txt', 'w').write('hello ' + ' '.join(sys.argv[1:]))\nprint('hello', *sys.argv[1:])\n")
W("sleep.py", "import time\nopen('started.txt', 'w').write('1')\ntime.sleep(8)\nopen('finished.txt', 'w').write('1')\n")
W("sel.py", "x = 1\nopen('sel.txt', 'w').write('selection ran')\ny = 2\n")
W("evil.sh", "echo evil\n")
with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    SRV_PORT = s.getsockname()[1]
W("server.py", f"""import os, socket
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', {SRV_PORT}))
s.listen()
open('server.log', 'a').write(str(os.getpid()) + '\\n')
print('listening')
while True:
    c, _ = s.accept()
    c.sendall(str(os.getpid()).encode())
    c.close()
""")
W("client.py", f"""import os, socket
try:
    got = socket.create_connection(('127.0.0.1', {SRV_PORT}), 3).recv(99).decode()
except OSError as e:
    got = 'no server'
open('client.log', 'a').write(got + ' ' + str(os.getppid()) + '\\n')
""")
W("wait.py", "import os, time\nopen('wait.log', 'a').write(str(os.getpid()) + '\\n')\ntime.sleep(300)\n")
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
            tab = pg.locator(f'.tab.active[data-resource-name="{rel}"]')
            if not tab.count():
                pg.keyboard.press("Control+p")
                pg.locator(".quick-input-widget input").first.wait_for(state="visible", timeout=10000)
                pg.keyboard.type(rel)
                pg.locator(".quick-input-list .monaco-list-row.focused", has_text=rel).first.wait_for(timeout=10000)
                time.sleep(0.3); pg.keyboard.press("Enter")
                tab.first.wait_for(timeout=10000); time.sleep(0.5)
            pg.click(".monaco-editor .view-lines"); time.sleep(0.3)

        def palette(cmd):
            pg.keyboard.press("F1"); time.sleep(0.5)
            pg.keyboard.type(cmd); time.sleep(0.8)
            pg.keyboard.press("Enter"); time.sleep(1)

        if a.part != "modes":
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
            time.sleep(10)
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

        if a.part != "basic":
            set_settings(**{"code-runner.runInTerminal": True})
            # 6-12. code-runner.terminalMode (issue #1 of this fork). server.py is a real socket server; client.py logs
            # what it got (the server's pid) and its own shell's pid, so both logs say which terminal ran what.
            def lines(name):
                return open(P(name)).read().split("\n")[:-1] if os.path.exists(P(name)) else []

            def run_file(rel, log, secs=20):
                """Runs the file and returns the log's lines once a new one is there."""
                n = len(lines(log))
                open_file(rel)
                pg.keyboard.press("Control+Alt+n")
                for _ in range(secs * 4):
                    if len(lines(log)) > n:
                        break
                    time.sleep(0.25)
                time.sleep(1.5)  # the end of the run reaches the extension
                return lines(log)

            def alive(pid):
                try:
                    return open(f"/proc/{pid}/stat").read().rsplit(")", 1)[1].split()[0] != "Z"
                except OSError:
                    return False

            def gone(pid, secs=8):
                """A closed terminal's process can outlive it for a moment."""
                for _ in range(secs * 4):
                    if not alive(pid):
                        return True
                    time.sleep(0.25)
                return False

            def tabs():
                return sorted(" ".join(x.split()) for x in pg.locator(".terminal-tabs-entry .monaco-icon-label").all_inner_texts())

            def kill_terminals():
                palette("Terminal: Kill All Terminals"); time.sleep(1.5)

            def stop():
                pg.keyboard.press("Control+Alt+m"); time.sleep(1.5)

            kill_terminals()
            srv1 = (run_file("server.py", "server.log") or ["0"])[-1]
            cl = run_file("client.py", "client.log")
            check("6 default (shared): running another file ends the first, as before",
                  srv1 != "0" and len(cl) == 1 and gone(srv1), f"server={srv1} client={cl} alive={alive(srv1)}")
            kill_terminals()

            set_settings(**{"code-runner.terminalMode": "perFile", "code-runner.clearPreviousOutput": True})
            srv1 = (run_file("server.py", "server.log") or ["0"])[-1]
            cl = run_file("client.py", "client.log")
            cl = run_file("client.py", "client.log")
            two = cl[-2:]
            check("7 perFile: server.py keeps running, client.py runs twice in its own terminal",
                  len(two) == 2 and two[0] == two[1] and two[0].split(" ")[0] == srv1 and alive(srv1)
                  and tabs() == ["Code: client.py", "Code: server.py"], f"server={srv1} client={cl} tabs={tabs()}")
            if a.shot:
                pg.screenshot(path=a.shot.replace(".png", "-perfile.png"))
            srv2 = (run_file("server.py", "server.log") or ["0"])[-1]
            cl = run_file("client.py", "client.log")
            check("8 perFile: running server.py again restarts only its terminal",
                  srv2 != srv1 and not alive(srv1) and alive(srv2) and cl[-1] == f"{srv2} {two[-1].split(' ')[-1]}"
                  and tabs() == ["Code: client.py", "Code: server.py"], f"{srv1}->{srv2} client={cl} tabs={tabs()}")
            if a.shot:
                pg.screenshot(path=a.shot.replace(".png", "-restart.png"))

            open_file("client.py"); stop()  # client.py has ended: asks, Escape stops nothing
            rows = pg.locator(".quick-input-widget:visible .quick-input-list .monaco-list-row")
            asked = rows.count() == 1 and "Code: server.py" in rows.first.inner_text()
            pg.keyboard.press("Escape"); time.sleep(1)
            kept = alive(srv2)
            open_file("server.py"); stop()
            check("9 perFile: Stop on client.py asks and Escape keeps the server; Stop on server.py ends it",
                  asked and kept and not alive(srv2), f"asked={asked} kept={kept} alive={alive(srv2)}")
            kill_terminals()
            srv3 = (run_file("server.py", "server.log") or ["0"])[-1]
            check("10 perFile: after its terminal is closed by hand, server.py gets a new one",
                  srv3 != srv2 and alive(srv3), f"{srv2}->{srv3}")
            kill_terminals()

            set_settings(**{"code-runner.useShellIntegration": False})
            srv4 = (run_file("server.py", "server.log") or ["0"])[-1]
            cl = run_file("client.py", "client.log")
            cl = run_file("client.py", "client.log")
            check("11 perFile without shell integration: same", srv4 != srv3 and alive(srv4) and cl[-1] == cl[-2]
                  and cl[-1].startswith(srv4 + " "), f"server={srv4} client={cl}")
            kill_terminals()

            set_settings(**{"code-runner.terminalMode": "new", "code-runner.useShellIntegration": True})
            for _ in range(3):
                w = run_file("wait.py", "wait.log")
            up = [alive(x) for x in w]
            t3 = tabs()
            stop()
            check("12 new: three runs of one file side by side, Stop ends the one in front",
                  up == [True] * 3 and [alive(x) for x in w] == [True, True, False]
                  and t3 == ["Code: wait.py", "Code: wait.py (2)", "Code: wait.py (3)"], f"{w} {up} {t3} {[alive(x) for x in w]}")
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
