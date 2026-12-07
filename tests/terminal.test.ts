import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { onPath, terminalCommand } from "../src/core/terminal";
import { Sandbox } from "./fixtures";

let sb: Sandbox | undefined;
afterEach(() => sb?.cleanup());
const has = (...names: string[]) => (p: string) => names.includes(p);

describe("terminalCommand", () => {
  it("uses the user's program as typed, with no arguments, on macOS and Linux", () => {
    for (const platform of ["darwin", "linux"] as const) {
      expect(terminalCommand(platform, "  /opt/term ", has())).toEqual({ program: "/opt/term", args: [] });
    }
  });

  it("starts every Windows terminal through `start`, so a console program gets its own window", () => {
    expect(terminalCommand("win32", "  C:\Tools\term.exe ", has())).toEqual({ program: "cmd.exe", args: ["/d", "/c", "start", "", "C:\Tools\term.exe"] });
    expect(terminalCommand("win32", "", has("wt.exe"))).toEqual({ program: "cmd.exe", args: ["/d", "/c", "start", "", "wt.exe", "-d", "."] });
    expect(terminalCommand("win32", "", has())).toEqual({ program: "cmd.exe", args: ["/d", "/c", "start", "", "powershell.exe", "-NoExit"] });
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
