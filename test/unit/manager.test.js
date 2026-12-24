// CM_JS: another build of codeManager.js to test (e.g. an older version).
// The real CodeManager against a small fake of the vscode API: terminal modes with and without shell integration.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cr-mgr-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

let settings, terminals, ended, integrationListeners, closed, pick, picks, context, integration, readyDelay, log, endsOnCtrlC;
const uri = (p, scheme = "file") => ({ fsPath: p, path: p, scheme, toString: () => `${scheme}:${p}` });

class Terminal {
    constructor(opts) {
        Object.assign(this, { name: opts.name, creationOptions: opts, sent: [], ran: [], disposed: false, state: { shell: "bash" } });
        this.processId = Promise.resolve(1);
        if (integration) {
            setTimeout(() => {
                this.shellIntegration = { executeCommand: (c) => { const e = { c }; this.ran.push(c); this.last = e; return e; } };
                integrationListeners.slice().forEach((f) => f({ terminal: this }));
            }, readyDelay);
        }
        terminals.push(this);
    }
    show(preserveFocus) { this.preserveFocus = preserveFocus; setTimeout(() => { vscode.window.activeTerminal = this; }, 5); }
    sendText(text, newLine = true) {
        this.sent.push(newLine ? text + "\n" : text);
        if (text === "\u0003" && endsOnCtrlC) { setTimeout(() => this.end(), 5); }
    }
    dispose() { this.disposed = true; setTimeout(() => closed.forEach((f) => f(this)), 5); }
    end() { ended.forEach((f) => f({ execution: this.last })); }
}
const event = (list) => (f) => { list().push(f); return { dispose: () => list().splice(list().indexOf(f), 1) }; };
const vscode = {
    env: { shell: "/bin/bash" },
    extensions: { getExtension: () => undefined },
    window: {
        createOutputChannel: () => ({ clear() {}, show() {}, append() {}, appendLine() {} }),
        createTerminal: (o) => new Terminal(o),
        onDidEndTerminalShellExecution: event(() => ended),
        onDidChangeTerminalShellIntegration: event(() => integrationListeners),
        showInformationMessage: async (m) => { log.push(m); },
        showQuickPick: async (items) => { picks.push(items.map((i) => i.label || i)); return pick(items); },
    },
    workspace: {
        isTrusted: true, workspaceFolders: [{ uri: uri(dir) }], getWorkspaceFolder: () => ({ uri: uri(dir) }),
        getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d), inspect: () => undefined }),
        openTextDocument: async (u) => doc(u.fsPath),
    },
    commands: { executeCommand: async (c, k, v) => { if (c === "setContext") { context[k] = v; } else { log.push(c + "@" + vscode.window.activeTerminal.name); } } },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === "vscode" ? vscode : load(id, ...rest));
const { CodeManager } = require(process.env.CM_JS || "../../out-test/codeManager.js");

const doc = (p, untitled) => ({
    uri: uri(p, untitled ? "untitled" : "file"), fileName: p, isUntitled: !!untitled, languageId: "shellscript",
    lineCount: 1, lineAt: () => ({ text: "x" }), getText: () => "echo x", save: async () => true,
});
const open = (d, selected) => { vscode.window.activeTextEditor = { document: d, selection: { isEmpty: !selected } }; };
const f = (n) => doc(path.join(dir, n));
const running = () => context["code-runner-maintained.codeRunning"];
const names = () => terminals.map((t) => t.name);
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function setup(over = {}, si = true) {
    settings = { runInTerminal: true, executorMap: { shellscript: "bash" }, preserveFocus: true, terminalReadyTimeout: 60,
        temporaryFileName: "tempCodeRunnerFile", ...over };
    terminals = []; ended = []; integrationListeners = []; closed = []; picks = []; context = {}; log = [];
    pick = (items) => items[0]; integration = si; readyDelay = 1; endsOnCtrlC = false;
    vscode.window.activeTerminal = undefined;
    const m = new CodeManager({ workspaceState: { get: (_k, d) => d, update: async () => undefined } });
    closed.push((t) => m.onDidCloseTerminal(t));
    return m;
}
const run = async (m, d, opts) => { open(d); await m.run(opts); };

