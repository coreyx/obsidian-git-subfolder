import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Chooses the program that opens a terminal in a folder. It only decides what
 * to start; the caller runs it with the folder as its working directory. The
 * folder is never part of the arguments or of any command text, so a folder
 * or file name cannot turn into a command.
 */

/** A program to start, and the arguments to give it. */
export interface TerminalCommand {
  program: string;
  args: string[];
}

/** Terminals tried on Linux, in order. */
const LINUX_TERMINALS = ["x-terminal-emulator", "gnome-terminal", "konsole", "xterm"];

/**
 * @param platform `process.platform`.
 * @param custom The user's own terminal program; empty for automatic. Started with no arguments.
 * @param exists Whether a program name can be found on the PATH.
 * @returns what to start, or `undefined` when no terminal could be found.
 */
export function terminalCommand(platform: NodeJS.Platform, custom: string, exists: (program: string) => boolean): TerminalCommand | undefined {
  const own = custom.trim();
  if (platform === "win32") {
    // The caller starts programs with no input attached, and a console program such as PowerShell
    // exits at once without it. `start` gives the program its own console window instead. The
    // empty "" is the window title that `start` expects before a program name.
    if (own) return { program: "cmd.exe", args: ["/d", "/c", "start", "", own] };
    // `-d .` is relative to the working directory, which the caller sets to the folder.
    if (exists("wt.exe")) return { program: "cmd.exe", args: ["/d", "/c", "start", "", "wt.exe", "-d", "."] };
    return { program: "cmd.exe", args: ["/d", "/c", "start", "", "powershell.exe", "-NoExit"] };
  }
  if (own) return { program: own, args: [] };
  // `open` hands "." to Terminal; with the working directory set to the folder, that is the folder.
  if (platform === "darwin") return { program: "open", args: ["-a", "Terminal", "."] };
  const found = LINUX_TERMINALS.find(exists);
  return found ? { program: found, args: [] } : undefined;
}

/** True when `program` is an executable file somewhere on the PATH (with the usual Windows extensions there). */
export function onPath(program: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const exts = platform === "win32" ? ["", ...(env.PATHEXT ?? ".EXE").split(";")] : [""];
  return dirs.some((d) => exts.some((e) => existsSync(join(d, program + e))));
}
