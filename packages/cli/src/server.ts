import { existsSync, watch } from "node:fs";
import { basename, dirname } from "node:path";
import type { ServerWebSocket } from "bun";
import { EditError, validateText } from "@simplegantt/core";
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
    const s = JSON.stringify(state());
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
