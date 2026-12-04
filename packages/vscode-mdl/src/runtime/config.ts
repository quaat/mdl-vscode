import * as fs from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";
import { ExecutionMode, RuntimeConfig } from "@mdl-tools/runtime";
import {
  DEFAULT_PROJECT_CONFIG,
  ExecutionConfig,
  canonicalizeRootPath,
  checkPathWithinRoot,
  readBoundedRegularFileWithinRoot,
  readProjectConfigFile,
} from "@mdl-tools/workspace";

const MAX_FIRST_LINE_BYTES = 4096;

export function readUserScopedRuntimeConfig(): RuntimeConfig {
  const cfg = vscode.workspace.getConfiguration("mdl");
  const racketInfo = cfg.inspect<string>("runtime.racketPath");
  const mdlRacketInfo = cfg.inspect<string>("runtime.mdlRacketPath");
  const racketPath =
    typeof racketInfo?.globalValue === "string" && racketInfo.globalValue.trim().length > 0
      ? racketInfo.globalValue.trim()
      : "racket";
  const mdlRacketPath =
    typeof mdlRacketInfo?.globalValue === "string" && mdlRacketInfo.globalValue.trim().length > 0
      ? mdlRacketInfo.globalValue.trim()
      : undefined;
  return { racketPath, mdlRacketPath };
}

export function assertTrustedLocalExecution(uri?: vscode.Uri): boolean {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showErrorMessage(
      "MDL execution and runtime probing are disabled in Restricted Mode. Trust this workspace to run MDL code."
    );
    return false;
  }
  if (uri && uri.scheme !== "file") {
    void vscode.window.showErrorMessage(
      `MDL execution requires a local filesystem file, but got '${uri.scheme}:'.`
    );
    return false;
  }
  const folders = vscode.workspace.workspaceFolders;
  if (!uri && folders && folders.length > 0 && folders.every((f) => f.uri.scheme !== "file")) {
    void vscode.window.showErrorMessage(
      "MDL execution is not supported in virtual workspaces without local filesystem roots."
    );
    return false;
  }
  return true;
}

export function detectExecutionMode(firstLine: string): ExecutionMode {
  return /^#lang\s+mdl(\s|$)/.test(firstLine.trimStart()) ? "lang-mdl" : "fload-loader";
}

export function readFirstLineWithinRoot(
  canonicalRoot: string,
  targetPath: string
): { ok: true; firstLine: string; canonicalPath: string } | { ok: false; error: string } {
  const pathCheck = checkPathWithinRoot(canonicalRoot, targetPath);
  if (!pathCheck.ok) {
    return { ok: false, error: pathCheck.reason };
  }
  const relPath = path.relative(canonicalRoot, pathCheck.canonicalPath);
  const res = readBoundedRegularFileWithinRoot(canonicalRoot, relPath, MAX_FIRST_LINE_BYTES);
  if (!res.ok) {
    // Allow files larger than MAX_FIRST_LINE_BYTES by reading only the first 4 KiB safely
    let fd: number | undefined;
    try {
      fd = fs.openSync(pathCheck.canonicalPath, fs.constants.O_RDONLY);
      const st = fs.fstatSync(fd);
      if (!st.isFile()) {
        return { ok: false, error: "Target is not a regular file." };
      }
      const buf = Buffer.allocUnsafe(MAX_FIRST_LINE_BYTES);
      const bytesRead = fs.readSync(fd, buf, 0, MAX_FIRST_LINE_BYTES, 0);
      const firstLine = buf.toString("utf8", 0, bytesRead).split(/\r?\n/, 1)[0] ?? "";
      return { ok: true, firstLine, canonicalPath: pathCheck.canonicalPath };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error
        }
      }
    }
  }
  return {
    ok: true,
    firstLine: res.text.split(/\r?\n/, 1)[0] ?? "",
    canonicalPath: pathCheck.canonicalPath,
  };
}

export function validateExecutionDirectory(
  canonicalRoot: string,
  candidateDir: string
): { ok: true; canonicalDir: string } | { ok: false; error: string } {
  const check = checkPathWithinRoot(canonicalRoot, candidateDir);
  if (!check.ok) {
    return { ok: false, error: check.reason };
  }
  try {
    const st = fs.statSync(check.canonicalPath);
    if (!st.isDirectory()) {
      return { ok: false, error: `Execution workingDirectory is not a directory: ${candidateDir}` };
    }
    return { ok: true, canonicalDir: check.canonicalPath };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function resolveTargetWorkspaceFolder(
  preferredUri?: vscode.Uri
): Promise<vscode.WorkspaceFolder | undefined> {
  if (preferredUri) {
    const folder = vscode.workspace.getWorkspaceFolder(preferredUri);
    if (folder) return folder;
  }
  const activeUri = vscode.window.activeTextEditor?.document.uri;
  if (activeUri) {
    const activeFolder = vscode.workspace.getWorkspaceFolder(activeUri);
    if (activeFolder) return activeFolder;
  }
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) return undefined;
  if (folders.length === 1) return folders[0];

  const picked = await vscode.window.showQuickPick(
    folders.map((f) => ({
      label: f.name,
      description: f.uri.fsPath,
      folder: f,
    })),
    { placeHolder: "Select MDL workspace folder to run" }
  );
  return picked?.folder;
}

export function loadProjectExecutionConfig(folderPath: string): {
  ok: boolean;
  canonicalRoot?: string;
  execution?: ExecutionConfig;
  entryPoints?: string[];
  testPattern?: string;
  error?: string;
} {
  const canonicalRoot = canonicalizeRootPath(folderPath);
  if (!canonicalRoot) {
    return { ok: false, error: `Workspace root does not exist or is invalid: ${folderPath}` };
  }
  const res = readProjectConfigFile(canonicalRoot, DEFAULT_PROJECT_CONFIG);
  if (res.exists && !res.valid) {
    return { ok: false, error: `Invalid mdl.project.json: ${res.errors.join("; ")}` };
  }
  return {
    ok: true,
    canonicalRoot,
    execution: res.config.execution,
    entryPoints: res.config.entryPoints,
    testPattern: res.config.execution?.testPattern,
  };
}

export async function ensureSavedIfDirty(doc: vscode.TextDocument): Promise<boolean> {
  if (!doc.isDirty) return true;
  const choice = await vscode.window.showWarningMessage(
    `Save '${path.basename(doc.fileName)}' before running? Unsaved edits will not be executed otherwise.`,
    { modal: true },
    "Save and Run"
  );
  if (choice !== "Save and Run") return false;
  return doc.save();
}
