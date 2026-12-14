"use strict";
// CVE-2025-65715: a repository's .vscode/settings.json can set code-runner.executorMap (or customCommand, a glob map...)
// to any shell command, which then runs the moment the user presses Run. Pure helpers (unit-tested); the prompt
// itself is in codeManager.ts.

export interface Inspected<T> {
    defaultValue?: T;
    globalValue?: T;
    workspaceValue?: T;
    workspaceFolderValue?: T;
}

export type Source = "executorMap" | "executorMapByGlob" | "executorMapByFileExtension" | "defaultLanguage" | "customCommand"
    | "shebang" | "none";

/**
 * True when the command that will run was written by the workspace (workspace or folder settings), not by the user's
 * own settings or the extension's defaults. For a map, only the entry used counts.
 */
export function fromWorkspace(source: Source, key: string | undefined, inspected: Inspected<any> | undefined,
    executor: string): boolean {
    if (!inspected || source === "shebang" || source === "none") {
        return false;
    }
    const pick = (v: any) => (source === "customCommand" ? v : v && key !== undefined ? v[key] : undefined);
    // a workspace that repeats the user's own or the default command is not asking for anything new
    if (executor === pick(inspected.globalValue) || executor === pick(inspected.defaultValue)) {
        return false;
    }
    for (const v of [inspected.workspaceFolderValue, inspected.workspaceValue]) {
        const e = pick(v);
        if (e != null && e === executor) {
            return true;
        }
    }
    return false;
}

/** Stable key under which "allowed for this workspace" is remembered (the exact command text). */
export function approvalKey(source: Source, key: string | undefined, executor: string): string {
    return `${source}:${key || ""}:${executor}`;
}
