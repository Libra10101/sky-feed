/**
 * Steps 2 and 6 of the job, and the file itself: what is published.
 *
 * This is the one place a published launch or satellite is made, so it is the
 * place decision 9 is kept: a launch is written out field by field, its rocket
 * name comes through the job's own list, and its mission name is not among the
 * fields.
 */
const { parseEpoch, parseUtc, VERSION } = require('./validateFeed');
const { isoSeconds } = require('./launchLibrary');
const { ROCKETS, SHIP_ROCKET, shownName, notedNames } = require('./rockets');

const HOUR_MS = 3600000;

/** Decision 8: assumed, and kept here so they change without an app update. */
const SHIP_HOURS = 20;
const SHIP_MAGNITUDE = 1.0;
const TRAIN_MAGNITUDE = 2.0;
/** Decision 7: a new string is followed for its first two days only. */
const LIFE_HOURS = 48;
const FLOWN = ['flying', 'flown'];

/** `ship` when the rocket is Starship and lift-off is still to come or was less than 20 hours ago. */
function kindOf(rocketName, liftoffMs, nowMs) {
  return rocketName === SHIP_ROCKET && nowMs - liftoffMs < SHIP_HOURS * HOUR_MS ? 'ship' : 'train';
}

function magnitudeOf(kind) {
  return kind === 'ship' ? SHIP_MAGNITUDE : TRAIN_MAGNITUDE;
}

/** Never promise a launch that has not happened: `planned` until it is `flying` or `flown`. */
function liftoffOf(status) {
  return FLOWN.includes(status) ? 'flown' : 'planned';
}

/** A record is done with 48 hours after its epoch. One with no readable epoch is done with at once. */
function outlived(record, nowMs) {
  const epoch = parseEpoch(record && record.EPOCH);
  return Number.isNaN(epoch) || nowMs - epoch > LIFE_HOURS * HOUR_MS;
}

/** A record with no readable epoch has not aged out: it was never usable, and the notes must say so. */
function epochUnreadable(record) {
  return Number.isNaN(parseEpoch(record && record.EPOCH));
}

function stationSatellite(station) {
  return { slug: station.slug, kind: 'station', magnitude: station.magnitude, liftoff: 'flown', omm: station.omm };
}

/**
 * The file from a fresh Launch Library answer.
 *
 * @param nowMs    the run instant: `generatedAt` and `launchesAt`
 * @param stations `[{ slug, magnitude, omm }]`, the stations' last good records
 * @param launches the kept launches, in time order (`launchLibrary.keepLaunches`)
 * @param joins    a Map from launch id to `{ slug, netMs, record }` for the launches that got an orbit
 * @param rockets  the list of rocket names; the tests hand in a shorter one
 * @returns `{ feed, unknownRockets, problems }`; `unknownRockets` is cut to what the notes may hold
 *          (`rockets.notedNames`); `problems` names each satellite left out because
 *          its record's epoch cannot be read
 */
function assembleFeed({ nowMs, stations, launches, joins, rockets = ROCKETS }) {
  const satellites = stations.map(stationSatellite);
  const taken = new Set(satellites.map((s) => s.slug));
  const unknown = new Set();
  const problems = [];
  const published = [];

  for (const launch of launches) {
    const rocket = shownName(launch.rocketName, rockets);
    if (rocket === '' && launch.rocketName !== '') unknown.add(launch.rocketName);

    let join = joins.get(launch.id);
    if (join && (launch.status === 'failed' || launch.noSatellite)) join = undefined;
    if (join && epochUnreadable(join.record)) {
      problems.push(`Left out: ${join.slug}: the EPOCH of its record cannot be read.`);
      join = undefined;
    }
    if (join && (outlived(join.record, nowMs) || taken.has(join.slug))) join = undefined;

    const liftoffMs = join ? join.netMs : launch.netMs;
    const entry = {
      id: launch.id,
      rocket,
      net: isoSeconds(liftoffMs),
      exact: launch.precision === 0 || launch.precision === 1,
      status: launch.status,
      country: launch.country,
    };
    if (join) {
      const kind = kindOf(launch.rocketName, liftoffMs, nowMs);
      entry.satellite = join.slug;
      taken.add(join.slug);
      satellites.push({
        slug: join.slug,
        kind,
        magnitude: magnitudeOf(kind),
        launch: launch.id,
        liftoff: liftoffOf(launch.status),
        omm: join.record,
      });
    }
    published.push(entry);
  }

  const stamp = isoSeconds(nowMs);
  return {
    feed: { version: VERSION, generatedAt: stamp, launchesAt: stamp, satellites, launches: published },
    unknownRockets: notedNames(unknown),
    problems,
  };
}

/**
 * The file when Launch Library did not answer: fresh stations, the launches
 * already held and their old `launchesAt`. The held satellites still age: one
 * goes 48 hours after its epoch, and a ship becomes a string after 20 hours.
 *
 * A held launch is written out again field by field, and its rocket name is kept
 * only while it is still a name on the list.
 *
 * @param held the file as last published, or null when there is none
 */
function assembleHeld({ nowMs, stations, held, rockets = ROCKETS }) {
  const satellites = stations.map(stationSatellite);
  const taken = new Set(satellites.map((s) => s.slug));
  const heldLaunches = held && Array.isArray(held.launches) ? held.launches : [];
  const heldSatellites = held && Array.isArray(held.satellites) ? held.satellites : [];
  const shown = new Set(Object.keys(rockets).map((name) => shownName(name, rockets)));
  const launches = heldLaunches
    .filter((l) => l !== null && typeof l === 'object')
    .map((l) => {
      const launch = {
        id: l.id,
        rocket: shown.has(l.rocket) ? l.rocket : '',
        net: l.net,
        exact: l.exact,
        status: l.status,
        country: l.country,
      };
      if (l.satellite !== undefined) launch.satellite = l.satellite;
      return launch;
    });

  for (const satellite of heldSatellites) {
    if (satellite === null || typeof satellite !== 'object' || satellite.kind === 'station') continue;
    const launch = launches.find((l) => l.id === satellite.launch);
    if (!launch || launch.status === 'failed' || taken.has(satellite.slug) || outlived(satellite.omm, nowMs)) continue;
    const kind = kindOf(launch.rocket, parseUtc(launch.net), nowMs);
    taken.add(satellite.slug);
    satellites.push({
      slug: satellite.slug,
      kind,
      magnitude: magnitudeOf(kind),
      launch: launch.id,
      liftoff: satellite.liftoff,
      omm: satellite.omm,
    });
  }
  for (const launch of launches) {
    if (launch.satellite !== undefined && !satellites.some((s) => s.slug === launch.satellite && s.kind !== 'station')) {
      delete launch.satellite;
    }
  }

  return {
    version: VERSION,
    generatedAt: isoSeconds(nowMs),
    launchesAt: held ? held.launchesAt : undefined,
    satellites,
    launches,
  };
}

module.exports = {
  assembleFeed,
  assembleHeld,
  kindOf,
  magnitudeOf,
  liftoffOf,
  outlived,
  SHIP_HOURS,
  SHIP_MAGNITUDE,
  TRAIN_MAGNITUDE,
  LIFE_HOURS,
};
