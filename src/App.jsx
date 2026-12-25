import React, { useState, useCallback } from 'react';
import { useEngine } from './hooks/useEngine.js';
import { useYoutubeChat } from './hooks/useYoutubeChat.js';
import { useGameSync } from './hooks/useGameSync.js';
import { COUNTRIES } from './data/countries.js';
import Header from './components/Header.jsx';
import QualifiedPanel from './components/QualifiedPanel.jsx';
import RoundInfo from './components/RoundInfo.jsx';
import Arena from './components/Arena.jsx';
import ProgressBar from './components/ProgressBar.jsx';
import EliminatedBar from './components/EliminatedBar.jsx';
import Footer from './components/Footer.jsx';
import ChatOverlay from './components/ChatOverlay.jsx';
import HostBanner from './components/HostBanner.jsx';
import FanPanel from './components/FanPanel.jsx';

export default function App() {
  const {
    canvasRef,
    engineRef,
    hudState,
    winnerState,
    stageAnnouncement,
    eliminatedList,
    qualifiedDisplayList,
    timer,
    controls,
  } = useEngine();

  const [chatMessages, setChatMessages] = useState([]);

  const [hostEvents, setHostEvents] = useState([]);

  // The server owns the vote tally; the engine turns it into gate protection.
  const handleVotes = useCallback(
    (tally) => {
      engineRef.current?.setVoteTally(tally);
    },
    [engineRef]
  );

  useYoutubeChat({
    onMessage: (msg) => setChatMessages((prev) => [...prev.slice(-49), msg]),
    onHost: (evt) => setHostEvents((prev) => [...prev.slice(-19), evt]),
    onVotes: handleVotes,
  });
  useGameSync(engineRef);

  return (
    <div className="stadium-backdrop flex flex-col h-full relative">
      <Header
        flagCount={COUNTRIES.length}
        onNewRound={controls.newRound}
        onShrinkArena={controls.shrinkArena}
        onToggleSound={controls.toggleSound}
        soundEnabled={controls.soundEnabled}
      />

      <QualifiedPanel title={qualifiedDisplayList.title} rows={qualifiedDisplayList.rows} engineRef={engineRef} />

      <RoundInfo
        roundNumber={hudState.roundNumber}
        stageLabel={hudState.stageLabel}
        qualifiedCount={hudState.qualifiedCount}
        stageTarget={hudState.stageTarget}
        timer={timer}
      />

      <Arena canvasRef={canvasRef} winnerState={winnerState} stageAnnouncement={stageAnnouncement} engineRef={engineRef} />

      <ProgressBar alive={hudState.alive} total={hudState.total} progressPct={hudState.progressPct} />

      <EliminatedBar eliminatedList={eliminatedList} engineRef={engineRef} />

      <Footer />

      <ChatOverlay messages={chatMessages} />
      <FanPanel engineRef={engineRef} />
      <HostBanner events={hostEvents} soundEnabled={controls.soundEnabled} engineRef={engineRef} />
    </div>
  );
}
