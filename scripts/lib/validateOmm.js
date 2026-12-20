/**
 * The one validator for an orbit record (a CelesTrak OMM object), shared by
 * scripts/refresh-orbit-data.js and the tests.
 *
 * It exists because a mirror once served `ISS [Segment 05]`, classification `C`,
 * and a Tiangong set dated four days in the future: neither was the standard
 * element set, and both would have predicted passes that never happen. A record
 * is accepted only when every rule below holds.
 */

/** The satellites Night sky follows. `magnitude` and `labelKey` are written into the snapshot. */
const SATELLITES = [
  { noradId: 25544, slug: 'iss', labelKey: 'sat.iss', magnitude: -3.5, inclination: 51.64 },
  { noradId: 48274, slug: 'tiangong', labelKey: 'sat.tiangong', magnitude: -2.0, inclination: 41.47 },
];

const DAY_MS = 86400000;
const MAX_EPOCH_AGE_DAYS = 5;
const MIN_MEAN_MOTION = 15.3;
const MAX_MEAN_MOTION = 15.8;
const MAX_ECCENTRICITY = 0.01;
const INCLINATION_TOLERANCE = 0.5;

/** An OMM epoch is UTC and usually carries no zone suffix. Returns NaN when unreadable. */
function epochMs(epoch) {
  if (typeof epoch !== 'string' || epoch === '') return NaN;
  return Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(epoch) ? epoch : `${epoch}Z`);
}

/**
 * @param record   the OMM object as fetched
 * @param expected `{ noradId, inclination }` for the satellite asked for
 * @param nowMs    the clock, injected: the instant of the fetch
 * @returns `{ ok: true }`, or `{ ok: false, reason, detail }` with the first rule that failed.
 *          Reasons: notAnObject, catalogueNumber, classification, name, epochUnreadable,
 *          epochInFuture, epochTooOld, meanMotion, eccentricity, inclination.
 */
function validateOmm(record, expected, nowMs) {
  const fail = (reason, detail) => ({ ok: false, reason, detail });
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return fail('notAnObject', 'the record is not an object');
  }
  if (Number(record.NORAD_CAT_ID) !== expected.noradId) {
    return fail('catalogueNumber', `NORAD_CAT_ID ${record.NORAD_CAT_ID}, wanted ${expected.noradId}`);
  }
  if (record.CLASSIFICATION_TYPE !== 'U') {
    return fail('classification', `CLASSIFICATION_TYPE ${record.CLASSIFICATION_TYPE}, wanted U`);
  }
  if (typeof record.OBJECT_NAME !== 'string' || record.OBJECT_NAME.includes('[')) {
    return fail('name', `OBJECT_NAME ${record.OBJECT_NAME}`);
  }
  const epoch = epochMs(record.EPOCH);
  if (Number.isNaN(epoch)) return fail('epochUnreadable', `EPOCH ${record.EPOCH}`);
  if (epoch > nowMs) return fail('epochInFuture', `EPOCH ${record.EPOCH} is after the fetch`);
  if (nowMs - epoch > MAX_EPOCH_AGE_DAYS * DAY_MS) {
    return fail('epochTooOld', `EPOCH ${record.EPOCH} is more than ${MAX_EPOCH_AGE_DAYS} days old`);
  }
  const meanMotion = Number(record.MEAN_MOTION);
  if (!(meanMotion >= MIN_MEAN_MOTION && meanMotion <= MAX_MEAN_MOTION)) {
    return fail('meanMotion', `MEAN_MOTION ${record.MEAN_MOTION}`);
  }
  const eccentricity = Number(record.ECCENTRICITY);
  if (!(eccentricity >= 0 && eccentricity < MAX_ECCENTRICITY)) {
    return fail('eccentricity', `ECCENTRICITY ${record.ECCENTRICITY}`);
  }
  const inclination = Number(record.INCLINATION);
  if (!(Math.abs(inclination - expected.inclination) <= INCLINATION_TOLERANCE)) {
    return fail('inclination', `INCLINATION ${record.INCLINATION}, wanted about ${expected.inclination}`);
  }
  return { ok: true };
}

module.exports = { validateOmm, epochMs, SATELLITES, MAX_EPOCH_AGE_DAYS };
