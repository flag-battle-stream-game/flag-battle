import { useEffect, useRef } from 'react';

export const SERVER_URL = import.meta.env.VITE_SERVER_URL || 'http://localhost:8787';

// Opens an EventSource to the BFF's SSE stream. The server sends named events:
//   chat   – a live chat message (author, text, optional vote / superChat)
//   host   – something the MC says (greeting, answer, commentary, ...)
//   votes  – the FULL weighted vote tally (the server is the single source of
//            truth, so a page reload or a second tab never drifts)
//
// The browser's EventSource reconnects by itself; if the server isn't running
// yet this hook fails silently — the physics engine never depends on it.
export function useYoutubeChat({ onMessage, onHost, onVotes } = {}) {
  const cbs = useRef({});
  cbs.current = { onMessage, onHost, onVotes };

  useEffect(() => {
    let es;
    try {
      es = new EventSource(`${SERVER_URL}/api/chat-stream`);
    } catch (e) {
      console.warn('[useYoutubeChat] Could not open stream:', e);
      return undefined;
    }
    const listen = (name, key) =>
      es.addEventListener(name, (ev) => {
        try {
          cbs.current[key]?.(JSON.parse(ev.data));
        } catch {
          /* ignore malformed frame */
        }
      });
    listen('chat', 'onMessage');
    listen('host', 'onHost');
    listen('votes', 'onVotes');
    return () => es.close();
  }, []);
}
