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
