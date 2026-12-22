/**
 * Bright satellites for the version 2 file (`docs/specs/ns-next-8-feed-v2.md`, "The job").
 *
 * The job's own list. Each entry's `magnitude` is in the stations' good-pass
 * convention (how bright it looks on a good, high pass in a dark sky, as ISS
 * -3.5 and Tiangong -2.0 in `scripts/lib/validateOmm.js`), and comes with its
 * source from `docs/night-sky/bright-magnitudes.md`, which cites the public page
 * and the date it was read. An entry is asked for and published only with a
 * sourced magnitude of 3 or brighter. The sources' addresses are in that file,
 * not here: the job's files name only the two hosts it asks. `objectName` is CelesTrak's name for it,
 * as the recorded answers of 21 Dec 2026 spell it
 * (`docs/night-sky/fixtures/2026-12-21/`).
 *
 * Politeness: each address is asked by catalogue number only, through
 * `lib/celestrak.js`'s `ask` (two hours and the shared 24-hour quiet), and no
 * more than once in 24 hours on top of that: a record stays good for 14 days.
 * Never a group and never a name.
 */
const { ask, stationUrl } = require('./celestrak');
const { parseUtc } = require('./validateFeed');
const { brightReason } = require('./validateFeedV2');
const { isoSeconds } = require('./launchLibrary');

const HOUR_MS = 3600000;
const BRIGHT_GAP_MS = 24 * HOUR_MS;
/**
 * After a 404 ("No GP data found": the object is unknown to CelesTrak or has decayed), the address
 * is left for seven days. Each refusal starts the shared 24-hour quiet, so an address asked daily
 * that always answers 404 would hold every CelesTrak ask of v1 to once a day for good (verify
 * round 1 of item 8, S1). Seven days is how long the notes remember an address (REMEMBER_ASKED_DAYS).
 */
const NOT_FOUND = 404;
const NOT_FOUND_GAP_MS = 7 * 24 * HOUR_MS;
/** At most this many bright addresses are asked in a run. */
const MAX_ASKED = 6;
/** Besides Hubble, at most this many are published. */
const MAX_OTHERS = 5;
const BRIGHTEST_ALLOWED = 3;
const HUBBLE = 'hubble';

const SOURCES = 'docs/night-sky/bright-magnitudes.md';
const BLUEBIRD_SOURCE =
  `${SOURCES}, BlueBird rows: Cole and others 2025, arXiv 2505.05820 (read 22 Dec 2026), mean apparent magnitude 3.44; ` +
  'no good-pass value of 3 or brighter, so never asked or published';

