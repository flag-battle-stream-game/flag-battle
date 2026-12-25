// Tracks YouTube Data API quota units spent today and paces polling so the
// default 10,000 units/day is never exhausted. Costs verified in Google's docs:
// liveChatMessages.list = 5 units, liveChatMessages.insert = 20 units,
// videos.list = 1 unit, every request costs at least 1. The daily quota resets
// at midnight Pacific Time. The quota belongs to the Google Cloud *project*,
// so usage from other apps on the same project is not visible here — check the
// Quotas page in Google Cloud Console and lower QUOTA_DAILY_UNITS if needed.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export const COST = { list: 5, insert: 20, videos: 1 };

function ptParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return {
    key: `${get('year')}-${String(get('month')).padStart(2, '0')}-${String(get('day')).padStart(2, '0')}`,
    secondsIntoDay: get('hour') * 3600 + get('minute') * 60 + get('second'),
  };
}

export class QuotaTracker {
  constructor({ dailyUnits = 10000, pollShare = 0.75, dataDir, log = console } = {}) {
    this.dailyUnits = dailyUnits;
    this.pollBudget = Math.floor(dailyUnits * pollShare); // the rest is for replies/lookups
    this.log = log;
    this.file = dataDir ? path.join(dataDir, 'quota.json') : null;
    this.day = ptParts().key;
    this.used = 0;
    this.polling = 0;
    this._load();
  }

  _load() {
    try {
      if (this.file && existsSync(this.file)) {
        const s = JSON.parse(readFileSync(this.file, 'utf8'));
        if (s.day === this.day) { this.used = s.used || 0; this.polling = s.polling || 0; }
      }
    } catch { /* start fresh */ }
  }

  _save() {
    if (!this.file) return;
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify({ day: this.day, used: this.used, polling: this.polling }));
    } catch { /* best effort */ }
  }

  _rollDay() {
    const k = ptParts().key;
    if (k !== this.day) { this.day = k; this.used = 0; this.polling = 0; this._save(); }
  }

  spend(units, { polling = false } = {}) {
    this._rollDay();
    this.used += units;
    if (polling) this.polling += units;
    this._save();
  }

  remaining() {
    this._rollDay();
    return Math.max(0, this.dailyUnits - this.used);
  }

  secondsUntilReset() {
    return Math.max(60, 86400 - ptParts().secondsIntoDay);
  }

  canAfford(units) {
    return this.remaining() >= units;
  }

  // Spreads the remaining polling budget evenly over the rest of the (PT) day.
  // Never goes below the interval YouTube asks for. If today's polling budget is
  // gone, waits (re-checking every 10 minutes) instead of burning the quota.
  pollIntervalMs(serverIntervalMs = 5000) {
    this._rollDay();
    const callsLeft = Math.floor((this.pollBudget - this.polling) / COST.list);
    if (callsLeft <= 0) return 10 * 60 * 1000;
    const spread = (this.secondsUntilReset() * 1000) / callsLeft;
    return Math.round(Math.max(serverIntervalMs, spread));
  }

  snapshot() {
    this._rollDay();
    return {
      day: this.day, used: this.used, remaining: this.remaining(),
      pollingUsed: this.polling, pollBudget: this.pollBudget, dailyUnits: this.dailyUnits,
      nextPollMs: this.pollIntervalMs(),
    };
  }
}
