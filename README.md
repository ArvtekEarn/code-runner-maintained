# Code Runner (Maintained)

Run code files and snippets in **C, C++, Java, JavaScript, TypeScript, PHP, Python, Go, Rust, Ruby, C#, Kotlin, Dart, Lua, Perl, R, Swift, Julia, Haskell, Zig, Bash, PowerShell** and 40 more languages with one click or `Ctrl+Alt+N`, in the Output panel or the terminal.

A maintained fork of [Code Runner](https://github.com/formulahendry/vscode-code-runner) by Jun Han (MIT), whose last release was 0.12.2 in April 2024. **Same settings (`code-runner.*`), same shortcuts:** install this one, uninstall the original, and everything you configured keeps working. Also on [Open VSX](https://open-vsx.org/extension/arvtekearn/code-runner-maintained) for VSCodium, Cursor, Windsurf and Gitpod.

![Run Code in VS Code 1.150](images/vscode-web-e2e.png)

## What this fork fixes

| Problem in 0.12.2 | Here |
|---|---|
| **CVE-2025-65715**: a repository's `.vscode/settings.json` can set `code-runner.executorMap` to any shell command, run the moment you press Run ([#1272](https://github.com/formulahendry/vscode-code-runner/issues/1272)) | Asks first, showing the exact command, once per workspace and command (`code-runner.confirmWorkspaceCommands`). In Restricted Mode the workspace's own Code Runner settings are ignored. |
| Python ignores the interpreter you selected; venv/conda/pipenv not used ([#395](https://github.com/formulahendry/vscode-code-runner/issues/395), [#1252](https://github.com/formulahendry/vscode-code-runner/issues/1252)) | Python runs with the interpreter selected in the Python extension (`$pythonPath`); without it, `python3` where there is no `python` (macOS, most Linux). |
| First character of the command dropped in a new terminal ("ython file.py"), code running before the venv is active ([#1251](https://github.com/formulahendry/vscode-code-runner/issues/1251), [#1252](https://github.com/formulahendry/vscode-code-runner/issues/1252)) | Waits until the new terminal's shell is ready (`code-runner.terminalReadyTimeout`, `code-runner.terminalStartupDelay`). |
| **Stop** does nothing when running in the terminal ([#374](https://github.com/formulahendry/vscode-code-runner/issues/374)); running again types into the program still waiting for input ([#1285](https://github.com/formulahendry/vscode-code-runner/issues/1285), [#56](https://github.com/formulahendry/vscode-code-runner/issues/56)) | Stop (`Ctrl+Alt+M` or the stop button) works in the terminal; a run that is still going is restarted; `code-runner.restartTerminalBeforeRun` for a fresh shell every time. |
| No way to pass arguments ([#553](https://github.com/formulahendry/vscode-code-runner/issues/553), [#1125](https://github.com/formulahendry/vscode-code-runner/issues/1125)) | **Run Code with Arguments...** (button next to Run), remembered per file; `$args` placeholder. |
| C/C++/Rust fail on file or folder names with spaces ([#248](https://github.com/formulahendry/vscode-code-runner/issues/248)); PowerShell `&&` errors and quoted programs ([#491](https://github.com/formulahendry/vscode-code-runner/issues/491)) | Names are quoted where needed, the built program is one quoted path, PowerShell chains use `if ($?)` and `&`. Same commands as 0.12.2 on ordinary paths (tested on every default executor). |
| `clearPreviousOutput` doesn't clear the terminal ([#832](https://github.com/formulahendry/vscode-code-runner/issues/832), [#704](https://github.com/formulahendry/vscode-code-runner/issues/704), [#1241](https://github.com/formulahendry/vscode-code-runner/issues/1241)) | Clears the Code terminal itself. |
| `tempCodeRunnerFile.*` left in your folder after running a selection in the terminal ([#338](https://github.com/formulahendry/vscode-code-runner/issues/338)) | Removed when the run ends. |
| Run button can't be hidden for one language, e.g. Dart ([#674](https://github.com/formulahendry/vscode-code-runner/issues/674), [#1269](https://github.com/formulahendry/vscode-code-runner/issues/1269)) | `code-runner.hideRunIconForLanguages: ["dart"]`. |
| C# needs the dead `scriptcs` ([#1282](https://github.com/formulahendry/vscode-code-runner/pull/1282)) | `dotnet run file.cs` (.NET 10 file-based apps). |
| Telemetry on by default, sending your run commands; 1.5 MB package with `node_modules` ([#1290](https://github.com/formulahendry/vscode-code-runner/issues/1290)) | No telemetry. One bundled file, ~50 kB. |

## Usage

* **Run:** `Ctrl+Alt+N`, the ▶ button in the editor title, right-click in the editor or the Explorer, or `F1` → **Code Runner: Run Code**. With text selected, only the selection runs.
* **Run with arguments:** `F1` → **Code Runner: Run Code with Arguments...**
* **Stop:** `Ctrl+Alt+M`, the stop button, or `F1` → **Code Runner: Stop Code Run**.
* **Pick a language:** `Ctrl+Alt+J` (**Run By Language**). **Custom command:** `Ctrl+Alt+K` (`code-runner.customCommand`).
* **A server and a client at the same time:** set `"code-runner.runInTerminal": true` and `"code-runner.terminalMode": "perFile"`.
* Input (`input()`, `scanf`, `Scanner`): set `"code-runner.runInTerminal": true`; the Output panel is read-only.

If the original Code Runner is still installed, both add a Run button and the same shortcuts: uninstall the original (your settings stay).

## Configuration

Make sure the executor PATH of each language is set in the environment variable.
You could also add entry into `code-runner.executorMap` to set the executor PATH.
e.g. To set the executor PATH for ruby, php and html:
```json
{
    "code-runner.executorMap": {
        "javascript": "node",
        "php": "C:\\php\\php.exe",
        "python": "$pythonPath -u $fullFileName",
        "perl": "perl",
        "ruby": "C:\\Ruby23-x64\\bin\\ruby.exe",
        "go": "go run",
        "html": "\"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe\"",
        "java": "cd $dir && javac $fileName && java $fileNameWithoutExt",
        "c": "cd $dir && gcc $fileName -o $fileNameWithoutExt && $dir$fileNameWithoutExt"
    }
}
```
**Supported customized parameters**
  * $workspaceRoot: The path of the folder opened in VS Code
  * $dir: The directory of the code file being run
  * $dirWithoutTrailingSlash: The directory of the code file being run without a trailing slash
  * $fullFileName: The full name of the code file being run
  * $fileName: The base name of the code file being run, that is the file without the directory
  * $fileNameWithoutExt: The base name of the code file being run without its extension
  * $driveLetter: The drive letter of the code file being run (Windows only)
  * $pythonPath: The path of Python interpreter (set by `Python: Select Interpreter` command)

  * $args: The arguments typed in **Run Code with Arguments...** (appended at the end when `$args` is not used)

**Back slash and spaces:** in JSON, write a back slash as `\\`. File and folder names with spaces are quoted for you; quote an executor path that has spaces yourself with `\"`.

You could set the executor per filename [glob](https://en.wikipedia.org/wiki/Glob_(programming)):
```json
{
    "code-runner.executorMapByGlob": {
        "pom.xml": "cd $dir && mvn clean package",
        "*.test.js": "tap",
        "*.js": "node"
    }
}
```

Besides, you could set the default language to run:
```json
{
    "code-runner.defaultLanguage": "javascript"
}
```
**For the default language:** It should be set with language id defined in [VS Code](https://github.com/Microsoft/vscode/tree/master/extensions). The languages you could set are `java, c, cpp, javascript, php, python, perl, ruby, go, lua, groovy, powershell, bat, shellscript, fsharp, csharp, vbscript, typescript, coffeescript, swift, r, clojure, haxe, objective-c, rust, racket, ahk, autoit, kotlin, dart, pascal, haskell, nim, d, lisp`

Also, you could set the executor per file extension:
```json
{
    "code-runner.executorMapByFileExtension": {
        ".vbs": "cscript //Nologo"
    }
}
```

To set the custom command to run:
```json
{
    "code-runner.customCommand": "echo Hello"
}
```

To set the the working directory:
```json
{
    "code-runner.cwd": "path/to/working/directory"
}
```

To set whether to clear previous output before each run (default is false):
```json
{
    "code-runner.clearPreviousOutput": false
}
```

To set whether to save all files before running (default is false):
```json
{
    "code-runner.saveAllFilesBeforeRun": false
}
```

To set whether to save the current file before running (default is false):
```json
{
    "code-runner.saveFileBeforeRun": false
}
```

To set whether to show extra execution message like [Running] ... and [Done] ... (default is true):
```json
{
    "code-runner.showExecutionMessage": true
}
```

**[REPL support]** To set whether to run code in Integrated Terminal (default is false):
```json
{
    "code-runner.runInTerminal": false
}
```

To keep a server running while you run a client (or any other file), give each file its own terminal (default is `shared`):
```json
{
    "code-runner.runInTerminal": true,
    "code-runner.terminalMode": "perFile"
}
```
| `terminalMode` | Run | Stop (`Ctrl+Alt+M`) |
|---|---|---|
| `shared` | One `Code` terminal. Running another file ends a run that is still going. | Ends the run in the `Code` terminal. |
| `perFile` | One terminal per file: `Code: server.py`, `Code: client.py`. Running a file again reuses its terminal; if it is still running, it is ended first (`Ctrl+C`; if it hasn't ended after 2 seconds, its terminal is replaced). Other files keep running. | Ends the run of the file open in the editor, else the run in the terminal in front. If neither is running, it asks which run to stop. |
| `new` | A new terminal every time, `Code: client.py`, `Code: client.py (2)`... Earlier ones stay open until you close them. | As `perFile`; when the open file runs several times, the one in the terminal in front, else the latest. |

Files with the same name get their folder in the terminal name (`Code: api/server.py`). A selection, **Run By Language** and the custom command use the terminal of the open file. Without [shell integration](https://code.visualstudio.com/docs/terminal/shell-integration) (e.g. cmd.exe) files still get their own terminals, but the extension can't tell whether a program is still running: Stop does nothing, and a run in a terminal that is still busy is typed into the program there, unless `code-runner.restartTerminalBeforeRun` is on.

To set whether to preserve focus on code editor after code run is triggered (default is true, the code editor will keep focus; when it is false, Terminal or Output Channel will take focus):
```json
{
    "code-runner.preserveFocus": true
}
```

`code-runner.ignoreSelection`: Whether to ignore selection to always run entire file. (Default is **false**)

`code-runner.showRunIconInEditorTitleMenu`: Whether to show 'Run Code' icon in editor title menu. (Default is **true**)

`code-runner.showRunCommandInEditorContextMenu`: Whether to show 'Run Code' command in editor context menu. (Default is **true**)

`code-runner.showRunCommandInExplorerContextMenu`: Whether to show 'Run Code' command in explorer context menu. (Default is **true**)

`code-runner.showStopIconInEditorTitleMenu`: Whether to show 'Stop Code Run' icon in editor title menu when code is running. (Default is **true**)

`code-runner.terminalRoot`: For Windows system, replaces the Windows style drive letter in the command with a Unix style root when using a custom shell as the terminal, like Bash or Cgywin. Example: Setting this to `/mnt/` will replace `C:\path` with `/mnt/c/path` (Default is **""**)

`code-runner.temporaryFileName`: Temporary file name used in running selected code snippet. When it is set as empty, the file name will be random. (Default is **"tempCodeRunnerFile"**)

`code-runner.respectShebang`: Whether to respect Shebang to run code. (Default is **true**)

### Settings added by this fork

| Setting | Default | |
|---|---|---|
| `code-runner.confirmWorkspaceCommands` | `true` | Ask before running a command defined by the workspace's own settings (CVE-2025-65715). Only in your user settings. |
| `code-runner.hideRunIconForLanguages` | `[]` | Language ids without the Run button, e.g. `["dart"]`. |
| `code-runner.restartTerminalBeforeRun` | `false` | Fresh terminal for every run (with `terminalMode` `perFile`: only that file's terminal is replaced). |
| `code-runner.terminalMode` | `"shared"` | Which terminal a run uses with `runInTerminal`: `shared`, `perFile` (a server and a client side by side) or `new`. See above. |
| `code-runner.terminalReadyTimeout` | `3000` | Max ms to wait for a new terminal's shell before sending the command. |
| `code-runner.terminalStartupDelay` | `0` | Extra ms after that, for slow conda/venv activation. |
| `code-runner.useShellIntegration` | `true` | Run through terminal shell integration when available (Stop, temp-file clean-up). |

`code-runner.enableAppInsights` is gone: this fork sends no telemetry.

## About CWD Setting (current working directory)
1. By default, use the `code-runner.cwd` setting
2. If `code-runner.cwd` is not set and `code-runner.fileDirectoryAsCwd` is `true`, use the directory of the file to be executed
3. If `code-runner.cwd` is not set and `code-runner.fileDirectoryAsCwd` is `false`, use the path of root folder that is open in VS Code
4. If no folder is open, use the os temp folder

## Notes
* Objective-C runs on macOS only.
* C#: needs the .NET 10 SDK (`dotnet run file.cs`). Prefer scriptcs? Set `"code-runner.executorMap": { "csharp": "scriptcs" }`.
* TypeScript needs [ts-node](https://github.com/TypeStrong/ts-node) (or set `"typescript": "npx tsx"`); Clojure needs [Leiningen](https://leiningen.org/) and [lein-exec](https://github.com/kumarshantanu/lein-exec).

## Issues and credits
Report problems at [ArvtekEarn/code-runner-maintained](https://github.com/ArvtekEarn/code-runner-maintained/issues). Based on Code Runner by [Jun Han](https://github.com/formulahendry) and its contributors (MIT). Not affiliated with the original author or Microsoft.
