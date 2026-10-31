import { useCallback, useEffect, useRef, useState } from "react";

export interface FileState {
  file: string;
  text: string;
  accepted: string;
}

export interface WriteResult {
  ok: boolean;
  error?: string;
}

/** Live view of the project file on disk, kept current over a WebSocket. */
export function useFileState() {
  const [state, setState] = useState<FileState | null>(null);
  const [connected, setConnected] = useState(false);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws.onopen = () => setConnected(true);
      ws.onmessage = (e) => {
        if (location.search.includes("debug")) console.log(`[sg] ws message at ${performance.now().toFixed(0)}ms (${(e.data as string).length} bytes)`);
        const msg = JSON.parse(e.data as string) as FileState & { type: string };
        if (msg.type === "state") setState({ file: msg.file, text: msg.text, accepted: msg.accepted });
      };
      ws.onclose = () => {
        setConnected(false);
        if (!stopped) retry = setTimeout(connect, 800);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, []);

  const post = useCallback(async (path: string, body: unknown): Promise<WriteResult> => {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const data = (await res.json()) as Partial<FileState> & { error?: string };
    if (data.text !== undefined) setState({ file: data.file!, text: data.text, accepted: data.accepted! });
    return res.ok ? { ok: true } : { ok: false, error: data.error ?? `HTTP ${res.status}` };
  }, []);

  /** Write new file text. UI edits are accepted directly unless an agent proposal is pending. */
  const write = useCallback(
    async (text: string): Promise<WriteResult> => {
      const cur = stateRef.current;
      if (!cur) return { ok: false, error: "not connected" };
      const accept = cur.text === cur.accepted;
      setState({ ...cur, text, accepted: accept ? text : cur.accepted }); // optimistic
      const r = await post("/api/write", { text, base: cur.text, accept });
      if (!r.ok && stateRef.current?.text === text) setState(cur); // roll back
      return r;
    },
    [post],
  );

  const accept = useCallback(() => post("/api/accept", { text: stateRef.current?.text }), [post]);
  const reject = useCallback(() => post("/api/reject", {}), [post]);

  return { state, connected, write, accept, reject };
}
