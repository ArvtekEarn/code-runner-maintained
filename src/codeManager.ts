"use strict";
import * as fs from "fs";
import * as micromatch from "micromatch";
import * as os from "os";
import { dirname, extname, join } from "path";
import * as vscode from "vscode";
import { buildCommand, clearText, detectShell, resolveExecutor, Shell } from "./command";
import { getPythonPath } from "./python";
import { approvalKey, fromWorkspace, Source } from "./trust";

export const ID = "code-runner-maintained";
const SECTION = "code-runner"; // same settings as the original, so existing settings carry over
const TmpDir = os.tmpdir();

/** Settings a repository must not be able to set while untrusted (CVE-2025-65715); also listed in package.json. */
export const RESTRICTED = ["executorMap", "executorMapByGlob", "executorMapByFileExtension", "customCommand", "cwd",
    "terminalRoot", "defaultLanguage", "respectShebang", "temporaryFileName", "languageIdToFileExtensionMap"];

interface RunOptions {
    languageId?: string | null;
    fileUri?: vscode.Uri | null;
    args?: string;
}

export class CodeManager implements vscode.Disposable {
    private _outputChannel: vscode.OutputChannel;
    private _terminal: vscode.Terminal | null = null;
    private _isRunning = false;
    private _process: any;
    private _terminalExecution: any;
    private _codeFile = "";
    private _isTmpFile = false;
    private _staleTmpFiles: string[] = [];
    private _languageId = "";
    private _cwd = "";
    private _runFromExplorer = false;
    private _document: vscode.TextDocument | undefined;
    private _workspaceFolder: string | undefined;
    private _disposables: vscode.Disposable[] = [];
    private _restrictedOk = false;

    constructor(private _context: vscode.ExtensionContext) {
        this._outputChannel = vscode.window.createOutputChannel("Code");
        const anyWindow: any = vscode.window;
        if (anyWindow.onDidEndTerminalShellExecution) {
            this._disposables.push(anyWindow.onDidEndTerminalShellExecution((e: any) => {
                if (this._terminalExecution && e.execution === this._terminalExecution) {
                    this._terminalExecution = undefined;
                    this.setRunning(false);
                    this.removeTmpFile();
                }
            }));
        }
    }

    public onDidCloseTerminal(t: vscode.Terminal): void {
        if (t === this._terminal) {
            this._terminal = null;
            if (this._terminalExecution) {
                this._terminalExecution = undefined;
                this.setRunning(false);
            }
        }
    }

