// Offline test of the Host: feeds simulated chat + game events, prints what it says.
// Run: node test-host.mjs   (no YouTube key, no network needed)
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { createHost } from './host.js';
import { parseVote } from './youtubeChat.js';
import { QuotaTracker } from './quota.js';

const bus = new EventEmitter();
const said = [];
bus.on('host', (e) => said.push(e));
let tally = {};
const host = createHost({ bus, getTally: () => tally, poster: null, llm: null, dataDir: null, greetBatchMs: 3600_000, rateScale: 0 });
const chat = (author, text, extra = {}) =>
  bus.emit('chat', { id: Math.random() + '', authorId: 'id-' + author, author, text, backfill: false, ...extra });
const last = () => said[said.length - 1]?.text;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = (o = {}) => host.onGameState({
  tournamentKey: 't1', stageIndex: 0, stageLabel: 'QUALIFYING', stageTarget: 32,
  pool: ['RO', 'FR', 'DE', 'GB', 'KR', 'US'], qualified: [], alive: ['RO', 'FR', 'DE'], aliveCount: 3, ...o,
});

// vote parsing
assert.deepEqual(parseVote('!vote ro'), { code: 'RO', countryName: 'Romania' });
assert.equal(parseVote('!vote UK').code, 'GB');
assert.equal(parseVote('!vote south korea please').code, 'KR');
assert.equal(parseVote('!vote zzzz'), null);
assert.equal(parseVote('hello !vote ro'), null);

state();
assert.match(said[0].text, /new tournament/i);

// commands
chat('Ana', '!pick romania'); assert.match(last(), /locked in Romania/);
chat('Bob', '!pick uk');      assert.match(last(), /locked in United Kingdom/);
chat('Cat', '!pick narnia');  assert.match(last(), /Which country/);
chat('Dan', '!odds ro');      assert.match(last(), /fighting right now/);
chat('Eve', '!odds mx');      assert.match(last(), /out of this tournament/);
tally = { RO: 12, FR: 3 };
chat('Fay', '!votes');        assert.match(last(), /Romania 12/);
chat('Gus', 'how do I vote?'); assert.match(last(), /!vote Romania/);
chat('Hal', '@host what is the meaning of life'); assert.match(last(), /only know the basics/);
chat('Ian', 'host, super chat?'); assert.match(last(), /Super Chat/);

// Super Chat thanks
chat('Jo', '!vote fr', { superChat: { amountDisplayString: '$5.00' }, vote: { code: 'FR', countryName: 'France', weight: 50 } });
assert.match(said.find((e) => e.kind === 'superchat').text, /Huge thanks Jo for \$5.00! France/);

// backfill + own posts are ignored
const n = said.length;
chat('Old', '!pick de', { backfill: true });
chat('Bot', '🤖 hello');
assert.equal(said.length, n);

// picks close, finalists, champion
state({ stageIndex: 2, stageLabel: 'ROUND OF 16' });
host.onGameEvent({ type: 'stage', stageIndex: 2, stageLabel: 'ROUND OF 16', pool: ['RO', 'FR'] });
assert.match(last(), /picks are locked/);
chat('Kim', '!pick de'); assert.match(last(), /locked/i);
state({ stageIndex: 5, stageLabel: 'FINAL', pool: ['RO', 'GB'] });
host.onGameEvent({ type: 'stage', stageIndex: 5, stageLabel: 'FINAL', pool: ['RO', 'GB'] });
assert.match(last(), /FINAL: Romania and United Kingdom/);
host.onGameEvent({ type: 'champion', code: 'RO' });
host.onGameEvent({ type: 'champion', code: 'RO' }); // idempotent
assert.match(last(), /Romania is the CHAMPION! Ana called it/);
assert.equal(host.leaderboard()[0].name, 'Ana');
assert.equal(host.leaderboard()[0].points, 120);   // 20 finalist + 100 champion
assert.equal(host.leaderboard()[1].points, 20);    // Bob picked GB: finalist only

// greetings (batched): drain the earlier viewers first
host._debug.flushGreetings();
assert.match(last(), /^Welcome Ana, Bob, Cat and \d+ more/);
chat('Zed', 'hello everyone'); chat('Yan', 'hi');
host._debug.flushGreetings();
assert.match(last(), /Welcome .*(Zed|Yan)/);

// quota pacing: 24/7 must stay inside 10,000 units
const q = new QuotaTracker({ dailyUnits: 10000, pollShare: 0.75 });
const interval = q.pollIntervalMs(5000);
// the interval spreads the polling budget over the time left until the PT reset
const unitsUntilReset = (q.secondsUntilReset() * 1000 / interval) * 5;
assert.ok(unitsUntilReset <= 10000 * 0.75 + 50, `polling would use ${unitsUntilReset} units before reset`);
console.log(`quota pacing: poll every ${(interval / 1000).toFixed(1)}s -> ~${Math.round(unitsUntilReset)} units until reset (budget 7500)`);

console.log(`\nAll host tests passed. Sample of what the Host said:`);
said.slice(0, 14).forEach((e) => console.log(` [${e.kind}] ${e.text}`));
process.exit(0);
