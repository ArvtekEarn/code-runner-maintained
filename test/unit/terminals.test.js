// code-runner.terminalMode (#1): which terminal a run gets, its name, and what Stop ends. Pure logic, no vscode.
const test = require("node:test");
const assert = require("node:assert/strict");
const { TerminalPool, terminalMode, freeFile } = require("../../out-test/terminals.js");

test("terminalMode: anything unknown is the shared terminal", () => {
    assert.deepEqual(["shared", "perFile", "new", undefined, "perfile", 3].map(terminalMode),
        ["shared", "perFile", "new", "shared", "shared", "shared"]);
});

test("find: shared for every file, perFile by file, new never", () => {
    const p = new TerminalPool();
    const s = p.add("shared", "file:///a.py", "Code", "T0");
    assert.equal(p.find("perFile", "file:///a.py"), undefined);
    const a = p.add("perFile", "file:///a.py", "Code: a.py", "T1");
    p.add("new", "file:///a.py", "Code: a.py (2)", "T2");
    assert.equal(p.find("shared", "file:///b.py"), s);
    assert.equal(p.find("perFile", "file:///a.py"), a);
    assert.equal(p.find("perFile", "file:///b.py"), undefined);
    assert.equal(p.find("new", "file:///a.py"), undefined);
});

test("names: same file name in other folders, same file again, untitled, Windows paths", () => {
    const p = new TerminalPool();
    const open = (path, label = path.split(/[\\/]/).pop()) => {
        const name = p.nameFor(path, label, path);
        p.add("new", path, name, {});
        return name;
    };
    assert.equal(open("/w/api/server.py"), "Code: server.py");
    assert.equal(open("/w/web/server.py"), "Code: web/server.py");
    assert.equal(open("/x/web/server.py"), "Code: x/web/server.py");
    assert.equal(open("/w/web/server.py"), "Code: web/server.py (2)");
    assert.equal(open("/w/api/server.py"), "Code: server.py (2)");
    assert.equal(open("C:\\p\\web\\server.py"), "Code: p/web/server.py");
    assert.equal(p.nameFor("untitled:Untitled-1", "Untitled-1"), "Code: Untitled-1");
});

test("a closed terminal's name is free again", () => {
    const p = new TerminalPool();
    const a = p.add("perFile", "/a/x.py", p.nameFor("/a/x.py", "x.py", "/a/x.py"), "A");
    p.remove(a);
    assert.equal(p.nameFor("/b/x.py", "x.py", "/b/x.py"), "Code: x.py");
});

test("toStop: the active file's run, then the terminal in front, else ask", () => {
    const p = new TerminalPool();
    const server = p.add("perFile", "server", "s", "TS");
    const client = p.add("perFile", "client", "c", "TC");
    server.execution = {};
    client.execution = {};
    assert.equal(p.toStop("server", "TC"), server, "the file in the editor wins over the terminal in front");
    assert.equal(p.toStop("readme", "TC"), client);
    client.execution = undefined;
    assert.equal(p.toStop("client", "TC"), undefined, "a finished client must not end the server");
    const c1 = p.add("new", "client", "c1", "T1");
    const c2 = p.add("new", "client", "c2", "T2");
    c1.execution = {};
    c2.execution = {};
    assert.equal(p.toStop("client", "T1"), c1, "several runs of the file: the one in front");
    assert.equal(p.toStop("client", "TS"), c2, "else the latest");
});

test("freeFile: another name while a temp file is in use", () => {
    assert.equal(freeFile("/a.b/t.py", []), "/a.b/t.py");
    assert.equal(freeFile("/a.b/t.py", ["/a.b/t.py", "/a.b/t-2.py"]), "/a.b/t-3.py");
    assert.equal(freeFile("/a.b/t", ["/a.b/t"]), "/a.b/t-2");
});
