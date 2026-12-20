/**
 * The job's check of the whole feed file, version 1.
 *
 * The file is written only when this passes. It makes the same checks, in the
 * same order and under the same reason names, as the phone's checker
 * (`src/logic/skyFeed.ts`): a file the phone would refuse must never be
 * published, because every phone would then sit on old data with nothing to say
 * so. The cases both checkers must agree on are in `scripts/sky-feed/test-feeds/`.
 *
 * It requires nothing and reads no clock: `nowMs` is handed in. Dates are read
 * with a pattern and `Date.UTC`, never with `Date.parse`, so that Node and the
 * phone's engine cannot disagree about what a readable date is.
 */

const HOUR_MS = 3600000;
const DAY_MS = 86400000;

const VERSION = 1;
const MAX_AHEAD_MS = HOUR_MS;
const MAX_SATELLITES = 16;
const MAX_LAUNCHES = 12;
const SLUG = /^[a-z0-9-]{1,40}$/;
const ID = /^[A-Za-z0-9-]{1,64}$/;
const COUNTRY = /^(?:[A-Z]{2})?$/;
const MAX_ROCKET_LENGTH = 40;
/**
 * Sizes (decision of 20 Dec 2026), the same three numbers in `src/logic/skyFeed.ts`: the file's
 * text, in `.length`; each `omm` as `JSON.stringify(omm)`; each of the file's three kinds of time.
 */
const MAX_FILE_CHARACTERS = 64000;
const MAX_OMM_CHARACTERS = 2000;
const MAX_TIME_CHARACTERS = 40;
/**
 * A plain rocket name (decision of 20 Dec 2026): 1 to 40 characters, each a letter A to Z in either
 * case, a digit, a space, a hyphen or a full stop; it begins and ends with a letter or a digit;
 * no two spaces together. No Unicode property escape: the characters are listed.
 */
const PLAIN_ROCKET_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9 .-]*[A-Za-z0-9])?$/;
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;
const KINDS = ['station', 'ship', 'train'];
/** The launch statuses a satellite may be `planned` or `flown` under (decision of 20 Dec 2026). */
const PLANNED_STATUSES = ['go', 'unsure'];
const FLOWN_STATUSES = ['flying', 'flown'];
const LIFTOFFS = ['planned', 'flown'];
const STATUSES = ['go', 'unsure', 'hold', 'flying', 'flown', 'failed'];
const MIN_MAGNITUDE = -5;
const MAX_MAGNITUDE = 6;

/** The ten numbers `json2satrec` reads. */
const OMM_NUMBERS = [
  'NORAD_CAT_ID',
  'MEAN_MOTION',
  'MEAN_MOTION_DOT',
  'MEAN_MOTION_DDOT',
  'BSTAR',
  'INCLINATION',
  'RA_OF_ASC_NODE',
  'ECCENTRICITY',
  'ARG_OF_PERICENTER',
  'MEAN_ANOMALY',
];

/** A ship or a string of new satellites. */
const NEW_MIN_MEAN_MOTION = 14.5;
const NEW_MAX_MEAN_MOTION = 16.5;
const NEW_MAX_ECCENTRICITY = 0.02;
const NEW_EPOCH_DAYS_BEFORE = 3;
const NEW_EPOCH_DAYS_AFTER = 5;

/** A station: the core rules of `scripts/lib/validateOmm.js`, with the feed's own age limit. */
const STATION_INCLINATIONS = { 25544: 51.64, 48274: 41.47 };
const STATION_INCLINATION_TOLERANCE = 0.5;
const STATION_MIN_MEAN_MOTION = 15.3;
const STATION_MAX_MEAN_MOTION = 15.8;
const STATION_MAX_ECCENTRICITY = 0.01;
const STATION_MAX_EPOCH_AGE_DAYS = 14;

const STAMP = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(\.\d+)?(Z?)$/;

