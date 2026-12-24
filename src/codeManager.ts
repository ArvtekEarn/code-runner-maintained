"use strict";
import * as fs from "fs";
import * as micromatch from "micromatch";
import * as os from "os";
import { basename, dirname, extname, join } from "path";
import * as vscode from "vscode";
import { buildCommand, clearText, detectShell, resolveExecutor, Shell } from "./command";
import { getPythonPath } from "./python";
import { freeFile, Slot, terminalMode, TerminalPool } from "./terminals";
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

/** One run. Its own object, so that a run started while another still waits for its terminal can't change it. */
interface Run {
    document?: vscode.TextDocument;
    fromExplorer: boolean;
    languageId: string;
    cwd: string;
    workspaceFolder?: string;
    codeFile: string;
    isTmpFile: boolean;
}

type TerminalSlot = Slot<vscode.Terminal, any>;

export class CodeManager implements vscode.Disposable {
    private _outputChannel: vscode.OutputChannel;
    private _terminals = new TerminalPool<vscode.Terminal, any>();
    private _outputRunning = false;
    private _process: any;
    private _tmpFile = ""; // of the last run in the shared terminal
    private _staleTmpFiles: string[] = [];
    private _document: vscode.TextDocument | undefined; // of the last run
    private _disposables: vscode.Disposable[] = [];
    private _restrictedOk = false;

    constructor(private _context: vscode.ExtensionContext) {
        this._outputChannel = vscode.window.createOutputChannel("Code");
        const anyWindow: any = vscode.window;
        if (anyWindow.onDidEndTerminalShellExecution) {
            this._disposables.push(anyWindow.onDidEndTerminalShellExecution((e: any) => {
                const slot = e.execution && this._terminals.byExecution(e.execution);
                if (slot) {
                    slot.execution = undefined;
                    this.updateRunning();
                    if (slot.mode === "shared") {
                        this.removeTmpFile();
                    } else {
                        this.removeSlotTmpFile(slot);
                    }
                }
            }));
        }
    }

    public onDidCloseTerminal(t: vscode.Terminal): void {
        const slot = this._terminals.byTerminal(t);
        if (slot) {
            this._terminals.remove(slot);
            this.removeSlotTmpFile(slot);
            this.updateRunning();
        }
    }

