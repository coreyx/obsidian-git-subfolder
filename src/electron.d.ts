/**
 * The one part of Electron the plugin uses. Obsidian's desktop app provides the
 * module at run time (the bundler leaves it external), so only its shape is declared here.
 */
declare module "electron" {
  export const shell: {
    /** Opens a path with the system's default handler; resolves to an error message, or an empty string on success. */
    openPath(path: string): Promise<string>;
  };
}
