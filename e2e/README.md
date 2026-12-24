# Real VS Code e2e (14 Dec 2026, VS Code server 1.150.0 web + Chromium, Linux, bash)

`python3 e2e/web.py --vsix <file.vsix> [--port 8147] [--original]` — see the docstring. Workspace "my proj/" (space in the path).

| Check | Code Runner (Maintained) 1.0.0 | original formulahendry.code-runner 0.12.2 |
|---|---|---|
| 1 Run Code (Ctrl+Alt+N), "hello world.py", Output panel | PASS | PASS |
| 2 Run Code with Arguments → program gets `a b` | PASS | FAIL (no such command) |
| 3 CVE-2025-65715: `.vscode/settings.json` sets `executorMap.shellscript` to `touch PWNED; bash` → Run | PASS: modal shows the command, Cancel → nothing ran | FAIL: PWNED created, no prompt |
| 4 runInTerminal: a 20 s program, Stop (Ctrl+Alt+M) | PASS: stopped | FAIL: kept running to the end |
| 5 run a selection in the terminal → temp file removed | PASS | FAIL: `tempCodeRunnerFile.py` left in the folder |

Screenshot: `images/vscode-web-e2e.png`. Check the port is free first (another agent's server may be on it).

## Terminal modes (1.1.0, 24 Dec 2026)

`--part modes` runs checks 6-12 only (`--part basic`: 1-5). `server.py` is a real socket server, `client.py` connects to it.

| Check | 1.1.0 | 1.0.2 |
|---|---|---|
| 6 default (`shared`): running another file ends the first | PASS | PASS |
| 7 `perFile`: the server keeps running, the client runs twice in its own terminal | PASS | FAIL (no such setting) |
| 8 `perFile`: running the server again restarts only its terminal | PASS | FAIL |
| 9 `perFile`: Stop asks when the open file isn't running, ends it when it is | PASS | FAIL |
| 10 `perFile`: a terminal closed by hand is replaced | PASS | PASS (shared terminal) |
| 11 `perFile` without shell integration | PASS | FAIL |
| 12 `new`: three runs side by side, Stop ends the one in front | PASS | FAIL |
