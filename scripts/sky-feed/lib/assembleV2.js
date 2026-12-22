/**
 * The version 2 file, before its check (`docs/specs/ns-next-8-feed-v2.md`, "The job").
 *
 * A deep copy of the run's v1 feed object (after the bad satellites are left
 * out), as version 2, with the bright satellites after v1's satellites and an
 * empty comets list. So v1 and v2 always carry the same launches and stations.
 * The v1 object itself is never changed.
 *
 * @param v1Feed the run's v1 feed object
 * @param bright the bright records to publish (`lib/bright.js`)
 */
function assembleV2(v1Feed, bright) {
  const copy = JSON.parse(JSON.stringify(v1Feed));
  return {
    ...copy,
    version: 2,
    satellites: [...copy.satellites, ...JSON.parse(JSON.stringify(bright))],
    comets: [],
  };
}

module.exports = { assembleV2 };