    public async run(opts: RunOptions = {}) {
        if (this._outputRunning) {
            vscode.window.showInformationMessage("Code is already running!");
            return;
        }
        const fileUri = opts.fileUri || null;
        const fromExplorer = this.checkIsRunFromExplorer(fileUri);
        let doc: vscode.TextDocument;
        if (fromExplorer && fileUri) {
            doc = await vscode.workspace.openTextDocument(fileUri);
        } else {
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                doc = editor.document;
            } else {
                vscode.window.showInformationMessage("No code found or selected.");
                return;
            }
        }
        const run = this.newRun(doc, fromExplorer);
        const explicit = !!opts.languageId;
        const cfg = this.config(doc);
        const resolved = resolveExecutor({
            executorMap: cfg.get<any>("executorMap") || {},
            executorMapByGlob: cfg.get<any>("executorMapByGlob"),
            executorMapByFileExtension: cfg.get<any>("executorMapByFileExtension"),
            defaultLanguage: cfg.get<string>("defaultLanguage"),
            respectShebang: cfg.get<boolean>("respectShebang"),
        }, explicit ? opts.languageId! : doc.languageId, explicit, doc.fileName, doc.lineCount ? doc.lineAt(0).text : "",
            (base, glob) => micromatch.isMatch(base, glob));
        run.languageId = resolved.languageId;
        if (resolved.executor == null) {
            vscode.window.showInformationMessage("Code language not supported or defined.");
            return;
        }
        if (!(await this.approve(run, resolved.source as Source, resolved.key, resolved.executor))) {
            return;
        }
        await this.getCodeFileAndExecute(run, extname(doc.fileName), resolved.executor, true, opts.args);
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
        if (this._outputRunning) {
            vscode.window.showInformationMessage("Code is already running!");
            return;
        }
        const editor = vscode.window.activeTextEditor;
        const doc = editor ? editor.document : undefined;
        const run = this.newRun(doc, false);
        const executor = this.config(doc).get<string>("customCommand") || "";
        if (!(await this.approve(run, "customCommand", undefined, executor))) {
            return;
        }
        if (doc) {
            await this.getCodeFileAndExecute(run, extname(doc.fileName), executor, false);
        } else {
            await this.executeCommand(run, executor, false);
        }
    }

    public async runByLanguage() {
        const executorMap = this.config(this._document).get<any>("executorMap") || {};
        const languageId = await vscode.window.showQuickPick(Object.keys(executorMap), { placeHolder: "Type or select language to run" });
        if (languageId !== undefined) {
            await this.run({ languageId });
        }
    }

    public async stop(): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        const doc = editor && editor.document;
        const running = this._terminals.running();
        let slot = running.find((s) => s.mode === "shared");
        // shared mode (the default): the one "Code" terminal, whatever file is open
        if (!slot || terminalMode(this.config(doc).get("terminalMode")) !== "shared") {
            slot = this._terminals.toStop(doc && doc.uri.toString(), vscode.window.activeTerminal);
        }
        if (!slot && !this._outputRunning && running.length) {
            // neither this file nor the terminal in front is running: ask, rather than end e.g. a server by surprise
            const pick = await vscode.window.showQuickPick(running.map((s) => ({ label: s.name, slot: s })),
                { placeHolder: "Which run do you want to stop?" });
            slot = pick && pick.slot;
            if (!slot || !slot.execution) {
                return;
            }
        }
        if (slot) {
            slot.terminal.sendText("\u0003", false); // Ctrl+C in the terminal (#374: Stop did nothing in terminal mode)
            return;
        }
        this.stopRunning();
    }

    public dispose() {
        this.stopRunning();
        this.removeTmpFile();
        for (const f of this._staleTmpFiles.concat(this._terminals.tmpFiles())) {
            tryUnlink(f);
        }
        this._disposables.forEach((d) => d.dispose());
    }

    private updateRunning() {
        vscode.commands.executeCommand("setContext", `${ID}.codeRunning`, this._outputRunning || this._terminals.running().length > 0);
    }

    private setOutputRunning(running: boolean) {
        this._outputRunning = running;
        this.updateRunning();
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
        if (this._outputRunning && this._process) {
            this.setOutputRunning(false);
            const kill = require("tree-kill");
            kill(this._process.pid);
        }
    }

    /** Settings of the original's namespace; in Restricted Mode workspace values of RESTRICTED keys are ignored. */
    private config(doc: vscode.TextDocument | undefined): vscode.WorkspaceConfiguration {
        const real = doc ? vscode.workspace.getConfiguration(SECTION, doc.uri) : vscode.workspace.getConfiguration(SECTION);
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
    private async approve(run: Run, source: Source, key: string | undefined, executor: string): Promise<boolean> {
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
        if (!this.config(run.document).get<boolean>("confirmWorkspaceCommands", true)) {
            return true;
        }
        const setting = source === "defaultLanguage" ? "executorMap" : source;
        if (setting === "shebang" || setting === "none") {
            return true;
        }
        const inspected = this.config(run.document).inspect<any>(setting);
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

    private newRun(doc: vscode.TextDocument | undefined, fromExplorer: boolean): Run {
        this._document = doc;
        const cfg = this.config(doc);
        const workspaceFolder = this.getWorkspaceFolder(doc);
        let cwd = cfg.get<string>("cwd") || "";
        if (!cwd) {
            if ((cfg.get<boolean>("fileDirectoryAsCwd") || !workspaceFolder) && doc && !doc.isUntitled) {
                cwd = dirname(doc.fileName);
            } else {
                cwd = workspaceFolder || "";
            }
        }
        return { document: doc, fromExplorer, languageId: "", cwd: cwd || TmpDir, workspaceFolder, codeFile: "", isTmpFile: false };
    }

    private getWorkspaceFolder(doc: vscode.TextDocument | undefined): string | undefined {
        if (vscode.workspace.workspaceFolders) {
            if (doc) {
                const wf = vscode.workspace.getWorkspaceFolder(doc.uri);
                if (wf) {
                    return wf.uri.fsPath;
                }
            }
            return vscode.workspace.workspaceFolders[0].uri.fsPath;
        }
        return undefined;
    }

    private async getCodeFileAndExecute(run: Run, fileExtension: string, executor: string, appendFile = true, args?: string) {
        const doc = run.document!;
        const editor = vscode.window.activeTextEditor;
        const selection = editor && editor.document === doc ? editor.selection : undefined;
        const cfg = this.config(doc);
        const whole = run.fromExplorer || !selection || selection.isEmpty || cfg.get<boolean>("ignoreSelection");

        this.removeTmpFile();
        if (whole && !doc.isUntitled) {
            run.codeFile = doc.fileName;
            if (cfg.get<boolean>("saveAllFilesBeforeRun")) {
                await vscode.workspace.saveAll();
            } else if (cfg.get<boolean>("saveFileBeforeRun")) {
                await doc.save();
            }
        } else {
            let text = whole ? doc.getText() : doc.getText(selection);
            if (run.languageId === "php") {
                text = text.trim();
                if (!text.startsWith("<?php")) {
                    text = "<?php\r\n" + text;
                }
            }
            const folder = doc.isUntitled ? run.cwd : dirname(doc.fileName);
            this.createRandomFile(run, text, folder, fileExtension);
        }
        await this.executeCommand(run, executor, appendFile, args);
    }

    private createRandomFile(run: Run, content: string, folder: string, fileExtension: string) {
        let fileType = "";
        const map = this.config(run.document).get<any>("languageIdToFileExtensionMap") || {};
        if (run.languageId && map[run.languageId]) {
            fileType = map[run.languageId];
        } else if (fileExtension) {
            fileType = fileExtension;
        } else {
            fileType = "." + run.languageId;
        }
        const name = this.config(run.document).get<string>("temporaryFileName") || "temp" + Math.random().toString(36).replace(/[^a-z]+/g, "").substr(0, 10);
        // not over the temp file of a run in another terminal; the shared terminal's is already removed here
        run.codeFile = freeFile(join(folder, name + fileType), this._terminals.tmpFiles());
        run.isTmpFile = true;
        fs.writeFileSync(run.codeFile, content);
    }

    /** #338: the temp file of a selection run is removed when the run ends (terminal runs too, not left behind). */
    private removeTmpFile() {
        if (this._tmpFile) {
            this.unlinkLater(this._tmpFile);
            this._tmpFile = "";
        }
    }

    private removeSlotTmpFile(slot: TerminalSlot) {
        if (slot.tmpFile) {
            this.unlinkLater(slot.tmpFile);
            slot.tmpFile = undefined;
        }
    }

    private unlinkLater(file: string) {
        if (!tryUnlink(file)) {
            this._staleTmpFiles.push(file);
        }
    }

    private async executeCommand(run: Run, executor: string, appendFile = true, args?: string) {
        if (this.config(run.document).get<boolean>("runInTerminal")) {
            await this.executeCommandInTerminal(run, executor, appendFile, args);
        } else {
            await this.executeCommandInOutputChannel(run, executor, appendFile, args);
        }
    }

    private async command(run: Run, executor: string, appendFile: boolean, args: string | undefined, shell: Shell): Promise<string> {
        if (!run.codeFile) {
            return executor + (args ? " " + args : "");
        }
        const needsPython = executor.includes("$pythonPath");
        return buildCommand(executor, {
            codeFile: run.codeFile,
            workspaceRoot: run.workspaceFolder,
            pythonPath: needsPython ? await getPythonPath(run.document) : undefined,
        }, { appendFile, args, shell, terminalRoot: this.config(run.document).get<string>("terminalRoot") });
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
    private async waitUntilReady(t: vscode.Terminal, cfg: vscode.WorkspaceConfiguration): Promise<void> {
        const timeout = Math.max(0, cfg.get<number>("terminalReadyTimeout", 3000));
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
        const extra = cfg.get<number>("terminalStartupDelay", 0);
        if (extra > 0) {
            await new Promise((r) => setTimeout(r, extra));
        }
    }

    private async executeCommandInTerminal(run: Run, executor: string, appendFile = true, args?: string) {
        const doc = run.document;
        const cfg = this.config(doc);
        const mode = terminalMode(cfg.get("terminalMode"));
        const shared = mode === "shared";
        const file = doc ? doc.uri.toString() : "";
        let slot = this._terminals.find(mode, file);
        if (slot && slot.execution && !shared) {
            // A disposed terminal's process can outlive it for a moment, and a server restarted right away would find
            // its port in use: end the run first. If Ctrl+C is not enough, the terminal is replaced below.
            await this.interrupt(slot);
            slot = this._terminals.find(mode, file);
        }
        if (slot && (cfg.get<boolean>("restartTerminalBeforeRun") || slot.execution)) {
            // #1285, #56: a previous run still waiting for input (or the user asked for a fresh shell each time)
            this._terminals.remove(slot);
            slot.terminal.dispose();
            this.removeSlotTmpFile(slot);
            this.updateRunning();
            slot = undefined;
        }
        const isNewTerminal = !slot;
        if (!slot) {
            const name = shared ? "Code" : doc
                ? this._terminals.nameFor(file, basename(doc.fileName), doc.isUntitled ? undefined : doc.fileName)
                : this._terminals.nameFor(file, "custom command");
            slot = this._terminals.add(mode, file, name, vscode.window.createTerminal({ name }));
        }
        const t = slot.terminal;
        const id = ++slot.lastRun;
        if (shared) {
            this._tmpFile = run.isTmpFile ? run.codeFile : this._tmpFile;
        } else {
            this.removeSlotTmpFile(slot);
            slot.tmpFile = run.isTmpFile ? run.codeFile : undefined;
        }
        t.show(cfg.get<boolean>("preserveFocus"));
        if (isNewTerminal) {
            slot.ready = this.waitUntilReady(t, cfg);
        }
        if (isNewTerminal || !shared) {
            await slot.ready;
        }
        const shell = this.terminalShell(t);
        let command = await this.command(run, executor, appendFile, args, shell);
        if (cfg.get<boolean>("fileDirectoryAsCwd")) {
            let cwd = `cd "${run.cwd}"`;
            if (shell === "wsl-bash" || shell === "git-bash") {
                cwd = buildCwd(run.cwd, shell, cfg.get<string>("terminalRoot"));
            }
            command = shell === "powershell" ? `${cwd}; ${command}` : shell === "cmd" ? `cd /d "${run.cwd}" && ${command}` : `${cwd} && ${command}`;
        }
        if (cfg.get<boolean>("clearPreviousOutput") && !isNewTerminal) {
            if (!shared) {
                await this.waitUntilActive(t); // often another file's terminal was in front until now
            }
            // #832, #704, #1241: clear *this* terminal (the clear command acts on the active one)
            if (vscode.window.activeTerminal === t) {
                await vscode.commands.executeCommand("workbench.action.terminal.clear");
            } else {
                t.sendText(clearText(shell));
            }
        }
        if (!shared && (id !== slot.lastRun || !this._terminals.has(slot))) {
            return; // the same file was run again, or its terminal closed, while this run waited for the shell
        }
        const si: any = (t as any).shellIntegration;
        if (si && cfg.get<boolean>("useShellIntegration", true)) {
            slot.execution = si.executeCommand(command);
            this.updateRunning();
        } else {
            t.sendText(command);
        }
    }

    /** Ctrl+C, then waits for the end of the run, 2 s at most. */
    private async interrupt(slot: TerminalSlot): Promise<void> {
        const execution = slot.execution;
        slot.terminal.sendText("\u0003", false);
        for (let i = 0; i < 40 && slot.execution === execution; i++) {
            await new Promise((r) => setTimeout(r, 50));
        }
    }

    /** show() reaches window.activeTerminal a moment later. */
    private async waitUntilActive(t: vscode.Terminal): Promise<void> {
        for (let i = 0; i < 20 && vscode.window.activeTerminal !== t; i++) {
            await new Promise((r) => setTimeout(r, 25));
        }
    }

    private async executeCommandInOutputChannel(run: Run, executor: string, appendFile = true, args?: string) {
        this.setOutputRunning(true);
        const cfg = this.config(run.document);
        if (cfg.get<boolean>("clearPreviousOutput")) {
            this._outputChannel.clear();
        }
        const showExecutionMessage = cfg.get<boolean>("showExecutionMessage");
        this._outputChannel.show(cfg.get<boolean>("preserveFocus"));
        const spawn = require("child_process").spawn;
        const shell: Shell = os.platform() === "win32" ? "cmd" : "posix";
        const command = await this.command(run, executor, appendFile, args, shell);
        if (showExecutionMessage) {
            this._outputChannel.appendLine("[Running] " + command);
        }
        const startTime = Date.now();
        try {
            this._process = spawn(command, [], { cwd: run.cwd, shell: true });
        } catch (e) {
            this.setOutputRunning(false);
            this._outputChannel.appendLine(String(e));
            return;
        }
        this._process.stdout.on("data", (data: Buffer) => this._outputChannel.append(data.toString()));
        this._process.stderr.on("data", (data: Buffer) => this._outputChannel.append(data.toString()));
        this._process.on("error", (e: Error) => this._outputChannel.appendLine(String(e)));
        this._process.on("close", (code: number) => {
            this.setOutputRunning(false);
            const elapsed = (Date.now() - startTime) / 1000;
            this._outputChannel.appendLine("");
            if (showExecutionMessage) {
                this._outputChannel.appendLine("[Done] exited with code=" + code + " in " + elapsed + " seconds");
                this._outputChannel.appendLine("");
            }
            if (run.isTmpFile) {
                tryUnlink(run.codeFile);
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
