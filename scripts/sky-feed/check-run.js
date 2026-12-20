#!/usr/bin/env node
/**
 * Fails the scheduled run when the job's notes say it failed.
 *
 *   node scripts/sky-feed/check-run.js <folder>
 *
 * `build-feed.js` exits 0 whenever it wrote its notes, so that they are published;
 * this is the step after the publishing that makes a failed run visible. It exits 1 when
 * `<folder>/job-state.json` says `failed`, and also when the notes are missing or
 * unreadable, because a run that left no notes did not go well either. It asks
 * nothing of anyone and writes nothing.
 */
const fs = require('fs');
const path = require('path');

const NOTES_FILE = 'job-state.json';

/**
 * @param readNotes `() => string`, throwing when the notes are not there
 * @returns `{ ok, message }`
 */
function check(readNotes) {
  let notes;
  try {
    notes = JSON.parse(readNotes());
  } catch (err) {
    return { ok: false, message: `The job's notes cannot be read (${err instanceof Error ? err.message : String(err)}).` };
  }
  if (notes === null || typeof notes !== 'object' || typeof notes.failed !== 'boolean') {
    return { ok: false, message: "The job's notes do not say whether the run failed." };
  }
  const problems = Array.isArray(notes.problems) ? notes.problems.filter((p) => typeof p === 'string') : [];
  if (notes.failed) {
    return { ok: false, message: [`The run of ${String(notes.ranAt)} failed.`, ...problems].join('\n') };
  }
  return { ok: true, message: [`The run of ${String(notes.ranAt)} went well.`, ...problems].join('\n') };
}

function main(argv) {
  const folder = argv[0];
  if (typeof folder !== 'string' || folder === '') {
    console.error('Usage: node scripts/sky-feed/check-run.js <folder>');
    return 1;
  }
  const result = check(() => fs.readFileSync(path.join(folder, NOTES_FILE), 'utf8'));
  (result.ok ? console.log : console.error)(result.message);
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2));
}

module.exports = { check, main, NOTES_FILE };
