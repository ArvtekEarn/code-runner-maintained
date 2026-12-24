"use strict";
import { posix, win32 } from "path";

/** code-runner.terminalMode: which terminal a run goes to (runInTerminal). No vscode import: unit tested as is. */
export type TerminalMode = "shared" | "perFile" | "new";

export function terminalMode(value: unknown): TerminalMode {
    return value === "perFile" || value === "new" ? value : "shared";
}

/** One terminal opened by this extension. */
export interface Slot<T, E> {
    mode: TerminalMode;
    /** URI of the file it was opened for; "" for a custom command without a file. Not used in shared mode. */
    file: string;
    name: string;
    terminal: T;
    /** The run in progress, known through shell integration only. */
    execution?: E;
    /** Settles when a new terminal's shell is ready. */
    ready?: Promise<void>;
    /** Last run asked for in this terminal: an older one that was still waiting for the shell is dropped. */
    lastRun: number;
    /** Temp file of a selection or untitled run in this terminal. */
    tmpFile?: string;
}

export class TerminalPool<T, E> {
    private _slots: Array<Slot<T, E>> = [];

    /** The terminal to reuse for a run, if any. "new" never reuses one. */
    public find(mode: TerminalMode, file: string): Slot<T, E> | undefined {
        return mode === "new" ? undefined : this._slots.find((s) => s.mode === mode && (mode === "shared" || s.file === file));
    }

    public add(mode: TerminalMode, file: string, name: string, terminal: T): Slot<T, E> {
        const slot: Slot<T, E> = { mode, file: mode === "shared" ? "" : file, name, terminal, lastRun: 0 };
        this._slots.push(slot);
        return slot;
    }

    public has(slot: Slot<T, E>): boolean {
        return this._slots.includes(slot);
    }

    public remove(slot: Slot<T, E>): void {
        this._slots = this._slots.filter((s) => s !== slot);
    }

    public byTerminal(terminal: T): Slot<T, E> | undefined {
        return this._slots.find((s) => s.terminal === terminal);
    }

    public byExecution(execution: E): Slot<T, E> | undefined {
        return this._slots.find((s) => s.execution !== undefined && s.execution === execution);
    }

    public running(): Array<Slot<T, E>> {
        return this._slots.filter((s) => s.execution !== undefined);
    }

    /**
     * Name of a new terminal: "Code: server.py"; with as many parent folders as needed when another file's terminal
     * has that name ("Code: api/server.py"); numbered when the same file has one ("Code: client.py (2)").
     */
    public nameFor(file: string, label: string, path?: string): string {
        const names = [`Code: ${label}`];
        if (path) {
            const p = path.includes("\\") ? win32 : posix;
            let name = label;
            for (const dir of p.dirname(path).split(p.sep).filter(Boolean).reverse()) {
                name = `${dir}/${name}`;
                names.push(`Code: ${name}`);
            }
        }
        const others = this._slots.filter((s) => s.file !== file).map((s) => s.name.replace(/ \(\d+\)$/, ""));
        const base = names.find((n) => !others.includes(n)) || names[names.length - 1];
        let name = base;
        for (let i = 2; this._slots.some((s) => s.name === name); i++) {
            name = `${base} (${i})`;
        }
        return name;
    }

    public tmpFiles(): string[] {
        return this._slots.filter((s) => s.tmpFile).map((s) => s.tmpFile!);
    }

    /**
     * What Stop ends: the active file's run (the terminal in front if it has several), else the run in the terminal
     * in front. Undefined when neither is running: the caller asks instead of guessing.
     */
    public toStop(file: string | undefined, activeTerminal: T | undefined): Slot<T, E> | undefined {
        const running = this.running();
        const front = running.find((s) => s.terminal === activeTerminal);
        const own = running.filter((s) => s.mode !== "shared" && file !== undefined && s.file === file);
        if (front && own.includes(front)) {
            return front;
        }
        return own.length ? own[own.length - 1] : front;
    }
}

/** Another file name next to it ("x-2.py") while a run in another terminal still uses this one. */
export function freeFile(file: string, used: string[]): string {
    const m = /^(.*?)(\.[^./\\]*)?$/s.exec(file)!;
    let f = file;
    for (let i = 2; used.includes(f); i++) {
        f = `${m[1]}-${i}${m[2] || ""}`;
    }
    return f;
}