test("default (no terminalMode): one 'Code' terminal, a run still going is restarted", async () => {
    const m = setup();
    await run(m, f("server.sh"));
    await run(m, f("client.sh"));
    assert.deepEqual(names(), ["Code", "Code"]);
    assert.deepEqual(terminals.map((t) => t.disposed), [true, false]);
    terminals[1].end();
    assert.equal(running(), false);
    await run(m, f("server.sh"));
    assert.equal(terminals.length, 2);
    assert.equal(terminals[1].ran.length, 2);
});

test("default: Stop ends the shared run whatever file is open, without asking", async () => {
    const m = setup();
    await run(m, f("server.sh"));
    open(f("other.sh"));
    vscode.window.activeTerminal = undefined;
    await m.stop();
    assert.deepEqual(terminals[0].sent, ["\u0003"]);
    assert.deepEqual(picks, []);
});

test("perFile: another file runs beside it, the same file restarts only its own terminal", async () => {
    const m = setup({ terminalMode: "perFile" });
    await run(m, f("server.sh"));
    await run(m, f("client.sh"));
    assert.deepEqual(names(), ["Code: server.sh", "Code: client.sh"]);
    assert.ok(terminals.every((t) => !t.disposed && t.ran.length === 1 && !t.sent.length));
    terminals[1].end();
    assert.equal(running(), true, "the server still runs");
    await run(m, f("client.sh"));
    assert.equal(terminals.length, 2, "client's terminal reused");
    endsOnCtrlC = true;
    await run(m, f("server.sh"));
    assert.deepEqual(terminals[0].sent, ["\u0003"], "the old run is ended first (a server frees its port)");
    assert.deepEqual([terminals.length, terminals[0].disposed, terminals[0].ran.length], [2, false, 2]);
    assert.equal(running(), true);
});

test("perFile: a run that ignores Ctrl+C gets its terminal replaced, others are left alone", async () => {
    const m = setup({ terminalMode: "perFile" });
    await run(m, f("server.sh"));
    await run(m, f("client.sh"));
    await run(m, f("server.sh"));
    await tick();
    assert.deepEqual(names(), ["Code: server.sh", "Code: client.sh", "Code: server.sh"]);
    assert.deepEqual(terminals.map((t) => t.disposed), [true, false, false]);
    assert.equal(running(), true, "the old terminal's close event doesn't touch the new run");
});

