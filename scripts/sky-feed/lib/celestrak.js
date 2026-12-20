/**
 * Steps 3, 7 and 9 of the job: asking CelesTrak, politely.
 *
 * CelesTrak's usage policy binds this file. Every request to it goes through
 * `ask`, and `ask` holds the two rules:
 *
 *   No address more than once in two hours. The notes remember when each address
 *   was last asked, so the rule holds from one run to the next. They record the
 *   instant of the request itself, which in a slow run is later than the run
 *   instant, and a run measures from its own start: so two requests to one
 *   address are never less than two hours apart.
 *
 *   On any answer that is not an HTTP 200 (or no answer at all): nothing more is
 *   asked in this run, nor for 24 hours. The notes remember until when, so a run
 *   that starts half an hour later still keeps quiet.
 *
 * Both rules live in the notes and nowhere else. A run that finds its notes
 * unreliable, or gone while the published file is still there (`build-feed.js`),
 * therefore keeps quiet for two hours through `keepQuietUntil`: the longest that
 * a lost "last asked" could still bind.
 *
 * Do not add a request that goes round `ask`, and do not retry inside it.
 */
const { validateOmm } = require('../../lib/validateOmm');
const { parseUtc } = require('./validateFeed');
const { isoSeconds } = require('./launchLibrary');

const HOUR_MS = 3600000;

const STATION_SOURCE = 'https://celestrak.org/NORAD/elements/gp.php';
const PAGE_URL = 'https://celestrak.org/NORAD/elements/supplemental/';
const FILE_SOURCE = 'https://celestrak.org/NORAD/elements/supplemental/sup-gp.php';
const MIN_GAP_MS = 2 * HOUR_MS;
const BACK_OFF_MS = 24 * HOUR_MS;
/** The status the notes record when CelesTrak gave no answer at all. */
const NO_ANSWER = 0;

/**
 * The notes keep times to the second. A time the rules are measured from is
 * rounded up, never down, so that two hours in the notes is never a little less
 * than two hours on the clock.
 */
function isoSecondsUp(ms) {
  return isoSeconds(Math.ceil(ms / 1000) * 1000);
}

function stationUrl(noradId) {
  return `${STATION_SOURCE}?CATNR=${noradId}&FORMAT=JSON`;
}

/** Only ever called with the name of an entry read from the page. */
function fileUrl(file) {
  return `${FILE_SOURCE}?FILE=${file}&FORMAT=json`;
}

/**
 * May this address be asked now?
 *
 * A refusal earlier in this same run has already moved `nextAllowedAt` a day on,
 * so the one rule covers "nothing more in this run" and "nor for 24 hours" alike.
 *
 * @param celestrak the notes' `celestrak` part
 */
function mayAsk(celestrak, url, nowMs) {
  const nextAllowed = parseUtc(celestrak.nextAllowedAt);
  if (celestrak.nextAllowedAt !== null && !(nowMs >= nextAllowed)) return false;
  const last = celestrak.asked[url];
  if (last !== undefined && !(nowMs - parseUtc(last.at) >= MIN_GAP_MS)) return false;
  return true;
}

/**
 * Nothing is asked of CelesTrak before `untilMs`. A quiet already noted that
 * lasts longer stands: this only ever moves the time on.
 *
 * @param celestrak the notes' `celestrak` part, changed in place
 */
function keepQuietUntil(celestrak, untilMs) {
  const held = parseUtc(celestrak.nextAllowedAt);
  if (celestrak.nextAllowedAt !== null && held >= untilMs) return;
  celestrak.nextAllowedAt = isoSecondsUp(untilMs);
}

/**
 * Asks one address, if it may be asked. Everything it learns goes into the notes
 * before it returns, so the notes are right even if the run dies straight after.
 *
 * @param celestrak the notes' `celestrak` part, changed in place
 * @param run       this run's own state, changed in place: `{ failed, problems, now, outOfTime }`.
 *                  `now` is the injected clock, read here for the instant of the request.
 *                  `outOfTime(atMs)` says whether the run's budget for asking is spent, and
 *                  notes it when it is.
 * @param nowMs     the run instant: what "two hours since" and "24 hours since" are measured to
 * @returns the body of a 200 answer, or null when nothing was asked or the answer was not a 200
 */
async function ask(celestrak, run, url, fetchImpl, nowMs) {
  if (!mayAsk(celestrak, url, nowMs)) return null;
  const askedMs = run.now();
  if (run.outOfTime(askedMs)) return null;
  celestrak.asked[url] = { at: isoSecondsUp(askedMs), status: NO_ANSWER };
  let status = NO_ANSWER;
  let body = '';
  try {
    const response = await fetchImpl(url);
    status = Number(response && response.status) || NO_ANSWER;
    if (status === 200) body = await response.text();
  } catch {
    status = NO_ANSWER;
  }
  celestrak.asked[url].status = status;
  if (status !== 200) {
    run.failed = true;
    // The 24 hours run from the refusal itself, which in a slow run comes after the request began.
    keepQuietUntil(celestrak, Math.max(askedMs, run.now()) + BACK_OFF_MS);
    run.problems.push(
      `CelesTrak: ${status === NO_ANSWER ? 'no answer' : `HTTP ${status}`} for ${url}. ` +
        `Nothing more is asked of it before ${celestrak.nextAllowedAt}.`,
    );
    return null;
  }
  return typeof body === 'string' ? body : '';
}

/**
 * A station's answer: one record that passes `scripts/lib/validateOmm.js`.
 *
 * @returns `{ ok: true, omm }` or `{ ok: false, why }`
 */
function readStation(body, satellite, nowMs) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, why: 'the answer is not JSON' };
  }
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    return { ok: false, why: `expected one record, got ${Array.isArray(parsed) ? parsed.length : typeof parsed}` };
  }
  const verdict = validateOmm(parsed[0], satellite, nowMs);
  if (!verdict.ok) return { ok: false, why: `record rejected (${verdict.reason}): ${verdict.detail}` };
  return { ok: true, omm: parsed[0] };
}

/** A pre-launch file's answer: its list of records, or null when it is not one. */
function readFile(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  return Array.isArray(parsed) ? parsed.filter((r) => r !== null && typeof r === 'object' && !Array.isArray(r)) : null;
}

module.exports = {
  ask,
  mayAsk,
  keepQuietUntil,
  readStation,
  readFile,
  stationUrl,
  fileUrl,
  PAGE_URL,
  MIN_GAP_MS,
  BACK_OFF_MS,
  NO_ANSWER,
};
