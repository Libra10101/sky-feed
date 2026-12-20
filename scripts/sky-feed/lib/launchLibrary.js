/**
 * Step 1 of the job: the one request to Launch Library 2, and which launches are kept.
 *
 * Nothing here publishes anything. A kept launch still carries its mission name,
 * because the join reads the Starlink group out of it; `assemble.js` is where the
 * published launch is made, and the mission name stops there.
 */
const { parseUtc } = require('./validateFeed');

const HOUR_MS = 3600000;
const DAY_MS = 86400000;

const SOURCE = 'https://ll.thespacedevs.com/2.3.0/launches/';
const DAYS_BACK = 3;
/** Six days, not seven, so that a weekday never means two different days. */
const DAYS_AHEAD = 6;
const MAX_KEPT = 12;

/** Launch Library's status ids. Any other id: the launch is left out. */
const STATUS = Object.freeze({
  1: 'go',
  2: 'unsure',
  8: 'unsure',
  5: 'hold',
  6: 'flying',
  3: 'flown',
  9: 'flown',
  4: 'failed',
  7: 'flown',
});
/** A partial failure reads as `flown` and never gets a satellite. */
const PARTIAL_FAILURE = 7;
/** `net_precision.id`: 0 second, 1 minute, 2 hour. Anything coarser is left out. */
const PRECISIONS = [0, 1, 2];
const ID = /^[A-Za-z0-9-]{1,64}$/;
const COUNTRY = /^[A-Z]{2}$/;

/** `2026-12-18T16:00:00Z`: seconds, UTC, the way both sources write a time. */
function isoSeconds(ms) {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

/** The address of this run's one request. */
function launchesUrl(nowMs) {
  const from = isoSeconds(nowMs - DAYS_BACK * DAY_MS);
  const to = isoSeconds(nowMs + DAYS_AHEAD * DAY_MS);
  return `${SOURCE}?net__gte=${from}&net__lte=${to}&ordering=net&limit=50&mode=normal`;
}

/** The answer's list of launches, or null when the answer is not what Launch Library sends. */
function readAnswer(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.results)) return null;
  return parsed.results;
}

/**
 * Can this launch be read at all? It has the four things every rule of the job
 * starts from, in the shape Launch Library sends them: an id, a time, a
 * precision and a status. Whether the rules then keep it is `readLaunch`'s
 * business. An answer full of launches of which none can be read is not
 * "nothing this week": it is an answer the job no longer understands.
 */
function isReadable(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return false;
  if (Number.isNaN(parseUtc(raw.net))) return false;
  const precision = raw.net_precision;
  if (precision === null || typeof precision !== 'object' || typeof precision.id !== 'number') return false;
  const status = raw.status;
  if (status === null || typeof status !== 'object' || typeof status.id !== 'number') return false;
  return true;
}

/**
 * One launch as the job works with it, or null when it is left out.
 *
 * `{ id, rocketName, netMs, precision, status, noSatellite, country, missionName }`
 */
function readLaunch(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  if (typeof raw.id !== 'string' || !ID.test(raw.id)) return null;
  const netMs = parseUtc(raw.net);
  if (Number.isNaN(netMs)) return null;
  const precision = raw.net_precision && raw.net_precision.id;
  if (!PRECISIONS.includes(precision)) return null;
  const mission = raw.mission && typeof raw.mission === 'object' ? raw.mission : {};
  const orbit = mission.orbit && typeof mission.orbit === 'object' ? mission.orbit.name : undefined;
  if (orbit === 'Suborbital') return null;
  const statusId = raw.status && raw.status.id;
  if (typeof statusId !== 'number' || !Object.prototype.hasOwnProperty.call(STATUS, statusId)) return null;
  const configuration = raw.rocket && raw.rocket.configuration;
  const country = raw.pad && raw.pad.country && raw.pad.country.alpha_2_code;
  return {
    id: raw.id,
    rocketName: configuration && typeof configuration.name === 'string' ? configuration.name : '',
    netMs,
    precision,
    status: STATUS[statusId],
    noSatellite: statusId === PARTIAL_FAILURE,
    country: typeof country === 'string' && COUNTRY.test(country) ? country : '',
    missionName: typeof mission.name === 'string' ? mission.name : '',
  };
}

/**
 * The launches the job keeps: readable, inside the three days back and six days
 * ahead it asked for, the twelve nearest to now, in time order.
 */
function keepLaunches(results, nowMs) {
  const from = nowMs - DAYS_BACK * DAY_MS;
  const to = nowMs + DAYS_AHEAD * DAY_MS;
  const seen = new Set();
  const kept = [];
  for (const raw of results) {
    const launch = readLaunch(raw);
    if (!launch || seen.has(launch.id)) continue;
    if (launch.netMs < from || launch.netMs > to) continue;
    seen.add(launch.id);
    kept.push(launch);
  }
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  kept.sort((a, b) => Math.abs(a.netMs - nowMs) - Math.abs(b.netMs - nowMs) || byId(a, b));
  return kept.slice(0, MAX_KEPT).sort((a, b) => a.netMs - b.netMs || byId(a, b));
}

module.exports = {
  launchesUrl,
  readAnswer,
  readLaunch,
  isReadable,
  keepLaunches,
  isoSeconds,
  STATUS,
  MAX_KEPT,
  DAYS_BACK,
  DAYS_AHEAD,
  HOUR_MS,
  DAY_MS,
};
