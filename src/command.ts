"use strict";
// Pure command building: no `vscode` import, so it is unit-tested with plain Node (test/unit).

export type Shell = "posix" | "cmd" | "powershell" | "wsl-bash" | "git-bash";

export interface FileInfo {
    /** Full path of the file to run (the temp file when running a selection). */
    codeFile: string;
    /** Folder opened in VS Code; undefined when none. */
    workspaceRoot?: string;
    /** Python interpreter, ready for the shell (already quoted if needed). */
    pythonPath?: string;
}

export interface BuildOptions {
    /** Append the file name when the executor has no placeholder (false for the custom command). */
    appendFile?: boolean;
    /** Program arguments ("Run Code with Arguments..."): replace `$args`, else appended at the end. */
    args?: string;
    /** Shell the command is sent to (terminal mode). Output-panel mode uses the platform shell. */
    shell?: Shell;
    /** For git-bash / bash.exe on Windows: prefix replacing "C:\" (code-runner.terminalRoot). */
    terminalRoot?: string;
}

const PLACEHOLDER = /\$(workspaceRoot|fileNameWithoutExt|fullFileName|fileName|driveLetter|dirWithoutTrailingSlash|dir|pythonPath|args)\b/;

/** Splits a path into dir (with trailing separator), base name, name without extension. */
export function splitPath(file: string) {
    const m = file.match(/^(.*[\/\\])?([^\/\\]*)$/);
    const dir = (m && m[1]) || "";
    const base = (m && m[2]) || file;
    const dot = base.lastIndexOf(".");
    const noExt = dot > 0 ? base.slice(0, dot) : base;
    const drive = file.match(/^([A-Za-z]:)/);
    return { dir, base, noExt, drive: drive ? drive[1] : "$driveLetter" };
}

/** Always quotes (upstream behaviour for $dir / $fullFileName). */
export function quote(s: string): string {
    return '"' + s + '"';
}