const BRIGHT = Object.freeze([
  {
    noradId: 20580,
    slug: 'hubble',
    name: 'Hubble Space Telescope',
    objectName: 'HST',
    magnitude: 1.6,
    magnitudeSource: `${SOURCES}, Hubble row: The Conversation, republished by phys.org, 2015 (read 22 Dec 2026)`,
  },
  {
    noradId: 53807,
    slug: 'bluewalker-3',
    name: 'BlueWalker 3',
    objectName: 'BLUEWALKER-3',
    magnitude: 2.2,
    magnitudeSource: `${SOURCES}, BlueWalker 3 row: Mallama and others 2024, arXiv 2407.04140 (read 22 Dec 2026)`,
  },
  { noradId: 61047, slug: 'bluebird-1', name: 'BlueBird 1', objectName: 'SPACEMOBILE-001', magnitude: 3.44, magnitudeSource: BLUEBIRD_SOURCE },
  { noradId: 61048, slug: 'bluebird-2', name: 'BlueBird 2', objectName: 'SPACEMOBILE-002', magnitude: 3.44, magnitudeSource: BLUEBIRD_SOURCE },
  { noradId: 61045, slug: 'bluebird-3', name: 'BlueBird 3', objectName: 'SPACEMOBILE-003', magnitude: 3.44, magnitudeSource: BLUEBIRD_SOURCE },
  { noradId: 61049, slug: 'bluebird-4', name: 'BlueBird 4', objectName: 'SPACEMOBILE-004', magnitude: 3.44, magnitudeSource: BLUEBIRD_SOURCE },
  { noradId: 61046, slug: 'bluebird-5', name: 'BlueBird 5', objectName: 'SPACEMOBILE-005', magnitude: 3.44, magnitudeSource: BLUEBIRD_SOURCE },
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** An entry the job may ask for and publish: a sourced magnitude of 3 or brighter. */
function isSourced(entry) {
  return (
    typeof entry.magnitude === 'number' &&
    Number.isFinite(entry.magnitude) &&
    entry.magnitude <= BRIGHTEST_ALLOWED &&
    typeof entry.magnitudeSource === 'string' &&
    entry.magnitudeSource !== ''
  );
}

/** The record as the v2 file carries it. */
function brightRecord(entry, omm) {
  return { slug: entry.slug, kind: 'bright', name: entry.name, magnitude: entry.magnitude, omm };
}

/** Why a record cannot stand for this entry at `generatedAtMs`, or null when it can. */
function recordProblem(entry, omm, generatedAtMs) {
  if (!isRecord(omm)) return 'the record is not an object';
  if (omm.NORAD_CAT_ID !== entry.noradId) return `its NORAD_CAT_ID is ${String(omm.NORAD_CAT_ID)}`;
  if (omm.OBJECT_NAME !== entry.objectName) return `its OBJECT_NAME is not ${entry.objectName}`;
  const reason = brightReason(brightRecord(entry, omm), generatedAtMs);
  return reason === null ? null : `it fails the bright rules (${reason})`;
}

/** The held records of the notes before, read back for entries on the list only. */
function loadHeldBright(held, list = BRIGHT) {
  const out = {};
  if (!isRecord(held)) return out;
  for (const entry of list) {
    if (isRecord(held[entry.slug])) out[entry.slug] = held[entry.slug];
  }
  return out;
}

/** The answer of one CATNR request: exactly one record, or why not. */
function readAnswer(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { why: 'the answer is not JSON' };
  }
  if (!Array.isArray(parsed) || parsed.length !== 1) {
    return { why: `expected one record, got ${Array.isArray(parsed) ? parsed.length : typeof parsed}` };
  }
  return { omm: parsed[0] };
}

/** What a refusal costs v1, in the spec's words: whole, and under the notes' 200 characters on its own. */
function costLine(until) {
  return `CelesTrak is asked nothing before ${until}: v1 keeps its held station records and cannot join new ships or strings until then.`;
}

/**
 * The lines every refusal or silence of a bright address puts in `v2Problems`, with its cost to v1.
 * The first is the refusal and the cost in one line, as check 6 reads it; at over 200 characters the
 * notes cut it (`notedProblems`). The second is the cost alone, which the cap leaves whole, so the
 * spec's words always reach the notes and the job's log (verify round 1 of item 8, B1).
 */
function quietLines(status, url, until) {
  return [`CelesTrak: ${status === 0 ? 'no answer' : `HTTP ${status}`} for ${url}. ${costLine(until)}`, costLine(until)];
}

/**
 * Asks for the bright satellites that are due, keeps what passes in the notes, and returns the
 * records to publish. Every problem goes into `state.problems` (the run's `v2Problems`), never into
 * the run's own `failed` or `problems`.
 *
 * @param celestrak the notes' `celestrak` part, changed in place (`asked`, `nextAllowedAt`, `bright`)
 * @param state     the bright asks' own state: `{ failed, problems, now, outOfTime }`, `outOfTime`
 *                  measured from the run instant
 * @param nowMs     the run instant
 * @returns the bright records for the v2 file: Hubble first when confirmed, then at most five others
 */
async function askBright({ celestrak, state, fetchImpl, nowMs, list = BRIGHT }) {
  const held = loadHeldBright(celestrak.bright, list);
  celestrak.bright = held;
  const generatedAtMs = parseUtc(isoSeconds(nowMs));
  const sourced = list.filter(isSourced).slice(0, MAX_ASKED);

  for (const entry of sourced) {
    const url = stationUrl(entry.noradId);
    const last = celestrak.asked[url];
    const gap = last !== undefined && last.status === NOT_FOUND ? NOT_FOUND_GAP_MS : BRIGHT_GAP_MS;
    if (last !== undefined && !(nowMs - parseUtc(last.at) >= gap)) continue;
    // `ask` notes its own refusal line for the stations' problems; the bright asks write theirs.
    const one = { failed: false, problems: [], now: state.now, outOfTime: state.outOfTime };
    const body = await ask(celestrak, one, url, fetchImpl, nowMs);
    const asked = celestrak.asked[url];
    if (body === null) {
      if (asked !== last && asked !== undefined && asked.status !== 200) {
        state.problems.push(...quietLines(asked.status, url, celestrak.nextAllowedAt));
      }
      continue;
    }
    const answer = readAnswer(body);
    const why = answer.why ?? recordProblem(entry, answer.omm, generatedAtMs);
    if (why === null) {
      held[entry.slug] = answer.omm;
    } else {
      state.problems.push(
        `CelesTrak: ${entry.slug} (${entry.noradId}): ${why}. Not published from this answer` +
          `${held[entry.slug] === undefined ? '' : '; its held record is judged on its own'}.`,
      );
    }
  }

  const confirmed = [];
  for (const entry of list) {
    const omm = held[entry.slug];
    if (omm === undefined) continue;
    const why = recordProblem(entry, omm, generatedAtMs);
    if (why !== null) {
      delete held[entry.slug];
      state.problems.push(`Bright ${entry.slug} (${entry.noradId}): its held record is dropped: ${why}.`);
      continue;
    }
    if (isSourced(entry)) confirmed.push(brightRecord(entry, omm));
  }
  const hubble = confirmed.filter((r) => r.slug === HUBBLE);
  const others = confirmed.filter((r) => r.slug !== HUBBLE).slice(0, MAX_OTHERS);
  return [...hubble, ...others];
}

module.exports = {
  BRIGHT,
  askBright,
  loadHeldBright,
  isSourced,
  quietLines,
  costLine,
  BRIGHT_GAP_MS,
  NOT_FOUND_GAP_MS,
  MAX_ASKED,
  MAX_OTHERS,
};
