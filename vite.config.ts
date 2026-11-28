import { defineConfig, type Plugin } from "vite";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";

/**
 * Dev-server-only endpoints for tools/filter.html, which applies the privacy policies to the eval
 * photos with the exact in-browser pipeline. Never part of the built site.
 *   GET  /__eval/list?set=          -> image names in eval/<set>/images-raw
 *   GET  /__eval/raw?set=&name=     -> the raw image
 *   POST /__eval/save?set=&policy=&name=   body: JPEG data URL -> eval/<set>/images/<policy>/<name>.jpg
 *   POST /__eval/manifest?set=      body: JSON -> eval/<set>/images/manifest.json
 * set = "" for the real eval, "plumbing" for the pipeline test.
 */
function evalFiles(): Plugin {
  const IMG = /\.(jpe?g|png|webp)$/i;
  const POLICIES = new Set(["off", "bystanders", "strict"]);
  const setDir = (set: string | null) => {
    if (set && !/^[\w-]+$/.test(set)) throw new Error("bad set");
    return resolve("eval", set ?? "");
  };
  const safeName = (n: string | null) => {
    if (!n || basename(n) !== n || n.startsWith(".")) throw new Error("bad name");
    return n;
  };
  const readBody = (req: import("node:http").IncomingMessage) =>
    new Promise<string>((ok, fail) => {
      let s = "";
      req.on("data", (c) => (s += c));
      req.on("end", () => ok(s));
      req.on("error", fail);
    });
  return {
    name: "eval-files",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__eval", async (req, res) => {
        try {
          const u = new URL(req.url ?? "", "http://x");
          const dir = setDir(u.searchParams.get("set"));
          const route = u.pathname;
          if (route === "/list") {
            let names: string[] = [];
            try {
              names = readdirSync(join(dir, "images-raw")).filter((n) => IMG.test(n)).sort();
            } catch {
              /* folder missing -> empty */
            }
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify(names));
          } else if (route === "/raw") {
            const name = safeName(u.searchParams.get("name"));
            const ext = extname(name).slice(1).toLowerCase();
            res.setHeader("content-type", `image/${ext === "jpg" ? "jpeg" : ext}`);
            res.end(readFileSync(join(dir, "images-raw", name)));
          } else if (route === "/save" && req.method === "POST") {
            const policy = u.searchParams.get("policy") ?? "";
            if (!POLICIES.has(policy)) throw new Error("bad policy");
            const name = safeName(u.searchParams.get("name")).replace(IMG, "") + ".jpg";
            const body = await readBody(req);
            const m = body.match(/^data:image\/jpeg;base64,(.+)$/s);
            if (!m) throw new Error("expected a JPEG data URL");
            mkdirSync(join(dir, "images", policy), { recursive: true });
            writeFileSync(join(dir, "images", policy, name), Buffer.from(m[1], "base64"));
            res.end("ok");
          } else if (route === "/manifest" && req.method === "POST") {
            mkdirSync(join(dir, "images"), { recursive: true });
            writeFileSync(join(dir, "images", "manifest.json"), JSON.stringify(JSON.parse(await readBody(req)), null, 2) + "\n");
            res.end("ok");
          } else {
            res.statusCode = 404;
            res.end("not found");
          }
        } catch (e) {
          res.statusCode = 400;
          res.end(String((e as Error).message));
        }
      });
    },
  };
}

export default defineConfig({
  base: "./",
  build: { target: "es2022" },
  server: { port: 5174, strictPort: true },
  plugins: [evalFiles()],
});
