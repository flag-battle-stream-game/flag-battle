import { useEffect } from 'react';
import { SERVER_URL } from './useYoutubeChat.js';

const GAME_KEY = import.meta.env.VITE_GAME_API_KEY || '';

function post(path, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (GAME_KEY) headers['x-game-key'] = GAME_KEY;
  return fetch(`${SERVER_URL}${path}`, { method: 'POST', headers, body: JSON.stringify(body), keepalive: true }).catch(() => {
    /* server not running — the game works fine without it */
  });
}

// Tells the server (and therefore the Host) what is happening in the game:
// a state snapshot every ~2 s when something changed (plus a heartbeat), and
// discrete events (milestone / qualified / stage / champion) right away.
export function useGameSync(engineRef) {
  useEffect(() => {
    let lastSent = '';
    let lastSentAt = 0;
    let off = () => {};
    let tries = 0;

    const sendState = (force = false) => {
      const engine = engineRef.current;
      if (!engine?.getSnapshot) return;
      const snap = engine.getSnapshot();
      const sig = JSON.stringify([snap.tournamentKey, snap.stageIndex, snap.pool.length, snap.qualified.length, snap.aliveCount]);
      const now = Date.now();
      if (!force && sig === lastSent && now - lastSentAt < 15000) return;
      lastSent = sig;
      lastSentAt = now;
      post('/api/game-state', snap);
    };

    const attach = () => {
      const engine = engineRef.current;
      if (!engine) {
        if (tries++ < 50) setTimeout(attach, 200);
        return;
      }
      off = engine.on('gameEvent', (evt) => {
        sendState(true); // state first, so the Host judges the event against fresh data
        post('/api/game-event', evt);
      });
    };
    attach();

    const timer = setInterval(() => sendState(false), 2000);
    return () => {
      clearInterval(timer);
      off();
    };
  }, [engineRef]);
}
