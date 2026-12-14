"use strict";
import * as vscode from "vscode";
import { CodeManager, ID } from "./codeManager";

const ORIGINAL = "formulahendry.code-runner";

export function activate(context: vscode.ExtensionContext) {
    const codeManager = new CodeManager(context);
    const reg = (name: string, fn: (...a: any[]) => any) =>
        context.subscriptions.push(vscode.commands.registerCommand(`${ID}.${name}`, fn));

    reg("run", (fileUri?: vscode.Uri) => codeManager.run({ fileUri: fileUri instanceof vscode.Uri ? fileUri : null }));
    reg("runWithArgs", (fileUri?: vscode.Uri) => codeManager.runWithArgs(fileUri instanceof vscode.Uri ? fileUri : undefined));
    reg("runCustomCommand", () => codeManager.runCustomCommand());
    reg("runByLanguage", () => codeManager.runByLanguage());
    reg("stop", () => codeManager.stop());

    context.subscriptions.push(vscode.window.onDidCloseTerminal((t) => codeManager.onDidCloseTerminal(t)));
    context.subscriptions.push(codeManager);

    // #674, #1269: hide the Run button for chosen languages (e.g. dart, where the Dart extension has its own)
    const updateHidden = () => {
        const ed = vscode.window.activeTextEditor;
        const langs = vscode.workspace.getConfiguration("code-runner").get<string[]>("hideRunIconForLanguages") || [];
        vscode.commands.executeCommand("setContext", `${ID}.hideRunIcon`, !!ed && langs.includes(ed.document.languageId));
    };
    updateHidden();
    context.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(updateHidden));
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("code-runner.hideRunIconForLanguages")) {
            updateHidden();
        }
    }));

    noticeOriginal(context);
}

/** Both extensions add a Run button and Ctrl+Alt+N: say so once, settings are shared. */
function noticeOriginal(context: vscode.ExtensionContext) {
    if (!vscode.extensions.getExtension(ORIGINAL) || context.globalState.get<boolean>("originalNoticeShown")) {
        return;
    }
    context.globalState.update("originalNoticeShown", true);
    vscode.window.showInformationMessage(
        "The original Code Runner is also installed. Both add a Run button and Ctrl+Alt+N. Your code-runner.* settings work in both: you can uninstall the original.",
        "Show Original").then((pick) => {
        if (pick) {
            vscode.commands.executeCommand("workbench.extensions.search", `@id:${ORIGINAL}`);
        }
    });
}

export function deactivate() {
    // nothing
}
