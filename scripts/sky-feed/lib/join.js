/**
 * Steps 4 and 5 of the job: joining a launch to its orbit.
 *
 * A launch's group is read from its mission name: `Starlink Group <a>-<b>` gives
 * `starlink-g<a>-<b>`. The name is used for this and never published. Among the
 * page's entries for that group (the file itself and its backups) the launch
 * looks at the one whose stated launch is nearest its `net`, and takes it on one
 * of two terms:
 *
 *   Not yet flown (`go`, `unsure`): when the entry is within ten minutes. Launch
 *   Library often gives the opening of the window and CelesTrak the moment SpaceX
 *   is aiming for, so the launch is then published with the entry's time.
 *
 *   Flown (`flying`, `flown`): only when Launch Library gives the lift-off to the
 *   second and the entry is within two minutes of it. A string is never shown on
 *   a guess at which opportunity it took.
 *
 * The join is a pure choice among the entries the job holds, so redoing it on
 * every run is what follows a slip: another slot when `net` moves to one, and
 * nothing when it moves beyond them all. It can only ever name a file the page
 * listed.
 */
const { parseUtc } = require('./validateFeed');
const { groupOfFile } = require('./prelaunchIndex');

const MINUTE_MS = 60000;
const DAY_MS = 86400000;

const NOT_YET_FLOWN_WITHIN_MS = 10 * MINUTE_MS;
const FLOWN_WITHIN_MS = 2 * MINUTE_MS;
/** Only launches no more than four days ahead are joined. */
const MAX_DAYS_AHEAD = 4;
const NOT_YET_FLOWN = ['go', 'unsure'];
const FLOWN = ['flying', 'flown'];
const TO_THE_SECOND = 0;
const SINGLE_ENDING = ' SINGLE';

/** `Starlink Group 31-3 (Starship Flight 16)` gives `starlink-g31-3`; no group gives null. */
function groupOf(missionName) {
  const m = typeof missionName === 'string' ? /Starlink Group (\d+)-(\d+)/.exec(missionName) : null;
  return m ? `starlink-g${m[1]}-${m[2]}` : null;
}

/**
 * @param launch  a kept launch: `{ status, netMs, precision, missionName, noSatellite }`
 * @param entries the pre-launch entries the job holds: `[{ file, launch }]`
 * @param nowMs   the run instant
 * @returns `{ file, slug, netMs }`, the file to take the orbit from, the satellite's slug and
 *          the lift-off to publish; or null when the launch gets no satellite.
 */
function chooseEntry(launch, entries, nowMs) {
  if (launch.noSatellite) return null;
  const notYetFlown = NOT_YET_FLOWN.includes(launch.status);
  const flown = FLOWN.includes(launch.status);
  if (!notYetFlown && !flown) return null;
  if (launch.netMs - nowMs > MAX_DAYS_AHEAD * DAY_MS) return null;
  const group = groupOf(launch.missionName);
  if (group === null) return null;

  let nearest = null;
  for (const entry of entries) {
    if (groupOfFile(entry.file) !== group) continue;
    const statedMs = parseUtc(entry.launch);
    if (Number.isNaN(statedMs)) continue;
    const apart = Math.abs(statedMs - launch.netMs);
    if (nearest === null || apart < nearest.apart) nearest = { file: entry.file, statedMs, apart };
  }
  if (nearest === null) return null;

  if (notYetFlown) {
    if (nearest.apart > NOT_YET_FLOWN_WITHIN_MS) return null;
    return { file: nearest.file, slug: group, netMs: nearest.statedMs };
  }
  if (launch.precision !== TO_THE_SECOND) return null;
  if (nearest.apart > FLOWN_WITHIN_MS) return null;
  return { file: nearest.file, slug: group, netMs: launch.netMs };
}

/** Of a file's records, the one whose `OBJECT_NAME` ends in ` SINGLE`; none gives null. */
function singleRecord(records) {
  if (!Array.isArray(records)) return null;
  for (const record of records) {
    if (
      record !== null &&
      typeof record === 'object' &&
      typeof record.OBJECT_NAME === 'string' &&
      record.OBJECT_NAME.endsWith(SINGLE_ENDING)
    ) {
      return record;
    }
  }
  return null;
}

module.exports = { groupOf, chooseEntry, singleRecord, MAX_DAYS_AHEAD };
