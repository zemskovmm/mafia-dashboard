// Build a standalone rehearsal without contacting a server or writing to web/dist.
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, basename, sep } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { build } from "vite";

const repo = await realpath(fileURLToPath(new URL("../..", import.meta.url)));
const table = process.argv[2] === "--table";
const [dest, ...packs] = process.argv.slice(table ? 3 : 2);
if (!dest || !dest.endsWith(".html") || packs.length > 8)
  throw Error(
    "Usage: node scripts/atlas/rehearse.mjs [--table] path/to/new.html [voice.atlas ...]",
  );
const dir = await realpath(dirname(resolve(dest)));
const info = await stat(dir);
if (
  packs.length &&
  (dir === repo || dir.startsWith(repo + sep) || info.uid !== process.getuid() || info.mode & 0o077)
)
  throw Error("Use a private directory outside the checkout for personal voices.");
const embedded = [];
for (const path of packs) {
  const file = await realpath(path);
  if (!file.endsWith(".atlas") || (await stat(file)).size > 32 * 1024 * 1024)
    throw Error("Expected a local .atlas pack");
  const { version, language, tone, clips, names } = JSON.parse(await readFile(file, "utf8"));
  if (version !== 1 || !clips || !Array.isArray(names)) throw Error("Invalid pack");
  const text = JSON.stringify({ version, language, tone, clips, names }).replaceAll("<", "\\u003c");
  embedded.push(`<script type="application/json" data-voice>${text}</script>`);
}
const root = join(repo, "apps/web");
const result = await build({
  root,
  configFile: false,
  envDir: false,
  publicDir: false,
  logLevel: "warn",
  // The dashboard caches the decks as individual SVGs. Only this file build embeds them.
  resolve: {
    alias: [{ find: /(\/player-cards\/[^?]+\.svg)\?no-inline$/, replacement: "$1?inline" }],
  },
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    write: false,
    emptyOutDir: false,
    lib: {
      entry: join(root, "src/features/atlas", table ? "table-entry.tsx" : "rehearsal.tsx"),
      formats: ["iife"],
      name: "AtlasRehearsal",
    },
    cssCodeSplit: false,
  },
});
const output = [result].flat().flatMap((item) => item.output);
const scripts = output.filter((item) => item.type === "chunk");
const styles = output.filter((item) => item.type === "asset" && item.fileName.endsWith(".css"));
if (scripts.length !== 1 || !styles.length || scripts.length + styles.length !== output.length)
  throw Error("The rehearsal must have no external assets");
// App CSS normally imports Google Fonts. A private rehearsal must be self-contained.
const css = styles
  .map((s) => s.source)
  .join("\n")
  .replace(/@import\s*"https:\/\/fonts\.googleapis\.com\/[^"]+";/g, "");
if (/@import|url\((?!["']?(?:data:|#))/i.test(css)) throw Error("External rehearsal stylesheet");
const title = table ? "Учебный стол" : "Репетиция";
const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src blob:; connect-src 'none'; base-uri 'none'; form-action 'none'"><title>Atlas · La Verdad · ${title}</title><style>${css}</style></head><body><div id="root"></div>${embedded.join("")}<script>${scripts[0].code.replace(/<\/script/gi, "<\\/script")}</script></body></html>`;
await writeFile(join(dir, basename(dest)), html, { flag: "wx", mode: 0o600 });
console.log(`Built offline rehearsal with ${embedded.length} embedded packs: ${basename(dest)}`);
