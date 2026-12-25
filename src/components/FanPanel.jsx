import React, { useEffect, useState } from 'react';
import { SERVER_URL } from '../hooks/useYoutubeChat.js';

// Right-hand panel: the crowd's favourite flags and the best champion
// predictors, so viewers always see what to type. Hidden on narrow screens.
export default function FanPanel({ engineRef }) {
  const [panel, setPanel] = useState(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch(`${SERVER_URL}/api/panel`)
        .then((r) => r.json())
        .then((p) => alive && setPanel(p))
        .catch(() => {});
    load();
    const t = setInterval(load, 10000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  const Row = ({ i, children, right }) => (
    <div className="flex items-center gap-1.5 text-[10px]">
      <span className="text-accent-gold w-3">{i}</span>
      <span className="flex-1 truncate text-text-soft/90">{children}</span>
      <span className="text-accent-gold font-bold">{right}</span>
    </div>
  );

  return (
    <div className="hidden lg:flex absolute right-3 bottom-[100px] w-[220px] flex-col gap-2 bg-bg-deep/70 border border-accent-gold/25 rounded-md px-2.5 py-2 z-40 pointer-events-none">
      <div>
        <div className="text-[9px] tracking-[1.5px] uppercase text-accent-gold mb-1">Crowd favourites</div>
        {panel?.votes?.length ? (
          panel.votes.map((v, i) => (
            <Row key={v.code} i={i + 1} right={v.count}>
              {v.name}
            </Row>
          ))
        ) : (
          <div className="text-[10px] italic text-text-soft/50">type !vote Romania</div>
        )}
      </div>
      <div>
        <div className="text-[9px] tracking-[1.5px] uppercase text-accent-gold mb-1">
          Predictions {panel?.picks?.open ? 'open' : 'locked'} · {panel?.picks?.count ?? 0}
        </div>
        {panel?.top?.length ? (
          panel.top.map((p, i) => (
            <Row key={p.name} i={i + 1} right={`${p.points} pts`}>
              {p.name}
            </Row>
          ))
        ) : (
          <div className="text-[10px] italic text-text-soft/50">type !pick Brazil</div>
        )}
      </div>
    </div>
  );
}
