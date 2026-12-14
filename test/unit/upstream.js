// Upstream 0.12.2's getFinalCommandToRunCodeFile (src/codeManager.ts), copied verbatim minus `this`, for comparison.
function finalCommand(executor, codeFile, workspaceFolder, pythonPath, appendFile = true) {
    let cmd = executor;
    const q = (f) => '"' + f + '"';
    const m = (re) => { const r = codeFile.match(re); return r ? r[1] : null; };
    const codeFileDir = m(/(.*[\/\\]).*/) || codeFile;
    const placeholders = [
        { regex: /\$workspaceRoot/g, replaceValue: workspaceFolder ? workspaceFolder : codeFileDir },
        { regex: /\$fileNameWithoutExt/g, replaceValue: m(/.*[\/\\](.*(?=\..*))/) || codeFile },
        { regex: /\$fullFileName/g, replaceValue: q(codeFile) },
        { regex: /\$fileName/g, replaceValue: m(/.*[\/\\](.*)/) || codeFile },
        { regex: /\$driveLetter/g, replaceValue: m(/^([A-Za-z]:).*/) || "$driveLetter" },
        { regex: /\$dirWithoutTrailingSlash/g, replaceValue: q(codeFileDir.replace(/[\/\\]$/, "")) },
        { regex: /\$dir/g, replaceValue: q(codeFileDir) },
        { regex: /\$pythonPath/g, replaceValue: pythonPath },
    ];
    placeholders.forEach((p) => { cmd = cmd.replace(p.regex, p.replaceValue); });
    return (cmd !== executor ? cmd : executor + (appendFile ? " " + q(codeFile) : ""));
}
module.exports = { finalCommand };
