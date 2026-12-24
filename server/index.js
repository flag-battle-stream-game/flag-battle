import express from 'express';
import cors from 'cors';
import { EventEmitter } from 'node:events';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { startYoutubeChatPolling } from './youtubeChat.js';
import { QuotaTracker } from './quota.js';
import { createHost } from './host.js';
import { createPoster } from './youtubePost.js';
import { createLlm } from './llm.js';

// ---- Minimal .env loader (no dependency needed for this small server) ----
function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  for (const line of readFileSync(filePath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnvFile(path.join(__dirname, '.env'));
const env = (k, d = '') => process.env[k] || d;
const num = (k, d) => Number(process.env[k]) || d;

const PORT = num('PORT', 8787);
const DATA_DIR = path.join(__dirname, 'data');
const GAME_API_KEY = env('GAME_API_KEY'); // optional shared secret for /api/game-*

const app = express();
app.use(cors());
app.use(express.json({ limit: '64kb' }));

// ---- In-memory state: recent chat + current vote tally ----
const bus = new EventEmitter();
bus.setMaxListeners(100);
let voteTally = {}; // { [countryCode]: weightedVotes } — reset when a new tournament starts

// ---- Quota, optional chat poster, optional LLM, and the Host ----
const quota = new QuotaTracker({
  dailyUnits: num('QUOTA_DAILY_UNITS', 10000),
  pollShare: Number(env('QUOTA_POLL_SHARE', '0.75')),
  dataDir: DATA_DIR,
});
const poster = createPoster({
  clientId: env('YOUTUBE_OAUTH_CLIENT_ID'),
  clientSecret: env('YOUTUBE_OAUTH_CLIENT_SECRET'),
  refreshToken: env('YOUTUBE_OAUTH_REFRESH_TOKEN'),
  quota,
  maxPerDay: num('HOST_CHAT_MAX_PER_DAY', 60),
  minGapMs: num('HOST_CHAT_MIN_GAP_MS', 8000),
});
const llm = createLlm({
  apiKey: env('OPENAI_API_KEY'),
  model: env('OPENAI_MODEL', 'gpt-4o-mini'),
  maxPerHour: num('LLM_MAX_PER_HOUR', 60),
});
const host = createHost({
  bus,
  getTally: () => voteTally,
  poster,
  llm,
  dataDir: DATA_DIR,
  superChatVotesPerUnit: num('SUPERCHAT_VOTES_PER_UNIT', 10),
  greetBatchMs: num('HOST_GREET_BATCH_MS', 15000),
});

// ---- SSE: GET /api/chat-stream  (named events: chat, host, votes) ----
const sseClients = new Set();
function broadcast(event, payload) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) client.write(frame);
}

app.get('/api/chat-stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.write(`event: votes\ndata: ${JSON.stringify(voteTally)}\n\n`); // sync a fresh client
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
});

bus.on('chat', (msg) => {
  // authorId is only needed server-side; don't send viewers' channel ids to the browser.
  const { authorId, ...publicMsg } = msg;
  broadcast('chat', publicMsg);
});
bus.on('host', (evt) => broadcast('host', evt));
bus.on('vote', ({ code, weight }) => {
  voteTally[code] = (voteTally[code] || 0) + (weight || 1);
  broadcast('votes', voteTally);
});
bus.on('tournament', () => {
  voteTally = {};
  broadcast('votes', voteTally);
});

// Keep-alive ping so intermediary proxies don't time out idle SSE connections.
setInterval(() => { for (const c of sseClients) c.write(': ping\n\n'); }, 25000).unref();

// ---- Game -> server (the browser running the game reports what's happening) ----
function requireGameKey(req, res, next) {
  if (GAME_API_KEY && req.get('x-game-key') !== GAME_API_KEY) return res.status(401).json({ ok: false });
  next();
}
app.post('/api/game-state', requireGameKey, (req, res) => { host.onGameState(req.body); res.json({ ok: true }); });
app.post('/api/game-event', requireGameKey, (req, res) => { host.onGameEvent(req.body); res.json({ ok: true }); });

// ---- REST: read models ----
app.get('/api/votes', (req, res) => res.json(voteTally));
app.post('/api/votes/reset', requireGameKey, (req, res) => {
  voteTally = {};
  broadcast('votes', voteTally);
  res.json({ ok: true });
});
app.get('/api/panel', (req, res) => res.json(host.panel()));
app.get('/api/leaderboard', (req, res) => res.json(host.leaderboard(10)));
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    hasApiKey: Boolean(env('YOUTUBE_API_KEY')),
    chatPosting: poster.enabled,
    llm: llm.enabled,
    quota: quota.snapshot(),
  });
});

app.listen(PORT, () => {
  console.log(`[server] Flag Battle BFF listening on http://localhost:${PORT}`);
  console.log(`[server] Host replies: on screen + voice${poster.enabled ? ' + YouTube chat' : ''}${llm.enabled ? ' + AI answers' : ''}.`);
});

// ---- Start polling YouTube live chat (no-op gracefully if unconfigured) ----
startYoutubeChatPolling({
  apiKey: env('YOUTUBE_API_KEY'),
  liveVideoId: env('YOUTUBE_LIVE_VIDEO_ID'),
  channelId: env('YOUTUBE_CHANNEL_ID'),
  bus,
  quota,
  onChatId: (id) => poster.setChatId(id),
});
