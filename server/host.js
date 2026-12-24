// "The MC" — the stream's host. Turns chat + game events into things to say:
//   * greets newcomers (batched, so a raid doesn't spam),
//   * answers !commands and questions (built-in FAQ, optional LLM for @host),
//   * runs the champion-prediction game (!pick) with a points leaderboard,
//   * thanks Super Chats and comments on key moments (last 2 flags, leader change...).
//
// Everything it says is emitted as bus.emit('host', {...}) -> shown on screen and
// spoken by the overlay, and optionally posted into YouTube chat via `poster`.
// It never repeats a viewer's free text — it only uses their display name and a
// parsed country — so chat can't inject content into the overlay or the voice.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { COUNTRY_CODES } from '../src/data/countries.js';
import { resolveCountryFromText, countryName, isCountryCode } from './countryLookup.js';
import { BOT_PREFIX } from './youtubePost.js';

const PICKS_CLOSE_AT_STAGE = 2; // picks open in QUALIFYING (0) and ROUND OF 32 (1)
const POINTS = { champion: 100, finalist: 20 };
const SIX_HOURS = 6 * 3600 * 1000;

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const cleanName = (n) =>
  String(n || '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[@<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24) || 'friend';
const list = (names) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
const codes = (arr) => (Array.isArray(arr) ? arr.filter(isCountryCode).slice(0, 300) : []);

export function createHost({ bus, getTally, poster, llm, dataDir, superChatVotesPerUnit = 10, greetBatchMs = 15000, rateScale = 1, log = console }) {
  // ---------- persistent store ----------
  const file = dataDir ? path.join(dataDir, 'host.json') : null;
  let store = { viewers: {}, picks: { key: '', byViewer: {} }, awarded: { key: '', finalists: false, champion: false } };
  try {
    if (file && existsSync(file)) store = { ...store, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch { /* start fresh */ }
  let saveTimer = null;
  const save = () => {
    if (!file || saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      try {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(store));
      } catch (e) { log.error('[host] could not save state:', e.message); }
    }, 2000);
  };

  // ---------- live game state (pushed by the browser) ----------
  const game = {
    tournamentKey: '', stageIndex: 0, stageLabel: 'QUALIFYING', stageTarget: 32,
    pool: [], qualified: [], alive: [], aliveCount: 0, updatedAt: 0,
  };
  const inContention = (c) => game.pool.includes(c) || game.qualified.includes(c);
  const picksOpen = () => game.stageIndex < PICKS_CLOSE_AT_STAGE;

  // ---------- rate limiting ----------
  const gates = new Map();
  function allow(key, ms) {
    const now = Date.now();
    if (now - (gates.get(key) || 0) < ms * rateScale) return false;
    gates.set(key, now);
    if (gates.size > 2000) for (const [k, t] of gates) if (now - t > 600000) gates.delete(k);
    return true;
  }

  // ---------- output ----------
  let seq = 0;
  function say(text, { kind = 'info', priority = 'normal', code = null, chat = false, speak = true } = {}) {
    bus.emit('host', { id: `${Date.now()}-${seq++}`, kind, text, code, priority, speak, ts: Date.now() });
    if (chat && poster?.enabled) poster.post(text);
  }

  // ---------- viewers ----------
  const sessionSeen = new Set();
  const greetQueue = [];
  function touchViewer(msg) {
    const id = msg.authorId;
    const now = Date.now();
    let v = store.viewers[id];
    const prevSeen = v?.lastSeen || 0;
    if (!v) v = store.viewers[id] = { name: '', points: 0, visits: 0, lastSeen: 0 };
    v.name = cleanName(msg.author);
    if (!sessionSeen.has(id)) {
      sessionSeen.add(id);
      v.visits++;
      const isNew = v.visits === 1;
      const returning = !isNew && now - prevSeen > SIX_HOURS;
      if ((isNew || returning) && !msg.isOwner) greetQueue.push({ name: v.name, returning });
    }
    v.lastSeen = now;
    save();
    return v;
  }

  const TIPS = [
    'Type !vote <country> to shield your flag at the exit.',
    'Call the champion with !pick <country> and win points.',
    'Ask anything: start your message with @host.',
    '!odds <country> tells you how your flag is doing.',
    'Super Chats with !vote give a flag a huge shield.',
  ];
  let tipIdx = 0;
  function flushGreetings() {
    if (!greetQueue.length) return;
    const batch = greetQueue.splice(0, 30);
    const fresh = batch.filter((b) => !b.returning).map((b) => b.name);
    const back = batch.filter((b) => b.returning).map((b) => b.name);
    const names = [...fresh, ...back];
    const shown = names.slice(0, 3);
    const more = names.length - shown.length;
    const who = more > 0 ? `${shown.join(', ')} and ${more} more` : list(shown);
    let text;
    if (!fresh.length) text = `Welcome back, ${who}!`;
    else if (names.length === 1) text = `${pick(['Welcome', 'Hey', 'Great to see you'])}, ${who}! ${TIPS[tipIdx++ % TIPS.length]}`;
    else text = `Welcome ${who}! ${TIPS[tipIdx++ % TIPS.length]}`;
    say(text, { kind: 'greet', chat: true });
  }
  setInterval(flushGreetings, greetBatchMs).unref?.();

  // ---------- text helpers ----------
  const tallyTop = (n = 3) =>
    Object.entries(getTally() || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([code, count]) => ({ code, name: countryName(code), count }));

  const statusText = () =>
    `${game.stageLabel}: ${game.qualified.length}/${game.stageTarget} qualified, ${game.aliveCount} flags in the ring.`;

  const RULES =
    'Flags bounce inside the ring; the last flag inside qualifies. 32 → 16 → 8 → 4 → 2 → champion. ' +
    '!vote shields a flag at the exit, !pick predicts the champion.';

  function facts() {
    const top = tallyTop(3).map((t) => `${t.name} ${t.count}`).join(', ') || 'none yet';
    return `${COUNTRY_CODES.length} flags. ${statusText()} Crowd votes leaders: ${top}. Picks are ${picksOpen() ? 'open' : 'closed'}.`;
  }

  function faq(q, name, { addressed }) {
    const t = q.toLowerCase();
    if (/cum (vot|se joac|func)|ce e asta|ce este asta/.test(t))
      return 'Scrie !vote <țară> ca să-i dai steagului un scut la ieșire. Ultimul steag rămas în ring se califică!';
    if (/super ?chat|donat|\btip\b|\bpaid\b|money/.test(t))
      return `A Super Chat with !vote counts ${superChatVotesPerUnit} votes per currency unit (min 10); a free vote counts 1.`;
    if (/how.*(vote|boost)|what.*!vote|\bvote\b/.test(t))
      return 'Type !vote <country>, e.g. !vote Romania. Votes shield that flag at the exit gate — more votes, better odds.';
    if (/how.*(work|play)|rules|what is this|what'?s (this|going on)|how does this/.test(t)) return RULES;
    if (/who.*(win|lead|ahead)|favou?rite|leader/.test(t)) {
      const top = tallyTop(3);
      return top.length ? `Crowd favourites: ${top.map((x) => `${x.name} (${x.count})`).join(', ')}.` : 'No votes yet — be the first with !vote <country>!';
    }
    if (/\b(pick|predict|bet|leaderboard|points)\b/.test(t))
      return `Use !pick <country> to call the champion (${picksOpen() ? 'picks are open' : 'picks are closed until the next tournament'}). Right pick = ${POINTS.champion} pts. See !top.`;
    if (/(when|how long).*(end|finish|over|next)|what stage|which round/.test(t)) return statusText();
    if (/how many (flags|countries)/.test(t)) return `${COUNTRY_CODES.length} flags are fighting.`;
    if (/(which|what|how many).*(left|alive|remain)/.test(t)) return `${game.aliveCount} flags still in the ring.`;
    if (addressed && /^(hi|hello|hey|salut|buna|bună|yo)\b/.test(t)) return `Hey ${name}! Welcome to Flag Battle.`;
    if (addressed && /thank|thx|mersi|mul[tț]umesc/.test(t)) return 'Anytime!';
    return null;
  }

  async function answer(msg, v, question, { addressed }) {
    if (!allow(`q:${msg.authorId}`, 20000) || !allow('q:global', 2500)) return;
    let text = faq(question, v.name, { addressed });
    if (!text && addressed && llm?.enabled && allow('llm:user:' + msg.authorId, 30000)) {
      text = await llm.ask({ question, author: v.name, facts: facts() });
    }
    if (!text && addressed) text = `Good question, ${v.name}! I only know the basics — try !help.`;
    if (text) say(`${v.name}: ${text}`, { kind: 'answer', chat: true });
  }

  // ---------- commands ----------
  function command(msg, v, text) {
    const m = text.match(/^!(\w+)\s*(.*)$/s);
    if (!m) return;
    const cmd = m[1].toLowerCase();
    const arg = m[2].trim();
    if (cmd === 'vote') return; // handled by the chat poller as a vote
    // The action (e.g. recording a !pick) always happens; only the *reply* is
    // rate-limited, so a burst of commands can't make picks get lost.
    const reply = (t, o = {}) => {
      if (!allow(`c:${msg.authorId}`, 6000) || !allow('c:global', 800)) return;
      say(`${v.name}: ${t}`, { kind: 'answer', chat: true, ...o });
    };

    switch (cmd) {
      case 'help':
      case 'commands':
        return reply('!vote <country> · !pick <country> · !odds <country> · !top · !votes · !rules · @host <question>');
      case 'rules':
        return reply(RULES);
      case 'status':
      case 'next':
        return reply(statusText());
      case 'ask':
        return answer(msg, v, arg || 'help', { addressed: true });
      case 'votes':
      case 'leader': {
        const top = tallyTop(3);
        return reply(top.length ? `Crowd favourites: ${top.map((x) => `${x.name} ${x.count}`).join(', ')}.` : 'No votes yet — !vote <country>!');
      }
      case 'top':
      case 'leaderboard': {
        const top = Object.values(store.viewers).filter((x) => x.points > 0).sort((a, b) => b.points - a.points).slice(0, 3);
        return reply(top.length ? `Top predictors: ${top.map((x, i) => `${i + 1}) ${x.name} ${x.points}`).join(' · ')}` : 'No points yet — call the champion with !pick <country>!');
      }
      case 'me':
      case 'stats': {
        const code = store.picks.byViewer[msg.authorId];
        const pk = code ? `${countryName(code)} (${inContention(code) ? 'still in' : 'out'})` : 'none';
        return reply(`${v.points} pts · pick: ${pk}`);
      }
      case 'pick': {
        const code = resolveCountryFromText(arg);
        if (!code) return reply('Which country? e.g. !pick Romania');
        if (!picksOpen()) return reply('Picks are locked until the next tournament — you can still !vote!');
        if (!inContention(code)) return reply(`${countryName(code)} is already out. Pick a flag that's still in!`);
        store.picks.byViewer[msg.authorId] = code;
        save();
        return reply(`locked in ${countryName(code)} as your champion!`, { code });
      }
      case 'odds': {
        const code = resolveCountryFromText(arg);
        if (!code) return reply('Which country? e.g. !odds Romania');
        const n = countryName(code);
        const votes = (getTally() || {})[code] || 0;
        let st;
        if (game.qualified.includes(code)) st = 'has qualified for the next round';
        else if (game.alive.includes(code)) st = 'is fighting right now — still inside the ring';
        else if (game.pool.includes(code)) st = `is waiting for its battle in ${game.stageLabel}`;
        else st = 'is out of this tournament';
        return reply(`${n} ${st}. Votes: ${votes}.`, { code });
      }
      default:
    }
  }

  // ---------- chat in ----------
  const ADDRESSED_RE = /^(?:@?(?:host|mc)\b)[\s,:!-]*/i;
  function onChat(msg) {
    if (!msg || msg.backfill || !msg.authorId) return;
    const text = String(msg.text || '').trim();
    if (text.startsWith(BOT_PREFIX.trim())) return; // our own posts
    const v = touchViewer(msg);

    if (msg.superChat) {
      const amount = msg.superChat.amountDisplayString || 'a Super Chat';
      const t = msg.vote
        ? `Huge thanks ${v.name} for ${amount}! ${msg.vote.countryName} gets a mighty shield!`
        : `Huge thanks ${v.name} for ${amount}! Legend!`;
      say(t, { kind: 'superchat', priority: 'high', code: msg.vote?.code || null, chat: true });
    }
    if (!text) return;
    if (text.startsWith('!')) return command(msg, v, text);
    const m = text.match(ADDRESSED_RE);
    if (m) return answer(msg, v, text.slice(m[0].length).trim() || 'hello', { addressed: true });
    if (text.endsWith('?') && text.length <= 140) answer(msg, v, text, { addressed: false });
  }

  let lastLeader = null;

  // ---------- game state / events in ----------
  function resetForNewTournament(key, isNew) {
    game.tournamentKey = key;
    if (isNew) {
      store.picks = { key, byViewer: {} };
      store.awarded = { key, finalists: false, champion: false };
      lastLeader = null;
      bus.emit('tournament', { key }); // index.js clears the vote tally
    }
    save();
  }

  function onGameState(s = {}) {
    const key = String(s.tournamentKey || '').slice(0, 40);
    if (key && key !== game.tournamentKey) {
      // After a server restart the browser may still be in the same tournament:
      // then the stored key matches and nothing is reset or announced.
      const isNew = store.picks.key !== key;
      resetForNewTournament(key, isNew);
      if (isNew) {
        say('A new tournament begins! Call your champion with !pick <country> — picks are open until ROUND OF 16.', { kind: 'announce', chat: true });
      }
    }
    game.stageIndex = Number.isInteger(s.stageIndex) ? s.stageIndex : game.stageIndex;
    game.stageLabel = String(s.stageLabel || game.stageLabel).slice(0, 30);
    game.stageTarget = Number.isInteger(s.stageTarget) ? s.stageTarget : game.stageTarget;
    game.pool = codes(s.pool);
    game.qualified = codes(s.qualified);
    game.alive = codes(s.alive);
    game.aliveCount = Number.isInteger(s.aliveCount) ? s.aliveCount : game.alive.length;
    game.updatedAt = Date.now();
  }

  function onGameEvent(e = {}) {
    const nm = (c) => countryName(c);
    switch (e.type) {
      case 'milestone': {
        const c = codes(e.codes);
        const last = e.n === 2;
        const final = game.stageIndex >= 5;
        if (!(allow('commentary', 25000) || (last && final))) return;
        if (e.n === 2 && c.length === 2) say(`${nm(c[0])} vs ${nm(c[1])} — who survives?`, { kind: 'commentary', code: c[0] });
        else if (e.n === 3 && c.length === 3) say(`Three left: ${list(c.map(nm))}!`, { kind: 'commentary' });
        else say(`Only ${e.n} flags left in the ring!`, { kind: 'commentary' });
        return;
      }
      case 'qualified': {
        const c = codes([e.code])[0];
        if (!c) return;
        if (e.count === e.target || allow('qualified', 20000))
          say(`${nm(c)} qualifies! (${e.count}/${e.target})`, { kind: 'commentary', code: c, speak: false });
        return;
      }
      case 'stage': {
        const si = Number.isInteger(e.stageIndex) ? e.stageIndex : game.stageIndex;
        if (si === PICKS_CLOSE_AT_STAGE) {
          const n = Object.keys(store.picks.byViewer).length;
          say(`${e.stageLabel || 'ROUND OF 16'} begins — picks are locked. ${n} viewer${n === 1 ? '' : 's'} called a champion.`, { kind: 'announce', chat: true });
        }
        if (si >= 5 && !store.awarded.finalists) {
          store.awarded.finalists = true;
          const finalists = codes(e.pool);
          let n = 0;
          for (const [id, c] of Object.entries(store.picks.byViewer)) {
            if (finalists.includes(c) && store.viewers[id]) { store.viewers[id].points += POINTS.finalist; n++; }
          }
          save();
          say(`The FINAL: ${list(finalists.map(nm))}! ${n} pick${n === 1 ? '' : 's'} made it here (+${POINTS.finalist} pts).`, { kind: 'announce', priority: 'high', chat: true });
        }
        return;
      }
      case 'champion': {
        const c = codes([e.code])[0];
        if (!c || store.awarded.champion) return;
        store.awarded.champion = true;
        const winners = Object.entries(store.picks.byViewer).filter(([, pc]) => pc === c).map(([id]) => id).filter((id) => store.viewers[id]);
        winners.forEach((id) => { store.viewers[id].points += POINTS.champion; });
        save();
        const names = winners.map((id) => store.viewers[id].name);
        const tail = names.length ? `${list(names.slice(0, 3))}${names.length > 3 ? ` and ${names.length - 3} more` : ''} called it (+${POINTS.champion} pts)!` : 'Nobody called it!';
        say(`${nm(c)} is the CHAMPION! ${tail}`, { kind: 'announce', priority: 'high', code: c, chat: true, speak: false });
        return;
      }
      default:
    }
  }

  function onVote(vote) {
    const top = tallyTop(1)[0];
    if (!top) return;
    if (top.code !== lastLeader && top.count >= 3 && allow('leader', 45000)) {
      lastLeader = top.code;
      say(`${top.name} takes the lead in the crowd vote!`, { kind: 'commentary', code: top.code });
    }
    return vote;
  }

  bus.on('chat', onChat);
  bus.on('vote', onVote);

  // ---------- read models for the overlay ----------
  return {
    onGameState,
    onGameEvent,
    panel() {
      return {
        votes: tallyTop(3),
        top: Object.values(store.viewers).filter((x) => x.points > 0).sort((a, b) => b.points - a.points).slice(0, 3).map((x) => ({ name: x.name, points: x.points })),
        picks: { open: picksOpen(), count: Object.keys(store.picks.byViewer).length },
        stage: { label: game.stageLabel, qualified: game.qualified.length, target: game.stageTarget, alive: game.aliveCount },
      };
    },
    leaderboard(n = 10) {
      return Object.values(store.viewers).filter((x) => x.points > 0).sort((a, b) => b.points - a.points).slice(0, n).map((x) => ({ name: x.name, points: x.points }));
    },
    // exposed for tests
    _debug: { game, store, flushGreetings },
  };
}
