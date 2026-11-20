import type { WebSocket } from 'ws';

export interface HeartbeatOptions {
  /** How often a WS-level ping is sent. */
  intervalMs: number;
  /** Terminate the socket when nothing was heard (pong or message) for this long. */
  timeoutMs: number;
}

export const DEFAULT_HEARTBEAT: HeartbeatOptions = { intervalMs: 15_000, timeoutMs: 30_000 };

/** WS-level liveness check for one socket. Returns a stop function. */
export function startHeartbeat(ws: WebSocket, options: HeartbeatOptions): () => void {
  let lastHeard = Date.now();
  const heard = (): void => {
    lastHeard = Date.now();
  };
  ws.on('pong', heard);
  ws.on('message', heard);

  const timer = setInterval(() => {
    if (Date.now() - lastHeard > options.timeoutMs) {
      ws.terminate();
      return;
    }
    try {
      ws.ping();
    } catch {
      ws.terminate();
    }
  }, options.intervalMs);
  timer.unref();

  return () => clearInterval(timer);
}