    public async run(opts: RunOptions = {}) {
        if (this._isRunning && !this._terminalExecution) {
            vscode.window.showInformationMessage("Code is already running!");
            return;
        }
        const fileUri = opts.fileUri || null;
        this._runFromExplorer = this.checkIsRunFromExplorer(fileUri);
        if (this._runFromExplorer && fileUri) {
            this._document = await vscode.workspace.openTextDocument(fileUri);
        } else {
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                this._document = editor.document;
            } else {
                vscode.window.showInformationMessage("No code found or selected.");
                return;
            }
        }
        this.initialize();
        const doc = this._document;
        const explicit = !!opts.languageId;
        const cfg = this.config();
        const resolved = resolveExecutor({
            executorMap: cfg.get<any>("executorMap") || {},
            executorMapByGlob: cfg.get<any>("executorMapByGlob"),
            executorMapByFileExtension: cfg.get<any>("executorMapByFileExtension"),
            defaultLanguage: cfg.get<string>("defaultLanguage"),
            respectShebang: cfg.get<boolean>("respectShebang"),
        }, explicit ? opts.languageId! : doc.languageId, explicit, doc.fileName, doc.lineCount ? doc.lineAt(0).text : "",
            (base, glob) => micromatch.isMatch(base, glob));
        this._languageId = resolved.languageId;
        if (resolved.executor == null) {
            vscode.window.showInformationMessage("Code language not supported or defined.");
            return;
        }
        if (!(await this.approve(resolved.source as Source, resolved.key, resolved.executor))) {
            return;
        }
        await this.getCodeFileAndExecute(extname(doc.fileName), resolved.executor, true, opts.args);
    }

    public async runWithArgs(fileUri?: vscode.Uri) {
        const target = fileUri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
        const key = "args:" + (target ? target.toString() : "");
        const last = this._context.workspaceState.get<string>(key, "");
        const args = await vscode.window.showInputBox({
            title: "Run Code with Arguments",
            prompt: "Arguments passed to the program (remembered for this file)",
            value: last,
            placeHolder: "e.g. input.txt --verbose",
        });
        if (args === undefined) {
            return;
        }
        await this._context.workspaceState.update(key, args);
        await this.run({ fileUri: fileUri || null, args });
    }

    public async runCustomCommand() {
        if (this._isRunning && !this._terminalExecution) {
            vscode.window.showInformationMessage("Code is already running!");
            return;
        }
        this._runFromExplorer = false;
        const editor = vscode.window.activeTextEditor;
        this._document = editor ? editor.document : undefined;
        this.initialize();
        const executor = this.config().get<string>("customCommand") || "";
        if (!(await this.approve("customCommand", undefined, executor))) {
            return;
        }
        if (this._document) {
            await this.getCodeFileAndExecute(extname(this._document.fileName), executor, false);
        } else {
            this._codeFile = "";
            this._isTmpFile = false;
            await this.executeCommand(executor, false);
        }
    }

    public async runByLanguage() {
        const executorMap = this.config().get<any>("executorMap") || {};
        const languageId = await vscode.window.showQuickPick(Object.keys(executorMap), { placeHolder: "Type or select language to run" });
        if (languageId !== undefined) {
            await this.run({ languageId });
        }
    }

    public stop(): void {
        if (this._terminalExecution && this._terminal) {
            this._terminal.sendText("\u0003", false); // Ctrl+C in the terminal (#374: Stop did nothing in terminal mode)
            return;
        }
        this.stopRunning();
    }

    public dispose() {
        this.stopRunning();
        this.removeTmpFile();
        for (const f of this._staleTmpFiles) {
            tryUnlink(f);
        }
        this._disposables.forEach((d) => d.dispose());
    }

    private setRunning(running: boolean) {
        this._isRunning = running;
        vscode.commands.executeCommand("setContext", `${ID}.codeRunning`, running);
    }

    private checkIsRunFromExplorer(fileUri: vscode.Uri | null): boolean {
        const editor = vscode.window.activeTextEditor;
        if (!fileUri || !fileUri.fsPath) {
            return false;
        }
        if (!editor) {
            return true;
        }
        return fileUri.fsPath !== editor.document.uri.fsPath;
    }

    private stopRunning() {
        if (this._isRunning && this._process) {
            this.setRunning(false);
            const kill = require("tree-kill");
            kill(this._process.pid);
        }
    }

    /** Settings of the original's namespace; in Restricted Mode workspace values of RESTRICTED keys are ignored. */
    private config(): vscode.WorkspaceConfiguration {
        const real = this._document ? vscode.workspace.getConfiguration(SECTION, this._document.uri) : vscode.workspace.getConfiguration(SECTION);
        if (vscode.workspace.isTrusted) {
            return real;
        }
        return new Proxy(real, {
            get(target, prop, receiver) {
                if (prop === "get") {
                    return (key: string, def?: any) => {
                        if (!RESTRICTED.includes(key)) {
                            return target.get(key, def);
                        }
                        const i = target.inspect<any>(key);
                        const v = i && (i.globalValue !== undefined ? i.globalValue : i.defaultValue);
                        return v === undefined ? def : v;
                    };
                }
                return Reflect.get(target, prop, receiver);
            },
        });
    }

    /**
     * CVE-2025-65715. Asks before running a command that the workspace's own settings define (a cloned repository
     * can put any shell command in .vscode/settings.json), and before anything in Restricted Mode.
     */
    private async approve(source: Source, key: string | undefined, executor: string): Promise<boolean> {
        if (!vscode.workspace.isTrusted) {
            if (this._restrictedOk) {
                return true;
            }
            const pick = await vscode.window.showWarningMessage(
                "Restricted Mode: this folder is not trusted, so its own Code Runner settings are ignored. Run the file with your settings?",
                { modal: true, detail: `Command: ${executor}` }, "Run", "Manage Workspace Trust");
            if (pick === "Manage Workspace Trust") {
                vscode.commands.executeCommand("workbench.trust.manage");
                return false;
            }
            this._restrictedOk = pick === "Run";
            return this._restrictedOk;
        }
        if (!this.config().get<boolean>("confirmWorkspaceCommands", true)) {
            return true;
        }
        const setting = source === "defaultLanguage" ? "executorMap" : source;
        if (setting === "shebang" || setting === "none") {
            return true;
        }
        const inspected = this.config().inspect<any>(setting);
        if (!fromWorkspace(setting as Source, key, inspected as any, executor)) {
            return true;
        }
        const k = "approved:" + approvalKey(setting as Source, key, executor);
        if (this._context.workspaceState.get<boolean>(k)) {
            return true;
        }
        const pick = await vscode.window.showWarningMessage(
            `This workspace's settings (.vscode/settings.json) define the command Code Runner is about to run (code-runner.${setting}${key ? ` → ${key}` : ""}). Run it?`,
            { modal: true, detail: `Command: ${executor}\n\nOnly run commands you recognise: a repository can put any shell command here. You are asked again if it changes.` },
            "Run", "Open Settings");
        if (pick === "Open Settings") {
            vscode.commands.executeCommand("workbench.action.openWorkspaceSettingsFile");
            return false;
        }
        if (pick === "Run") {
            await this._context.workspaceState.update(k, true);
            return true;
        }
        return false;
    }

    private initialize(): void {
        const cfg = this.config();
        this._cwd = cfg.get<string>("cwd") || "";
        this._workspaceFolder = this.getWorkspaceFolder();
        if (this._cwd) {
            return;
        }
        if ((cfg.get<boolean>("fileDirectoryAsCwd") || !this._workspaceFolder) && this._document && !this._document.isUntitled) {
            this._cwd = dirname(this._document.fileName);
        } else {
            this._cwd = this._workspaceFolder || "";
        }
        if (!this._cwd) {
            this._cwd = TmpDir;
        }
    }

    private getWorkspaceFolder(): string | undefined {
        if (vscode.workspace.workspaceFolders) {
            if (this._document) {
                const wf = vscode.workspace.getWorkspaceFolder(this._document.uri);
                if (wf) {
                    return wf.uri.fsPath;
                }
            }
            return vscode.workspace.workspaceFolders[0].uri.fsPath;
        }
        return undefined;
    }

    private async getCodeFileAndExecute(fileExtension: string, executor: string, appendFile = true, args?: string) {
        const doc = this._document!;
        const editor = vscode.window.activeTextEditor;
        const selection = editor && editor.document === doc ? editor.selection : undefined;
        const cfg = this.config();
        const whole = this._runFromExplorer || !selection || selection.isEmpty || cfg.get<boolean>("ignoreSelection");

        this.removeTmpFile();
        if (whole && !doc.isUntitled) {
            this._isTmpFile = false;
            this._codeFile = doc.fileName;
            if (cfg.get<boolean>("saveAllFilesBeforeRun")) {
                await vscode.workspace.saveAll();
            } else if (cfg.get<boolean>("saveFileBeforeRun")) {
                await doc.save();
            }
        } else {
            let text = whole ? doc.getText() : doc.getText(selection);
            if (this._languageId === "php") {
                text = text.trim();
                if (!text.startsWith("<?php")) {
                    text = "<?php\r\n" + text;
                }
            }
            this._isTmpFile = true;
            const folder = doc.isUntitled ? this._cwd : dirname(doc.fileName);
            this.createRandomFile(text, folder, fileExtension);
        }
        await this.executeCommand(executor, appendFile, args);
    }

    private createRandomFile(content: string, folder: string, fileExtension: string) {
        let fileType = "";
        const map = this.config().get<any>("languageIdToFileExtensionMap") || {};
        if (this._languageId && map[this._languageId]) {
            fileType = map[this._languageId];
        } else if (fileExtension) {
            fileType = fileExtension;
        } else {
            fileType = "." + this._languageId;
        }
        const name = this.config().get<string>("temporaryFileName") || "temp" + Math.random().toString(36).replace(/[^a-z]+/g, "").substr(0, 10);
        this._codeFile = join(folder, name + fileType);
        fs.writeFileSync(this._codeFile, content);
    }

    /** #338: the temp file of a selection run is removed when the run ends (terminal runs too, not left behind). */
    private removeTmpFile() {
        if (this._isTmpFile && this._codeFile) {
            if (!tryUnlink(this._codeFile)) {
                this._staleTmpFiles.push(this._codeFile);
            }
            this._isTmpFile = false;
        }
    }

    private async executeCommand(executor: string, appendFile = true, args?: string) {
        if (this.config().get<boolean>("runInTerminal")) {
            await this.executeCommandInTerminal(executor, appendFile, args);
        } else {
            await this.executeCommandInOutputChannel(executor, appendFile, args);
        }
    }

    private async command(executor: string, appendFile: boolean, args: string | undefined, shell: Shell): Promise<string> {
        if (!this._codeFile) {
            return executor + (args ? " " + args : "");
        }
        const needsPython = executor.includes("$pythonPath");
        return buildCommand(executor, {
            codeFile: this._codeFile,
            workspaceRoot: this._workspaceFolder,
            pythonPath: needsPython ? await getPythonPath(this._document) : undefined,
        }, { appendFile, args, shell, terminalRoot: this.config().get<string>("terminalRoot") });
    }

    private terminalShell(t: vscode.Terminal | null): Shell {
        const state: any = t && t.state;
        const opts: any = t && t.creationOptions;
        const shellPath: string | undefined = (opts && opts.shellPath) || vscode.env.shell;
        const profile = os.platform() === "win32"
            ? vscode.workspace.getConfiguration("terminal").get<string>("integrated.defaultProfile.windows") : undefined;
        if (state && state.shell) { // VS Code ≥ 1.98 reports the running shell: bash, zsh, pwsh, cmd, gitbash, wsl...
            const s = String(state.shell).toLowerCase();
            if (s === "pwsh" || s === "powershell") {
                return "powershell";
            }
            if (os.platform() === "win32") {
                if (s === "gitbash") {
                    return "git-bash";
                }
                if (s === "wsl") {
                    return "wsl-bash";
                }
                if (s === "cmd") {
                    return "cmd";
                }
            }
        }
        return detectShell(os.platform(), shellPath, profile);
    }

    /** Waits until a new terminal's shell is ready (#1251: first character dropped; #1252: venv not yet active). */
    private async waitUntilReady(t: vscode.Terminal): Promise<void> {
        const timeout = Math.max(0, this.config().get<number>("terminalReadyTimeout", 3000));
        await t.processId;
        const anyT: any = t;
        const anyWindow: any = vscode.window;
        if (!anyT.shellIntegration && anyWindow.onDidChangeTerminalShellIntegration && timeout > 0) {
            await new Promise<void>((resolve) => {
                const d = anyWindow.onDidChangeTerminalShellIntegration((e: any) => {
                    if (e.terminal === t) {
                        done();
                    }
                });
                const h = setTimeout(done, timeout);
                function done() {
                    clearTimeout(h);
                    d.dispose();
                    resolve();
                }
            });
        }
        const extra = this.config().get<number>("terminalStartupDelay", 0);
        if (extra > 0) {
            await new Promise((r) => setTimeout(r, extra));
        }
    }

    private async executeCommandInTerminal(executor: string, appendFile = true, args?: string) {
        const cfg = this.config();
        if (this._terminal && (cfg.get<boolean>("restartTerminalBeforeRun") || this._terminalExecution)) {
            // #1285, #56: a previous run still waiting for input (or the user asked for a fresh shell each time)
            this._terminal.dispose();
            this._terminal = null;
            this._terminalExecution = undefined;
        }
        let isNewTerminal = false;
        if (!this._terminal) {
            this._terminal = vscode.window.createTerminal({ name: "Code" });
            isNewTerminal = true;
        }
        const t = this._terminal;
        t.show(cfg.get<boolean>("preserveFocus"));
        if (isNewTerminal) {
            await this.waitUntilReady(t);
        }
        const shell = this.terminalShell(t);
        let command = await this.command(executor, appendFile, args, shell);
        if (cfg.get<boolean>("fileDirectoryAsCwd")) {
            let cwd = `cd "${this._cwd}"`;
            if (shell === "wsl-bash" || shell === "git-bash") {
                cwd = buildCwd(this._cwd, shell, cfg.get<string>("terminalRoot"));
            }
            command = shell === "powershell" ? `${cwd}; ${command}` : shell === "cmd" ? `cd /d "${this._cwd}" && ${command}` : `${cwd} && ${command}`;
        }
        if (cfg.get<boolean>("clearPreviousOutput") && !isNewTerminal) {
            // #832, #704, #1241: clear *this* terminal (the clear command acts on the active one)
            if (vscode.window.activeTerminal === t) {
                await vscode.commands.executeCommand("workbench.action.terminal.clear");
            } else {
                t.sendText(clearText(shell));
            }
        }
        const si: any = (t as any).shellIntegration;
        if (si && cfg.get<boolean>("useShellIntegration", true)) {
            this._terminalExecution = si.executeCommand(command);
            this.setRunning(true);
        } else {
            t.sendText(command);
        }
    }

    private async executeCommandInOutputChannel(executor: string, appendFile = true, args?: string) {
        this.setRunning(true);
        const cfg = this.config();
        if (cfg.get<boolean>("clearPreviousOutput")) {
            this._outputChannel.clear();
        }
        const showExecutionMessage = cfg.get<boolean>("showExecutionMessage");
        this._outputChannel.show(cfg.get<boolean>("preserveFocus"));
        const spawn = require("child_process").spawn;
        const shell: Shell = os.platform() === "win32" ? "cmd" : "posix";
        const command = await this.command(executor, appendFile, args, shell);
        if (showExecutionMessage) {
            this._outputChannel.appendLine("[Running] " + command);
        }
        const startTime = Date.now();
        const isTmp = this._isTmpFile;
        const codeFile = this._codeFile;
        this._isTmpFile = false; // this run owns its temp file now
        try {
            this._process = spawn(command, [], { cwd: this._cwd, shell: true });
        } catch (e) {
            this.setRunning(false);
            this._outputChannel.appendLine(String(e));
            return;
        }
        this._process.stdout.on("data", (data: Buffer) => this._outputChannel.append(data.toString()));
        this._process.stderr.on("data", (data: Buffer) => this._outputChannel.append(data.toString()));
        this._process.on("error", (e: Error) => this._outputChannel.appendLine(String(e)));
        this._process.on("close", (code: number) => {
            this.setRunning(false);
            const elapsed = (Date.now() - startTime) / 1000;
            this._outputChannel.appendLine("");
            if (showExecutionMessage) {
                this._outputChannel.appendLine("[Done] exited with code=" + code + " in " + elapsed + " seconds");
                this._outputChannel.appendLine("");
            }
            if (isTmp) {
                tryUnlink(codeFile);
            }
        });
    }
}

function buildCwd(cwd: string, shell: Shell, terminalRoot?: string): string {
    const prefix = terminalRoot ? terminalRoot : shell === "wsl-bash" ? "/mnt/" : "/";
    const p = cwd.replace(/([A-Za-z]):\\/g, (_m, d: string) => `${prefix}${d.toLowerCase()}/`).replace(/\\/g, "/");
    return `cd "${p}"`;
}

function tryUnlink(f: string): boolean {
    try {
        fs.unlinkSync(f);
        return true;
    } catch (e: any) {
        return e && e.code === "ENOENT";
    }
}