function stampMs(text, zoneRequired) {
  if (typeof text !== 'string') return NaN;
  const m = STAMP.exec(text);
  if (!m) return NaN;
  if (zoneRequired && m[8] !== 'Z') return NaN;
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return NaN;
  const fraction = m[7] ? Math.round(Number(m[7]) * 1000) : 0;
  return Date.UTC(year, month - 1, day, hour, minute, second) + fraction;
}

/** The feed's own times: ISO 8601 with a `Z`. Returns NaN when unreadable. */
function parseUtc(text) {
  return stampMs(text, true);
}

/** An OMM epoch: UTC, and CelesTrak writes it with no zone. Returns NaN when unreadable. */
function parseEpoch(text) {
  return stampMs(text, false);
}

/** Is this text a plain rocket name? The same rule is in `src/logic/skyFeed.ts` and `src/nightSky/astro/launches.ts`. */
function isPlainRocketName(text) {
  return (
    typeof text === 'string' &&
    text.length >= 1 &&
    text.length <= MAX_ROCKET_LENGTH &&
    PLAIN_ROCKET_NAME.test(text) &&
    !text.includes('  ')
  );
}

/** A value as a refusal may quote it: a text is cut, so that a stranger's long text is not carried into the notes. */
function shown(value) {
  const text = String(value);
  return text.length > MAX_TIME_CHARACTERS ? `${text.slice(0, MAX_TIME_CHARACTERS)}…` : text;
}

