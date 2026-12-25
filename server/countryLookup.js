// Resolves free text ("ro", "Romania", "uk", "south korea") to a country code
// from the game's country list. Shared by !vote (youtubeChat.js) and by the
// Host's !pick / !odds commands (host.js).
import { COUNTRY_CODES, COUNTRY_NAMES } from '../src/data/countries.js';

const LOOKUP = new Map();
for (const code of COUNTRY_CODES) {
  LOOKUP.set(code.toLowerCase(), code);
  const name = COUNTRY_NAMES[code];
  if (name) LOOKUP.set(name.toLowerCase(), code);
}

// Common names viewers actually type that differ from the list's names.
// Only added when the target code exists in the game.
const ALIASES = {
  uk: 'GB', britain: 'GB', 'great britain': 'GB', england: 'GB',
  usa: 'US', america: 'US', 'united states of america': 'US',
  uae: 'AE', emirates: 'AE',
  holland: 'NL', czechia: 'CZ', turkiye: 'TR', 'türkiye': 'TR',
  "cote d'ivoire": 'CI', 'côte d’ivoire': 'CI', 'ivory coast': 'CI',
  'south korea': 'KR', korea: 'KR', 'north korea': 'KP',
  burma: 'MM', swaziland: 'SZ', macedonia: 'MK', 'cape verde': 'CV',
  'east timor': 'TL', vatican: 'VA', russia: 'RU',
};
for (const [alias, code] of Object.entries(ALIASES)) {
  if (COUNTRY_CODES.includes(code) && !LOOKUP.has(alias)) LOOKUP.set(alias, code);
}

export function countryName(code) {
  return COUNTRY_NAMES[code] || code;
}

export function isCountryCode(code) {
  return COUNTRY_CODES.includes(code);
}

// Tries the longest leading phrase first (up to 4 words), so
// "south korea please" -> KR while "ro" -> RO.
export function resolveCountryFromText(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'’\s-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  for (let take = Math.min(4, words.length); take >= 1; take--) {
    const code = LOOKUP.get(words.slice(0, take).join(' '));
    if (code) return code;
  }
  return null;
}
