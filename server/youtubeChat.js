// Polls the YouTube Data API v3 for live chat messages and turns them into
// events on the given EventEmitter-like `bus`:
//   bus.emit('chat', { id, authorId, author, text, timestamp, vote, superChat,
//                      isMod, isOwner, isMember, backfill })
//   bus.emit('vote', { code, countryName, weight, superChat, author })
//
// Super Chats (snippet.type === 'superChatEvent') carry their text in
// superChatDetails.userComment, and a !vote inside one is worth many votes,
// proportional to the amount paid (see superChatWeight).
//
// Quota: every liveChatMessages.list call costs 5 units of the 10,000/day
// default, so the poll interval is paced by QuotaTracker (see quota.js) and
// not simply the 5s YouTube suggests. Uses only Node's built-in fetch.
import { resolveCountryFromText, countryName } from './countryLookup.js';
import { COST } from './quota.js';

const YT_API_BASE = 'https://www.googleapis.com/youtube/v3';
const VOTE_RE = /^!vote\s+(.+)$/i;

export function parseVote(text) {
  const m = String(text || '').trim().match(VOTE_RE);
  if (!m) return null;
  const code = resolveCountryFromText(m[1]);
  return code ? { code, countryName: countryName(code) } : null;
}

// "Votes" a Super Chat is worth: proportional to the amount paid in its own
// currency (no conversion), never below MIN_SUPERCHAT_WEIGHT.
const SUPERCHAT_VOTES_PER_UNIT = Number(process.env.SUPERCHAT_VOTES_PER_UNIT) || 10;
const MIN_SUPERCHAT_WEIGHT = 10;
function superChatWeight(amountMicros) {
  const units = (amountMicros || 0) / 1_000_000;
  return Math.max(MIN_SUPERCHAT_WEIGHT, Math.round(units * SUPERCHAT_VOTES_PER_UNIT));
}

async function ytFetch(path, params) {
  const url = new URL(`${YT_API_BASE}/${path}`);
  Object.entries(params).forEach(([k, v]) => v != null && url.searchParams.set(k, v));
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`YouTube API ${path} failed: ${res.status} ${res.statusText} ${body.slice(0, 300)}`);
  }
  return res.json();
}

async function resolveLiveChatId({ apiKey, liveVideoId, channelId, quota }) {
  let videoId = liveVideoId;
  if (!videoId && channelId) {
    // search.list has its own small default bucket (100 calls/day), so the
    // caller backs off hard when it finds nothing.
    quota.spend(1);
    const search = await ytFetch('search', {
      key: apiKey, channelId, eventType: 'live', type: 'video', part: 'id', maxResults: 1,
    });
    videoId = search.items?.[0]?.id?.videoId || null;
  }
  if (!videoId) return { videoId: null, liveChatId: null };
  quota.spend(COST.videos);
  const videos = await ytFetch('videos', { key: apiKey, id: videoId, part: 'liveStreamingDetails' });
  return { videoId, liveChatId: videos.items?.[0]?.liveStreamingDetails?.activeLiveChatId || null };
}

export function startYoutubeChatPolling({ apiKey, liveVideoId, channelId, bus, quota, onChatId, log = console }) {
  let stopped = false;
  let pageToken;
  let firstPage = true;
  let failures = 0;
  let timer = null;
  let currentChatId = null;

  const later = (fn, ms) => { if (!stopped) timer = setTimeout(fn, ms); };
  // 15s, 30s, 60s ... capped at 5 min (15 min when only a channel id is known,
  // because that path uses search.list).
  const backoff = () => {
    const base = Math.min(5 * 60 * 1000, 15000 * 2 ** Math.min(failures, 5));
    return !liveVideoId && channelId ? Math.max(base, 15 * 60 * 1000) : base;
  };

  async function connect() {
    if (stopped) return;
    if (!apiKey) {
      log.warn('[youtubeChat] YOUTUBE_API_KEY is not set — chat polling disabled. See server/.env.example.');
      return;
    }
    if (!quota.canAfford(COST.videos + 1)) {
      log.warn('[youtubeChat] Daily API quota exhausted; waiting for the reset (midnight Pacific).');
      return later(connect, 10 * 60 * 1000);
    }
    let liveChatId = null;
    try {
      ({ liveChatId } = await resolveLiveChatId({ apiKey, liveVideoId, channelId, quota }));
    } catch (err) {
      log.error('[youtubeChat] Could not resolve live chat:', err.message);
    }
    if (!liveChatId) {
      failures++;
      const wait = backoff();
      log.info(`[youtubeChat] No active live chat found yet — retrying in ${Math.round(wait / 1000)}s.`);
      return later(connect, wait);
    }
    failures = 0;
    currentChatId = liveChatId;
    pageToken = undefined;
    firstPage = true;
    onChatId?.(liveChatId);
    log.info(`[youtubeChat] Connected to live chat ${liveChatId}.`);
    poll(liveChatId);
  }

  async function poll(liveChatId) {
    if (stopped) return;
    if (!quota.canAfford(COST.list)) {
      log.warn('[youtubeChat] Daily API quota exhausted; pausing chat polling until the reset.');
      return later(() => poll(liveChatId), 10 * 60 * 1000);
    }
    try {
      quota.spend(COST.list, { polling: true });
      const data = await ytFetch('liveChat/messages', {
        key: apiKey, liveChatId, part: 'snippet,authorDetails', pageToken,
      });
      pageToken = data.nextPageToken;
      const backfill = firstPage; // first page = recent history: show it, but don't act on it
      firstPage = false;

      for (const item of data.items || []) {
        const author = item.authorDetails?.displayName || 'unknown';
        const isSuperChat = item.snippet?.type === 'superChatEvent';
        const sc = item.snippet?.superChatDetails;
        const text = isSuperChat ? (sc?.userComment || '') : (item.snippet?.displayMessage || '');

        const rawVote = parseVote(text);
        const superChat = isSuperChat
          ? {
              amountMicros: sc?.amountMicros ? Number(sc.amountMicros) : 0,
              currency: sc?.currency || '',
              amountDisplayString: sc?.amountDisplayString || '',
              tier: sc?.tier ?? null,
            }
          : null;
        const vote = rawVote
          ? { ...rawVote, weight: superChat ? superChatWeight(superChat.amountMicros) : 1, superChat: Boolean(superChat), author }
          : null;

        const chatMessage = {
          id: item.id,
          authorId: item.authorDetails?.channelId || author,
          author,
          text,
          timestamp: item.snippet?.publishedAt || new Date().toISOString(),
          vote: backfill ? null : vote,
          superChat,
          isMod: Boolean(item.authorDetails?.isChatModerator),
          isOwner: Boolean(item.authorDetails?.isChatOwner),
          isMember: Boolean(item.authorDetails?.isChatSponsor),
          backfill,
        };
        bus.emit('chat', chatMessage);
        if (vote && !backfill) bus.emit('vote', vote);
      }

      failures = 0;
      later(() => poll(liveChatId), quota.pollIntervalMs(data.pollingIntervalMillis || 5000));
    } catch (err) {
      failures++;
      const wait = backoff();
      log.error(`[youtubeChat] Polling error, reconnecting in ${Math.round(wait / 1000)}s:`, err.message);
      currentChatId = null;
      later(connect, wait);
    }
  }

  connect();
  return {
    stop() { stopped = true; if (timer) clearTimeout(timer); },
    getLiveChatId: () => currentChatId,
  };
}
