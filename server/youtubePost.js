// Posts the Host's messages into the YouTube live chat (optional).
//
// Reading chat only needs an API key, but WRITING needs OAuth 2.0 as the
// channel that will appear as the speaker (messages show up under that
// channel's name). Provide a refresh token for it:
//   YOUTUBE_OAUTH_CLIENT_ID, YOUTUBE_OAUTH_CLIENT_SECRET, YOUTUBE_OAUTH_REFRESH_TOKEN
// Each post costs 20 quota units (liveChatMessages.insert), so posting is
// capped per day (HOST_CHAT_MAX_PER_DAY) and spaced (HOST_CHAT_MIN_GAP_MS).
// Without OAuth credentials the Host still talks — on screen and by voice.
import { COST } from './quota.js';

export const BOT_PREFIX = '🤖 ';

export function createPoster({ clientId, clientSecret, refreshToken, quota, maxPerDay = 60, minGapMs = 8000, log = console }) {
  const enabled = Boolean(clientId && clientSecret && refreshToken);
  let chatId = null;
  let token = null;
  let tokenExpiresAt = 0;
  let lastPostAt = 0;
  let day = new Date().toISOString().slice(0, 10);
  let postedToday = 0;

  async function accessToken() {
    if (token && Date.now() < tokenExpiresAt - 60000) return token;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret,
        refresh_token: refreshToken, grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) throw new Error(`OAuth refresh failed: ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
    token = body.access_token;
    tokenExpiresAt = Date.now() + (body.expires_in || 3600) * 1000;
    return token;
  }

  return {
    enabled,
    setChatId(id) { chatId = id; },
    // Returns true if the message was sent.
    async post(text) {
      if (!enabled || !chatId) return false;
      const today = new Date().toISOString().slice(0, 10);
      if (today !== day) { day = today; postedToday = 0; }
      if (postedToday >= maxPerDay) return false;
      if (Date.now() - lastPostAt < minGapMs) return false;
      if (!quota.canAfford(COST.insert + 200)) return false; // keep a reserve for polling
      lastPostAt = Date.now();
      try {
        const res = await fetch('https://www.googleapis.com/youtube/v3/liveChat/messages?part=snippet', {
          method: 'POST',
          headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            snippet: {
              liveChatId: chatId,
              type: 'textMessageEvent',
              textMessageDetails: { messageText: (BOT_PREFIX + text).slice(0, 195) },
            },
          }),
          signal: AbortSignal.timeout(15000),
        });
        quota.spend(COST.insert);
        if (!res.ok) {
          log.error('[poster] insert failed:', res.status, (await res.text().catch(() => '')).slice(0, 300));
          return false;
        }
        postedToday++;
        return true;
      } catch (err) {
        log.error('[poster] error:', err.message);
        return false;
      }
    },
  };
}