/** One of the feed's own times, none longer than the limit. A text that is too long is unreadable. */
function parseShortUtc(text) {
  return typeof text === 'string' && text.length > MAX_TIME_CHARACTERS ? NaN : parseUtc(text);
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * One satellite's orbit record, against the rules for its kind.
 *
 * @returns null when it passes, or `{ reason, detail }` with the first rule that failed.
 */
function ommProblem(satellite, generatedAtMs) {
  const problem = (reason, detail) => ({ reason, detail });
  const where = `satellite ${satellite.slug}`;
  const omm = satellite.omm;
  if (!isRecord(omm)) return problem('omm', `${where}: omm is not an object`);
  const ommLength = JSON.stringify(omm).length;
  if (ommLength > MAX_OMM_CHARACTERS) {
    return problem('ommTooLong', `${where}: omm has ${ommLength} characters, at most ${MAX_OMM_CHARACTERS}`);
  }
  if (typeof omm.OBJECT_NAME !== 'string') return problem('ommName', `${where}: OBJECT_NAME is not a string`);
  const epoch = parseEpoch(omm.EPOCH);
  if (Number.isNaN(epoch)) return problem('ommEpoch', `${where}: EPOCH ${String(omm.EPOCH)}`);
  for (const field of OMM_NUMBERS) {
    if (omm[field] === undefined) return problem('ommFieldMissing', `${where}: ${field} is missing`);
    if (!isFiniteNumber(omm[field])) return problem('ommFieldNotNumber', `${where}: ${field} is not a finite number`);
  }

  if (satellite.kind === 'station') {
    const wanted = Object.prototype.hasOwnProperty.call(STATION_INCLINATIONS, omm.NORAD_CAT_ID)
      ? STATION_INCLINATIONS[omm.NORAD_CAT_ID]
      : undefined;
    if (wanted === undefined) return problem('catalogueNumber', `${where}: NORAD_CAT_ID ${omm.NORAD_CAT_ID}`);
    if (omm.CLASSIFICATION_TYPE !== 'U') {
      return problem('classification', `${where}: CLASSIFICATION_TYPE ${String(omm.CLASSIFICATION_TYPE)}`);
    }
    if (omm.OBJECT_NAME.includes('[')) return problem('name', `${where}: OBJECT_NAME ${omm.OBJECT_NAME}`);
    if (epoch > generatedAtMs) return problem('epochInFuture', `${where}: EPOCH ${omm.EPOCH} is after generatedAt`);
    if (generatedAtMs - epoch > STATION_MAX_EPOCH_AGE_DAYS * DAY_MS) {
      return problem('epochTooOld', `${where}: EPOCH ${omm.EPOCH} is over ${STATION_MAX_EPOCH_AGE_DAYS} days old`);
    }
    if (!(omm.MEAN_MOTION >= STATION_MIN_MEAN_MOTION && omm.MEAN_MOTION <= STATION_MAX_MEAN_MOTION)) {
      return problem('meanMotion', `${where}: MEAN_MOTION ${omm.MEAN_MOTION}`);
    }
    if (!(omm.ECCENTRICITY >= 0 && omm.ECCENTRICITY < STATION_MAX_ECCENTRICITY)) {
      return problem('eccentricity', `${where}: ECCENTRICITY ${omm.ECCENTRICITY}`);
    }
    if (!(Math.abs(omm.INCLINATION - wanted) <= STATION_INCLINATION_TOLERANCE)) {
      return problem('inclination', `${where}: INCLINATION ${omm.INCLINATION}, wanted about ${wanted}`);
    }
    return null;
  }

  if (!(omm.MEAN_MOTION >= NEW_MIN_MEAN_MOTION && omm.MEAN_MOTION <= NEW_MAX_MEAN_MOTION)) {
    return problem('meanMotion', `${where}: MEAN_MOTION ${omm.MEAN_MOTION}`);
  }
  if (!(omm.ECCENTRICITY >= 0 && omm.ECCENTRICITY < NEW_MAX_ECCENTRICITY)) {
    return problem('eccentricity', `${where}: ECCENTRICITY ${omm.ECCENTRICITY}`);
  }
  if (
    epoch < generatedAtMs - NEW_EPOCH_DAYS_BEFORE * DAY_MS ||
    epoch > generatedAtMs + NEW_EPOCH_DAYS_AFTER * DAY_MS
  ) {
    return problem('epochRange', `${where}: EPOCH ${omm.EPOCH} is outside the window around generatedAt`);
  }
  return null;
}

/**
 * A satellite and its launch agree (decision of 20 Dec 2026). The job has never produced a file that
 * breaks these; they are a second lock, the same in `src/logic/skyFeed.ts`.
 *
 * - a `ship` or a `train` has a `launch`, and that launch's `satellite` is its slug;
 * - a `station` has no `launch`, and no launch's `satellite` is a station;
 * - a satellite that is `planned` has a launch whose status is `go` or `unsure`; one that is
 *   `flown` has a launch whose status is `flying` or `flown`;
 * - a launch that names a satellite is named back by it.
 *
 * Called when every reference is known to point at something in the file.
 *
 * @returns null when they agree, or `{ reason, detail }` with the first that does not
 */
function satelliteLaunchProblem(satellites, launches) {
  const problem = (reason, detail) => ({ reason, detail });
  const launchById = new Map(launches.map((launch) => [launch.id, launch]));
  const satelliteBySlug = new Map(satellites.map((satellite) => [satellite.slug, satellite]));
  for (const satellite of satellites) {
    const where = `satellite ${satellite.slug}`;
    if (satellite.kind === 'station') {
      if (satellite.launch !== undefined) return problem('stationLaunch', `${where}: a station has no launch`);
      continue;
    }
    if (satellite.launch === undefined) return problem('launchMissing', `${where}: a ${satellite.kind} has no launch`);
    const launch = launchById.get(satellite.launch);
    if (launch.satellite !== satellite.slug) {
      return problem('launchNotMutual', `${where}: launch ${launch.id} does not name it back`);
    }
    const statuses = satellite.liftoff === 'planned' ? PLANNED_STATUSES : FLOWN_STATUSES;
    if (!statuses.includes(launch.status)) {
      return problem('liftoffStatus', `${where}: ${satellite.liftoff} under launch ${launch.id}, which is ${launch.status}`);
    }
  }
  for (const launch of launches) {
    if (launch.satellite === undefined) continue;
    const satellite = satelliteBySlug.get(launch.satellite);
    if (satellite.kind === 'station') {
      return problem('stationNamed', `launch ${launch.id}: satellite ${launch.satellite} is a station`);
    }
    if (satellite.launch !== launch.id) {
      return problem('launchNotMutual', `launch ${launch.id}: satellite ${launch.satellite} names another launch`);
    }
  }
  return null;
}

/**
 * The file as text: the length rule, the parse, and then the object rules. This is what the job runs
 * on the very text it is about to write; the phone's `checkSkyFeedText` is its twin.
 *
 * @param text  the file's text, exactly as it is written or was downloaded
 * @returns the same as `validateFeed`, and `fileTooLong` or `notJson` before it
 */
function validateFeedText(text, nowMs) {
  const fail = (reason, detail) => ({ ok: false, reason, detail });
  if (typeof text !== 'string') return fail('notJson', 'the file is not text');
  if (text.length > MAX_FILE_CHARACTERS) {
    return fail('fileTooLong', `the file has ${text.length} characters, at most ${MAX_FILE_CHARACTERS}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('notJson', 'the file is not JSON');
  }
  return validateFeed(parsed, nowMs);
}

/**
 * @param feed  the parsed file
 * @param nowMs the clock, injected: the job's run instant, or the phone's clock
 * @returns `{ ok: true }`, or `{ ok: false, reason, detail }` with the first rule that failed.
 *          Reasons of `validateFeedText` too: fileTooLong, notJson. Reasons: notAnObject, version, generatedAt, launchesAt, shape, tooManySatellites,
 *          tooManyLaunches, id, duplicateId, rocket, rocketTooLong, rocketControlCharacter, rocketNotPlain, net,
 *          exact, status, country, slug, duplicateSlug, kind, magnitude, liftoff, launchRef,
 *          satelliteRef, launchMissing, launchNotMutual, stationLaunch, stationNamed, liftoffStatus, omm, ommName, ommEpoch, ommTooLong, ommFieldMissing, ommFieldNotNumber, and the
 *          orbit reasons: catalogueNumber, classification, name, epochInFuture, epochTooOld,
 *          meanMotion, eccentricity, inclination, epochRange.
 *          Unknown fields are ignored.
 */
function validateFeed(feed, nowMs) {
  const fail = (reason, detail) => ({ ok: false, reason, detail });
  if (!isRecord(feed)) return fail('notAnObject', 'the file is not an object');
  if (feed.version !== VERSION) return fail('version', `version ${String(feed.version)}, wanted ${VERSION}`);

  const generatedAt = parseShortUtc(feed.generatedAt);
  if (Number.isNaN(generatedAt) || generatedAt > nowMs + MAX_AHEAD_MS) {
    return fail('generatedAt', `generatedAt ${shown(feed.generatedAt)}`);
  }
  const launchesAt = parseShortUtc(feed.launchesAt);
  if (Number.isNaN(launchesAt) || launchesAt > nowMs + MAX_AHEAD_MS) {
    return fail('launchesAt', `launchesAt ${shown(feed.launchesAt)}`);
  }

  if (!Array.isArray(feed.satellites) || !Array.isArray(feed.launches)) {
    return fail('shape', 'satellites and launches must both be lists');
  }
  if (feed.satellites.length > MAX_SATELLITES) {
    return fail('tooManySatellites', `${feed.satellites.length} satellites, at most ${MAX_SATELLITES}`);
  }
  if (feed.launches.length > MAX_LAUNCHES) {
    return fail('tooManyLaunches', `${feed.launches.length} launches, at most ${MAX_LAUNCHES}`);
  }

  const ids = new Set();
  for (const launch of feed.launches) {
    if (!isRecord(launch)) return fail('shape', 'a launch is not an object');
    if (typeof launch.id !== 'string' || !ID.test(launch.id)) return fail('id', `id ${String(launch.id)}`);
    if (ids.has(launch.id)) return fail('duplicateId', `id ${launch.id} twice`);
    ids.add(launch.id);
    const where = `launch ${launch.id}`;
    if (typeof launch.rocket !== 'string') return fail('rocket', `${where}: rocket is not a string`);
    if (launch.rocket.length > MAX_ROCKET_LENGTH) {
      return fail('rocketTooLong', `${where}: rocket has ${launch.rocket.length} characters`);
    }
    if (CONTROL_CHARACTER.test(launch.rocket)) {
      return fail('rocketControlCharacter', `${where}: rocket holds a control character`);
    }
    if (launch.rocket !== '' && !isPlainRocketName(launch.rocket)) {
      return fail('rocketNotPlain', `${where}: rocket is not a plain name`);
    }
    if (Number.isNaN(parseShortUtc(launch.net))) return fail('net', `${where}: net ${shown(launch.net)}`);
    if (typeof launch.exact !== 'boolean') return fail('exact', `${where}: exact is not a boolean`);
    if (!STATUSES.includes(launch.status)) return fail('status', `${where}: status ${String(launch.status)}`);
    if (typeof launch.country !== 'string' || !COUNTRY.test(launch.country)) {
      return fail('country', `${where}: country ${String(launch.country)}`);
    }
    if (launch.satellite !== undefined && typeof launch.satellite !== 'string') {
      return fail('satelliteRef', `${where}: satellite is not a slug`);
    }
  }

  const slugs = new Set();
  for (const satellite of feed.satellites) {
    if (!isRecord(satellite)) return fail('shape', 'a satellite is not an object');
    if (typeof satellite.slug !== 'string' || !SLUG.test(satellite.slug)) {
      return fail('slug', `slug ${String(satellite.slug)}`);
    }
    if (slugs.has(satellite.slug)) return fail('duplicateSlug', `slug ${satellite.slug} twice`);
    slugs.add(satellite.slug);
    const where = `satellite ${satellite.slug}`;
    if (!KINDS.includes(satellite.kind)) return fail('kind', `${where}: kind ${String(satellite.kind)}`);
    if (
      !isFiniteNumber(satellite.magnitude) ||
      satellite.magnitude < MIN_MAGNITUDE ||
      satellite.magnitude > MAX_MAGNITUDE
    ) {
      return fail('magnitude', `${where}: magnitude ${String(satellite.magnitude)}`);
    }
    if (!LIFTOFFS.includes(satellite.liftoff)) return fail('liftoff', `${where}: liftoff ${String(satellite.liftoff)}`);
    if (satellite.launch !== undefined && typeof satellite.launch !== 'string') {
      return fail('launchRef', `${where}: launch is not an id`);
    }
  }

  for (const satellite of feed.satellites) {
    if (satellite.launch !== undefined && !ids.has(satellite.launch)) {
      return fail('launchRef', `satellite ${satellite.slug}: launch ${satellite.launch} is not in the file`);
    }
  }
  for (const launch of feed.launches) {
    if (launch.satellite !== undefined && !slugs.has(launch.satellite)) {
      return fail('satelliteRef', `launch ${launch.id}: satellite ${launch.satellite} is not in the file`);
    }
  }

  const agreement = satelliteLaunchProblem(feed.satellites, feed.launches);
  if (agreement) return fail(agreement.reason, agreement.detail);

  for (const satellite of feed.satellites) {
    const problem = ommProblem(satellite, generatedAt);
    if (problem) return fail(problem.reason, problem.detail);
  }
  return { ok: true };
}

module.exports = {
  validateFeed,
  validateFeedText,
  isPlainRocketName,
  ommProblem,
  parseUtc,
  parseEpoch,
  VERSION,
  MAX_SATELLITES,
  MAX_LAUNCHES,
  MAX_ROCKET_LENGTH,
  MAX_FILE_CHARACTERS,
  MAX_OMM_CHARACTERS,
  MAX_TIME_CHARACTERS,
  OMM_NUMBERS,
  STATION_INCLINATIONS,
  STATION_MAX_EPOCH_AGE_DAYS,
};