test("perFile without shell integration: the command goes to the file's own terminal", async () => {
    for (const [over, si] of [[{}, false], [{ useShellIntegration: false }, true]]) {
        const m = setup({ terminalMode: "perFile", ...over }, si);
        await run(m, f("server.sh"));
        await run(m, f("client.sh"));
        await run(m, f("client.sh"));
        assert.deepEqual(names(), ["Code: server.sh", "Code: client.sh"]);
        assert.deepEqual(terminals.map((t) => t.sent.length), [1, 2]);
        assert.match(terminals[0].sent[0], /server\.sh"?\n$/);
        assert.match(terminals[1].sent[1], /client\.sh"?\n$/);
    }
});

test("perFile: restartTerminalBeforeRun restarts only that file's terminal", async () => {
    const m = setup({ terminalMode: "perFile", restartTerminalBeforeRun: true }, false);
    await run(m, f("server.sh"));
    await run(m, f("client.sh"));
    await run(m, f("client.sh"));
    assert.deepEqual(terminals.map((t) => t.disposed), [false, true, false]);
});

test("perFile: a second file run while the first terminal still starts gets its own command", async () => {
    const m = setup({ terminalMode: "perFile" });
    readyDelay = 40;
    const a = run(m, f("server.sh"));
    await tick(5);
    await Promise.all([a, run(m, f("client.sh"))]);
    assert.match(terminals[0].ran.join(), /server\.sh"?$/);
    assert.match(terminals[1].ran.join(), /client\.sh"?$/);
});

test("perFile: Run pressed twice while the terminal starts runs once", async () => {
    const m = setup({ terminalMode: "perFile" });
    readyDelay = 40;
    const a = run(m, f("server.sh"));
    await tick(5);
    await Promise.all([a, run(m, f("server.sh"))]);
    assert.equal(terminals.length, 1);
    assert.equal(terminals[0].ran.length, 1);
});

test("perFile: Stop ends the open file's run; asks when neither it nor the front terminal runs", async () => {
    const m = setup({ terminalMode: "perFile" });
    await run(m, f("server.sh"));
    await run(m, f("client.sh"));
    open(f("server.sh"));
    await m.stop();
    assert.deepEqual(terminals.map((t) => t.sent), [["\u0003"], []]);
    terminals[1].end();
    open(f("client.sh"));
    await tick();
    pick = () => undefined;
    await m.stop();
    assert.deepEqual(picks, [["Code: server.sh"]]);
    assert.deepEqual(terminals[0].sent, ["\u0003"], "nothing stopped when the list is dismissed");
    pick = (items) => items[0];
    await m.stop();
    assert.equal(terminals[0].sent.length, 2);
});

test("perFile: a terminal closed by hand is forgotten", async () => {
    const m = setup({ terminalMode: "perFile" });
    await run(m, f("server.sh"));
    terminals[0].dispose();
    await tick();
    assert.equal(running(), false);
    await run(m, f("server.sh"));
    assert.equal(terminals.length, 2);
    assert.equal(terminals[1].ran.length, 1);
});

test("perFile: same file name in two folders, untitled files", async () => {
    const m = setup({ terminalMode: "perFile" });
    fs.mkdirSync(path.join(dir, "b"), { recursive: true });
    await run(m, f("app.sh"));
    await run(m, f("b/app.sh"));
    await run(m, doc("Untitled-1", true));
    await run(m, doc("Untitled-2", true));
    assert.deepEqual(names(), ["Code: app.sh", "Code: b/app.sh", "Code: Untitled-1", "Code: Untitled-2"]);
    const tmp = terminals.slice(2).map((t) => t.ran[0].split(" ").pop().replace(/"/g, ""));
    assert.notEqual(tmp[0], tmp[1], "two untitled runs don't share a temp file");
    assert.ok(tmp.every((x) => fs.existsSync(x)));
    terminals[3].end();
    assert.deepEqual(tmp.map((x) => fs.existsSync(x)), [true, false], "only the ended run's temp file is removed");
    m.dispose();
    assert.ok(!fs.existsSync(tmp[0]));
});

test("perFile: run by language and custom command use the file's terminal; custom command without a file", async () => {
    const m = setup({ terminalMode: "perFile", customCommand: "echo Hello" });
    await run(m, f("a.sh"));
    terminals[0].end();
    await m.runByLanguage();
    terminals[0].end();
    await m.runCustomCommand();
    assert.equal(terminals.length, 1);
    assert.equal(terminals[0].ran.length, 3);
    assert.equal(terminals[0].ran[2], "echo Hello");
    vscode.window.activeTextEditor = undefined;
    await m.runCustomCommand();
    assert.deepEqual(names(), ["Code: a.sh", "Code: custom command"]);
});

test("perFile: clearPreviousOutput clears that file's terminal, preserveFocus is passed on", async () => {
    const m = setup({ terminalMode: "perFile", clearPreviousOutput: true, preserveFocus: false });
    await run(m, f("a.sh"));
    await run(m, f("b.sh"));
    terminals[0].end();
    await tick();
    log = [];
    await run(m, f("a.sh"));
    assert.deepEqual(log, ["workbench.action.terminal.clear@Code: a.sh"]);
    assert.deepEqual(terminals.map((t) => t.sent), [[], []]);
    assert.equal(terminals[0].preserveFocus, false);
});

test("new: every run gets a terminal, earlier ones keep running; Stop ends the one in front", async () => {
    const m = setup({ terminalMode: "new" });
    for (let i = 0; i < 3; i++) {
        await run(m, f("client.sh"));
    }
    assert.deepEqual(names(), ["Code: client.sh", "Code: client.sh (2)", "Code: client.sh (3)"]);
    assert.ok(terminals.every((t) => !t.disposed && t.ran.length === 1));
    vscode.window.activeTerminal = terminals[1];
    await tick();
    vscode.window.activeTerminal = terminals[1];
    await m.stop();
    assert.deepEqual(terminals.map((t) => t.sent.length), [0, 1, 0]);
});
