import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { onPath, terminalCommand } from "../src/core/terminal";
import { Sandbox } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());
const has = (...names: string[]) => (p: string) => names.includes(p);

describe("terminalCommand", () => {
  it("uses the user's program as typed, with no arguments, on every platform", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      expect(terminalCommand(platform, "  C:\Tools\term.exe ", has())).toEqual({ program: "C:\Tools\term.exe", args: [] });
    }
  });

  it("prefers Windows Terminal and falls back to PowerShell", () => {
    expect(terminalCommand("win32", "", has("wt.exe"))).toEqual({ program: "wt.exe", args: [] });
    expect(terminalCommand("win32", "", has())).toEqual({ program: "powershell.exe", args: ["-NoExit"] });
  });

  it("opens Terminal on macOS in the working directory", () => {
    expect(terminalCommand("darwin", "", has())).toEqual({ program: "open", args: ["-a", "Terminal", "."] });
  });

  it("takes the first Linux terminal that exists, or nothing", () => {
    expect(terminalCommand("linux", "", has("xterm", "konsole"))).toEqual({ program: "konsole", args: [] });
    expect(terminalCommand("linux", "", has("x-terminal-emulator", "xterm"))?.program).toBe("x-terminal-emulator");
    expect(terminalCommand("linux", "", has())).toBeUndefined();
  });

  it("never puts a folder in the arguments", () => {
    for (const platform of ["win32", "darwin", "linux"] as const) {
      expect(JSON.stringify(terminalCommand(platform, "", has("wt.exe", "xterm")))).not.toMatch(/Users|home|vault/i);
    }
  });
});

describe("onPath", () => {
  it("finds a program in a PATH directory, using Windows extensions only on Windows", () => {
    sb = new Sandbox();
    const bin = sb.path("bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "tool.EXE"), "");
    writeFileSync(join(bin, "plain"), "");
    const env = { PATH: `${sb.path("missing")}${delimiter}${bin}`, PATHEXT: ".COM;.EXE" };
    expect(onPath("plain", env, "linux")).toBe(true);
    expect(onPath("tool", env, "win32")).toBe(true);
    expect(onPath("nothing", env, "win32")).toBe(false);
    expect(onPath("tool", env, "linux")).toBe(false);
  });
});
