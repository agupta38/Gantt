import { existsSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import type { ServerWebSocket } from "bun";
import { EditError, EXPORT_FORMATS, exportPlan, importPlan, validateText, type ExportFormat } from "@simplegantt/core";
import ui from "../../ui/index.html";
import { acceptedPath, readText, saveAccepted, writeAtomic } from "./files";

export interface ServeOptions {
  file: string;
  port: number;
}

/**
 * Local server for `sgantt open`: serves the UI, exposes the project file, and pushes changes.
 * The file stays the source of truth: every write is re-validated and refused if the file changed meanwhile.
 */
export function serve({ file, port }: ServeOptions) {
  const acc = acceptedPath(file);
  // Without an accepted version, everything would look like a pending proposal; start from what's on disk.
  if (!existsSync(acc)) saveAccepted(file, readText(file));

  const state = () => ({ type: "state" as const, file: basename(file), text: readText(file), accepted: existsSync(acc) ? readText(acc) : readText(file) });
  const sockets = new Set<ServerWebSocket<unknown>>();
  let last = "";
  const broadcast = () => {
    let s: string;
    try {
      s = JSON.stringify(state());
    } catch {
      return; // the file is mid-replace or gone; the next change event will catch up
    }
    if (s === last) return;
    last = s;
    for (const ws of sockets) ws.send(s);
  };

  // Watch directories, not files: editors and our own atomic writes replace the file by renaming.
  let timer: Timer | undefined;
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(broadcast, 40);
  };
  const watchers = [watch(dirname(file), changed), watch(dirname(acc), changed)];

  let boundPort = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    // From source, Bun bundles the UI on the fly (its production path mis-resolves chunks outside the repo);
    // the compiled binary serves the bundle embedded at build time.
    development: !import.meta.path.startsWith("/$bunfs"),
    routes: {
      "/": ui,
      "/api/state": { GET: () => Response.json(state()) },
      "/api/write": {
        POST: guarded(async (req) => {
          const { text, base, accept } = (await req.json()) as { text: string; base: string; accept?: boolean };
          const current = readText(file);
          if (current !== base) return Response.json({ error: "the file changed; reloaded", ...state() }, { status: 409 });
          try {
            validateText(text);
          } catch (e) {
            if (e instanceof EditError) return Response.json({ error: e.message, diagnostics: e.diagnostics }, { status: 422 });
            throw e;
          }
          writeAtomic(file, text, current);
          if (accept) saveAccepted(file, text);
          broadcast();
          return Response.json(state());
        }),
      },
      "/api/accept": {
        POST: guarded(async (req) => {
          const { text } = (await req.json()) as { text: string };
          if (readText(file) !== text) return Response.json({ error: "the file changed; reloaded", ...state() }, { status: 409 });
          saveAccepted(file, text);
          broadcast();
          return Response.json(state());
        }),
      },
      "/api/export": {
        GET: (req) => {
          const format = (new URL(req.url).searchParams.get("format") ?? "mspdi") as ExportFormat;
          if (!EXPORT_FORMATS.some((f) => f.id === format)) return Response.json({ error: `unknown format "${format}"` }, { status: 400 });
          let c;
          try {
            c = validateText(readText(file));
          } catch (e) {
            return Response.json({ error: `the plan has errors: ${(e as Error).message}` }, { status: 422 });
          }
          const r = exportPlan(c, format);
          return new Response(r.data as BodyInit, {
            headers: {
              "content-type": r.mime,
              "content-disposition": `attachment; filename="${r.filename}"`,
              "x-sgantt-warnings": encodeURIComponent(JSON.stringify(r.warnings)),
            },
          });
        },
      },
      "/api/import": {
        // Body: the file's bytes; X-Filename: its name. The result replaces the plan as a pending proposal.
        POST: guarded(async (req) => {
          const name = decodeURIComponent(req.headers.get("x-filename") ?? "import");
          const bytes = new Uint8Array(await req.arrayBuffer());
          const current = readText(file);
          let base;
          try {
            base = validateText(current);
          } catch {
            base = undefined;
          }
          let r;
          try {
            r = importPlan(name, bytes, { base });
          } catch (e) {
            return Response.json({ error: (e as Error).message, diagnostics: (e as EditError).diagnostics ?? [] }, { status: 422 });
          }
          writeAtomic(file, r.text, current);
          broadcast();
          return Response.json({ ...state(), warnings: r.warnings, format: r.format, flavor: r.flavor, tasks: r.committed.project.tasks.length });
        }),
      },
      "/api/reject": {
        POST: guarded(async () => {
          writeAtomic(file, readText(acc));
          broadcast();
          return Response.json(state());
        }),
      },
    },
    fetch(req, srv) {
      if (new URL(req.url).pathname === "/ws" && sameOrigin(req, srv.port!) && srv.upgrade(req)) return undefined;
      return new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        sockets.add(ws);
        ws.send(JSON.stringify(state()));
      },
      close(ws) {
        sockets.delete(ws);
      },
      message() {},
    },
  });

  boundPort = server.port!;

  function guarded(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
    return async (req) => (sameOrigin(req, boundPort) ? handler(req) : new Response("forbidden", { status: 403 }));
  }

  return {
    url: `http://localhost:${server.port}/`,
    stop() {
      watchers.forEach((w) => w.close());
      server.stop(true);
    },
  };
}

/** Block other websites (and DNS rebinding) from talking to the local server. */
function sameOrigin(req: Request, port: number): boolean {
  const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  if (!hosts.has(req.headers.get("host") ?? "")) return false;
  const origin = req.headers.get("origin");
  return origin === null || hosts.has(origin.replace(/^https?:\/\//, ""));
}
