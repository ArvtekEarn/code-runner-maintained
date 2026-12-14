// Runs the built commands in a real shell (bash), in a folder and file names with spaces (#248), and shows that
// upstream 0.12.2's command fails on the same files.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const C = require("../../out-test/command.js");
const UP = require("./upstream.js");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cr test "));
const run = (cmd) => spawnSync(cmd, { shell: "/bin/bash", cwd: dir, encoding: "utf8" });
// a "compile then run the built program" executor, like the C/C++/Rust defaults, without needing gcc
const BUILD = "cd $dir && cp $fileName $fileNameWithoutExt && chmod +x $fileNameWithoutExt && $dir$fileNameWithoutExt";

test("build-and-run executor works on 'hello world.sh' in 'cr test …/'", () => {
    const f = path.join(dir, "hello world.sh");
    fs.writeFileSync(f, '#!/bin/bash\necho "hi $1"\n');
    const r = run(C.buildCommand(BUILD, { codeFile: f }, { args: "there" }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "hi there");
    const up = run(UP.finalCommand(BUILD, f, undefined, "python"));
    assert.notEqual(up.status, 0, "upstream command was expected to fail on a name with spaces");
});

test("python and node with arguments", () => {
    const py = path.join(dir, "a b.py");
    fs.writeFileSync(py, "import sys; print('py', *sys.argv[1:])\n");
    const r = run(C.buildCommand("$pythonPath -u $fullFileName", { codeFile: py, pythonPath: "python3" }, { args: "1 2" }));
    assert.equal(r.stdout.trim(), "py 1 2", r.stderr);
    const js = path.join(dir, "x y.js");
    fs.writeFileSync(js, "console.log('js', process.argv.slice(2).join(','))\n");
    assert.equal(run(C.buildCommand("node", { codeFile: js }, { args: "a b" })).stdout.trim(), "js a,b");
});

test("interpreter path with spaces (venv in a folder with spaces)", () => {
    const venv = path.join(dir, "my env", "bin");
    fs.mkdirSync(venv, { recursive: true });
    const fake = path.join(venv, "python");
    fs.writeFileSync(fake, '#!/bin/bash\necho "venv python $*"\n');
    fs.chmodSync(fake, 0o755);
    const r = run(C.buildCommand("$pythonPath -u $fullFileName", { codeFile: "/p/a.py", pythonPath: C.quoteIfNeeded(fake) }));
    assert.equal(r.stdout.trim(), "venv python -u /p/a.py", r.stderr);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
