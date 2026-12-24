import React, { useEffect, useRef, useState } from 'react';

const SHOW_MS = 6500;
const MAX_QUEUE = 4;

function pickVoice() {
  const voices = window.speechSynthesis?.getVoices?.() || [];
  return voices.find((v) => /^en/i.test(v.lang) && /google|natural|samantha|daniel/i.test(v.name)) || voices.find((v) => /^en/i.test(v.lang)) || null;
}

// Lower-third "MC" banner: shows what the Host says (greetings, answers,
// commentary), one item at a time, with a typewriter effect and optional voice.
export default function HostBanner({ events, soundEnabled, engineRef }) {
  const [current, setCurrent] = useState(null);
  const [shown, setShown] = useState('');
  const queue = useRef([]);
  const busy = useRef(false);
  const seen = useRef(new Set());
  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;

  const next = () => {
    const item = queue.current.shift();
    if (!item) {
      busy.current = false;
      setCurrent(null);
      return;
    }
    busy.current = true;
    setCurrent(item);
    setShown('');
    if (item.speak && soundRef.current && 'speechSynthesis' in window) {
      try {
        const u = new SpeechSynthesisUtterance(item.text.replace(/!\w+/g, ''));
        const v = pickVoice();
        if (v) u.voice = v;
        u.rate = 1.05;
        u.volume = 0.9;
        window.speechSynthesis.speak(u);
      } catch {
        /* TTS is a nice-to-have */
      }
    }
    setTimeout(next, Math.max(SHOW_MS, item.text.length * 55));
  };

  // New events -> queue. Low-priority items are dropped when the queue is full.
  useEffect(() => {
    const evt = events[events.length - 1];
    if (!evt || seen.current.has(evt.id)) return;
    seen.current.add(evt.id);
    if (seen.current.size > 500) seen.current = new Set([evt.id]);
    if (queue.current.length >= MAX_QUEUE) {
      if (evt.priority !== 'high') return;
      const i = queue.current.findIndex((q) => q.priority !== 'high');
      if (i >= 0) queue.current.splice(i, 1);
      else return;
    }
    if (evt.priority === 'high') queue.current.unshift(evt);
    else queue.current.push(evt);
    if (!busy.current) next();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events]);

  // Typewriter
  useEffect(() => {
    if (!current) return undefined;
    let i = 0;
    const t = setInterval(() => {
      i += 2;
      setShown(current.text.slice(0, i));
      if (i >= current.text.length) clearInterval(t);
    }, 28);
    return () => clearInterval(t);
  }, [current]);

  // Flag next to the text (when the item is about a country).
  const flagRef = useRef(null);
  useEffect(() => {
    const c = flagRef.current;
    const engine = engineRef?.current;
    if (!c || !engine || !current?.code) return undefined;
    const ctx = c.getContext('2d');
    let tries = 0;
    const draw = () => {
      ctx.clearRect(0, 0, c.width, c.height);
      engine.drawFlagInto(ctx, current.code, 0, 0, c.width, c.height);
      if (tries++ < 10) setTimeout(draw, 150); // sprite may still be loading
    };
    draw();
    return undefined;
  }, [current, engineRef]);

  if (!current) return null;
  const hot = current.priority === 'high';
  return (
    <div className="absolute left-1/2 -translate-x-1/2 bottom-[96px] z-50 pointer-events-none max-w-[640px] w-[min(640px,60%)]">
      <div
        className={
          'flex items-center gap-3 rounded-lg border px-3 py-2 shadow-lg backdrop-blur-sm animate-[elim-in_0.35s_ease_forwards] ' +
          (hot ? 'bg-accent-crimson/85 border-accent-gold' : 'bg-bg-deep/85 border-accent-gold/40')
        }
      >
        <div className="flex-none w-9 h-9 rounded-full bg-accent-gold text-bg-deep font-black text-[11px] flex items-center justify-center tracking-tight">MC</div>
        <div className="min-w-0 flex-1">
          <div className="text-[9px] uppercase tracking-[2px] text-accent-gold/90">Host</div>
          <div className="text-[13px] leading-snug text-text-soft break-words">{shown}</div>
        </div>
        {current.code && <canvas ref={flagRef} width={64} height={40} className="flex-none w-12 h-[30px] rounded-sm" />}
      </div>
    </div>
  );
}