/** Quotes only when the shell would split or expand the value (#248: file names with spaces). */
export function quoteIfNeeded(s: string): string {
    return /[\s&()\[\]{}^=;!'+,`~$#%|<>]/.test(s) ? quote(s) : s;
}

/**
 * Replaces the placeholders of an executor (code-runner.executorMap syntax) and returns the full command.
 * Same results as upstream 0.12.2 for paths without spaces, plus:
 * - `$fileName`, `$fileNameWithoutExt` are quoted when they contain spaces or shell characters (#248);
 * - `$dir$fileNameWithoutExt` becomes one quoted path, so the built program runs in bash, cmd and PowerShell;
 * - `$args` and appended arguments (#553, #1125);
 * - PowerShell: `&&` chains and quoted programs (`& "C:\Program Files\..."`) work (#491).
 */
export function buildCommand(executor: string, info: FileInfo, opts: BuildOptions = {}): string {
    const appendFile = opts.appendFile !== false;
    const hasPlaceholder = PLACEHOLDER.test(executor);
    let cmd = executor;
    if (!hasPlaceholder && appendFile) {
        cmd += " $fullFileName";
    }
    if (opts.args && opts.args.trim()) {
        cmd = /\$args\b/.test(cmd) ? cmd : cmd + " $args";
    }
    const shell = opts.shell || "posix";
    const { dir, base, noExt, drive } = splitPath(info.codeFile);
    const dirNoSlash = dir.replace(/[\/\\]$/, "");
    const root = info.workspaceRoot || dir;
    const values: { [k: string]: string } = {
        workspaceRoot: root,
        fullFileName: quote(info.codeFile),
        fileName: quoteIfNeeded(base),
        fileNameWithoutExt: quoteIfNeeded(noExt),
        driveLetter: drive,
        dirWithoutTrailingSlash: quote(dirNoSlash),
        dir: quote(dir),
        pythonPath: info.pythonPath || "python",
        args: (opts.args || "").trim(),
    };
    // the built program, as one path: "dir/name" (upstream produced "dir/"name, which cmd and PowerShell can't run)
    cmd = cmd.replace(/\$dir\$fileNameWithoutExt\b/g, () => "\u0000PROG\u0000");
    cmd = cmd.replace(new RegExp(PLACEHOLDER.source, "g"), (_m, name: string) => values[name]);
    cmd = cmd.replace(/\u0000PROG\u0000/g, () => quote(dir + noExt));
    if (shell === "powershell") {
        cmd = toPowerShell(cmd);
    } else if (shell === "wsl-bash" || shell === "git-bash") {
        cmd = toBashPaths(cmd, shell, opts.terminalRoot);
    }
    return cmd;
}

/**
 * Windows PowerShell 5 has no `&&` and can't call a quoted program without `&`.
 * "a && b && c" -> "a; if ($?) { b }; if ($?) { c }" (c runs only if b ran and succeeded), and a segment that starts
 * with a quote gets the call operator.
 */
export function toPowerShell(cmd: string): string {
    const segs = splitOutsideQuotes(cmd, "&&").map((s) => s.trim()).map((s) => (s.startsWith('"') ? "& " + s : s));
    if (segs.length === 1) {
        return segs[0];
    }
    let out = segs[0];
    for (let i = 1; i < segs.length; i++) {
        out += "; if ($?) { " + segs[i] + " }";
    }
    return out;
}

/** Splits on a separator that is not inside double quotes. */
export function splitOutsideQuotes(s: string, sep: string): string[] {
    const out: string[] = [];
    let cur = "";
    let inQ = false;
    for (let i = 0; i < s.length; i++) {
        if (s[i] === '"') {
            inQ = !inQ;
        }
        if (!inQ && s.startsWith(sep, i)) {
            out.push(cur);
            cur = "";
            i += sep.length - 1;
            continue;
        }
        cur += s[i];
    }
    out.push(cur);
    return out;
}

/** C:\a\b -> /mnt/c/a/b (WSL bash) or <terminalRoot>c/a/b (Git Bash, e.g. terminalRoot "/"). */
export function toBashPaths(cmd: string, shell: Shell, terminalRoot?: string): string {
    const prefix = terminalRoot ? terminalRoot : shell === "wsl-bash" ? "/mnt/" : "/";
    return cmd.replace(/([A-Za-z]):\\/g, (_m, d: string) => `${prefix}${d.toLowerCase()}/`).replace(/\\/g, "/");
}

/** Detects the shell from the terminal's shell path / profile name. */
export function detectShell(platform: string, shellPath: string | undefined, profileName?: string): Shell {
    const s = (shellPath || "").toLowerCase();
    const p = (profileName || "").toLowerCase();
    if (platform !== "win32") {
        return s.includes("pwsh") || p.includes("powershell") ? "powershell" : "posix";
    }
    if (p.includes("powershell") || s.includes("powershell") || s.includes("pwsh")) {
        return "powershell";
    }
    if (p.includes("git bash") || (s.includes("git") && s.includes("bash"))) {
        return "git-bash";
    }
    if (p.includes("wsl") || p.includes("ubuntu") || s.includes("wsl") || (s.includes("bash") && s.includes("windows"))) {
        return "wsl-bash";
    }
    if (p.includes("command prompt") || s.endsWith("cmd.exe") || s === "cmd") {
        return "cmd";
    }
    return s ? "cmd" : "powershell"; // VS Code's default on Windows is PowerShell
}

export interface ExecutorConfig {
    executorMap: { [languageId: string]: string | null };
    executorMapByGlob?: { [glob: string]: string | null };
    executorMapByFileExtension?: { [ext: string]: string | null };
    defaultLanguage?: string;
    respectShebang?: boolean;
}

export interface Resolved {
    executor: string | null;
    /** Language id used (or the file extension when matched by extension). */
    languageId: string;
    /** Which setting the executor came from. */
    source: "shebang" | "executorMapByGlob" | "executorMap" | "executorMapByFileExtension" | "defaultLanguage" | "none";
    key?: string;
}

/** Same order as upstream: shebang, glob, language id, file extension, default language. */
export function resolveExecutor(cfg: ExecutorConfig, languageId: string, explicitLanguage: boolean, fileName: string,
    firstLine: string, isMatch: (base: string, glob: string) => boolean): Resolved {
    if (!explicitLanguage && cfg.respectShebang && /^#!(?!\[)/.test(firstLine)) {
        return { executor: firstLine.slice(2).trim(), languageId, source: "shebang" };
    }
    const { base } = splitPath(fileName);
    const dot = base.lastIndexOf(".");
    const ext = dot >= 0 ? base.slice(dot) : "";
    if (!explicitLanguage && cfg.executorMapByGlob) {
        for (const glob of Object.keys(cfg.executorMapByGlob)) {
            if (cfg.executorMapByGlob[glob] != null && isMatch(base, glob)) {
                return { executor: cfg.executorMapByGlob[glob], languageId, source: "executorMapByGlob", key: glob };
            }
        }
    }
    if (cfg.executorMap[languageId] != null) {
        return { executor: cfg.executorMap[languageId], languageId, source: "executorMap", key: languageId };
    }
    if (ext && cfg.executorMapByFileExtension && cfg.executorMapByFileExtension[ext] != null) {
        return { executor: cfg.executorMapByFileExtension[ext], languageId: ext, source: "executorMapByFileExtension", key: ext };
    }
    const def = cfg.defaultLanguage;
    if (def && cfg.executorMap[def] != null) {
        return { executor: cfg.executorMap[def], languageId: def, source: "defaultLanguage", key: def };
    }
    return { executor: null, languageId, source: "none" };
}

/** Text to clear a terminal when the clear command can't target it. */
export function clearText(shell: Shell): string {
    return shell === "cmd" ? "cls" : shell === "powershell" ? "Clear-Host" : "clear";
}
