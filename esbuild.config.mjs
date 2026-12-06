import esbuild from "esbuild";
import builtins from "builtin-modules";

const production = process.argv[2] === "production";

// `obsidian` and Electron are provided by the host app; Node built-ins are
// available because the plugin is desktop-only (see manifest.json).
const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtins],
  format: "cjs",
  target: "es2022",
  platform: "node",
  logLevel: "info",
  sourcemap: production ? false : "inline",
  minify: production,
  treeShaking: true,
  outfile: "main.js",
});

if (production) {
  await context.rebuild();
  await context.dispose();
} else {
  await context.watch();
}
