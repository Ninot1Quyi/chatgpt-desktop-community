import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { resolve, extname, join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const mime = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
};

// Pack only public files into the single Sites Worker module.
export async function assets(root) {
  const files = {};
  for (const folder of ["", "assets"]) {
    for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
      const type = mime[extname(entry.name)];
      if (!entry.isFile() || !type) continue;
      const data = await readFile(join(root, folder, entry.name));
      const tag = '"' + createHash("sha256").update(data).digest("hex").slice(0, 24) + '"';
      files["/" + (folder ? folder + "/" : "") + entry.name] = [type, data.toString("base64"), tag];
    }
  }
  return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2]);
  const output = resolve(process.argv[3]);
  const files = await assets(root);
  const source = await readFile(new URL("worker.mjs", import.meta.url), "utf8");
  await mkdir(join(output, "server"), { recursive: true });
  await mkdir(join(output, ".openai"), { recursive: true });
  await writeFile(join(output, ".openai/hosting.json"), await readFile(".openai/hosting.json", "utf8"));
  await writeFile(join(output, "server/index.js"), source + "\nconst files = " + JSON.stringify(files)
    + ";\nexport default { fetch(request, env) { return handle(request, env, files); } };\n");
}
