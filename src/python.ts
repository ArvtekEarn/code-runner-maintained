"use strict";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { quoteIfNeeded } from "./command";

/** Finds an executable on PATH (no `which` dependency). */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform): string | undefined {
    const exts = platform === "win32" ? (env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
    for (const dir of (env.PATH || env.Path || "").split(path.delimiter)) {
        if (!dir) {
            continue;
        }
        for (const ext of exts) {
            const p = path.join(dir, name + ext);
            try {
                if (fs.statSync(p).isFile()) {
                    return p;
                }
            } catch {
                // not here
            }
        }
    }
    return undefined;
}

/** "python" when it exists, else "python3" (macOS and most Linux distributions ship only python3). */
export function defaultPython(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
    if (platform === "win32") {
        return "python";
    }
    return onPath("python", env, platform) || !onPath("python3", env, platform) ? "python" : "python3";
}

/**
 * The interpreter selected in the Python extension (its venv/conda/pipenv one, #395, #1252), through the current
 * environments API, then the older settings API, then a sensible default.
 */
export async function getPythonPath(document?: vscode.TextDocument): Promise<string> {
    try {
        const ext = vscode.extensions.getExtension<any>("ms-python.python");
        if (ext) {
            const api = ext.isActive ? ext.exports : await ext.activate();
            const envs = api && api.environments;
            if (envs && envs.getActiveEnvironmentPath) {
                const active = envs.getActiveEnvironmentPath(document && document.uri);
                const resolved = active && envs.resolveEnvironment ? await envs.resolveEnvironment(active) : undefined;
                const exe = resolved && resolved.executable && resolved.executable.uri && resolved.executable.uri.fsPath;
                if (exe) {
                    return quoteIfNeeded(exe);
                }
                if (active && active.path && active.path !== "python") {
                    return quoteIfNeeded(active.path);
                }
            }
            const settings = api && api.settings;
            if (settings) {
                const details = settings.getExecutionDetails ? settings.getExecutionDetails(document && document.uri) : undefined;
                const cmd = details ? details.execCommand : settings.getExecutionCommand && settings.getExecutionCommand(document && document.uri);
                if (cmd && cmd.length) {
                    return cmd.map(quoteIfNeeded).join(" ");
                }
            }
        }
    } catch {
        // fall through
    }
    return defaultPython();
}
