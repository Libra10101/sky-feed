#!/usr/bin/env node
/**
 * The sky feed job: one run. Ask, join, assemble, check, write.
 *
 *   node scripts/sky-feed/build-feed.js <folder> [<second folder>]
 *
 * It writes two files into <folder>:
 *
 *   sky-feed.json    the one small public file every phone reads (version 1).
 *                    Written only when it passes lib/validateFeed.js.
 *   job-state.json   the job's own notes. Written on every run, whatever happened.
 *
 * Given a second folder, it then writes the version 2 file there too
 * (`docs/specs/ns-next-8-feed-v2.md`): only after the v1 file is written, from a
 * copy of the same feed with the bright satellites added (lib/bright.js). Nothing
 * about version 2 ever fails the run or changes the v1 file: its problems go into
 * the notes as `v2Problems`. With one folder nothing of version 2 happens.
 *
 * It exits 0 whatever happened to the run, so that the step after it publishes
 * the notes: the notes are what make the job keep quiet towards CelesTrak on the
 * next run. Whether the run failed is in the notes, and `check-run.js` turns
 * that into an exit code.
 *
 * The one exception: when the notes themselves could not be written it exits 1.
 * There is then nothing to publish, and the notes of the run before, still in
 * the folder, would otherwise speak for this run.
 *
 * The sources' rules bind this script:
 *   Launch Library 2: one request per run.
 *   CelesTrak: no address more than once in two hours; on any answer that is not
 *   an HTTP 200, nothing more in this run nor for 24 hours (lib/celestrak.js).
 * It is meant to run on a schedule, every 30 minutes, in one place. Do not run it
 * in a loop and do not run it by hand to "see if it works": the tests do that,
 * on recorded answers, with no network.
 *
 * `run` takes its fetch, its clock and its disk as parameters. Nothing under
 * scripts/sky-feed/ reads the time or the network any other way; the last lines
 * of this file are the one place the real ones are handed in.
 */
const { SATELLITES } = require('../lib/validateOmm');
const { launchesUrl, readAnswer, isReadable, keepLaunches, isoSeconds } = require('./lib/launchLibrary');
const { ask, keepQuietUntil, readStation, readFile, stationUrl, fileUrl, PAGE_URL, MIN_GAP_MS } = require('./lib/celestrak');
const { readIndex, listsAnyFile, groupOfFile } = require('./lib/prelaunchIndex');
const { chooseEntry, singleRecord } = require('./lib/join');
const { assembleFeed, assembleHeld } = require('./lib/assemble');
const { validateFeedText, ommProblem, parseUtc } = require('./lib/validateFeed');
const { ROCKETS, notedText, notedNames } = require('./lib/rockets');
const { askBright, loadHeldBright } = require('./lib/bright');
const { assembleV2 } = require('./lib/assembleV2');
const { validateFeedV2Text, feedV2ToFile } = require('./lib/validateFeedV2');

const FEED_FILE = 'sky-feed.json';
const NOTES_FILE = 'job-state.json';
const NOTES_VERSION = 1;
const DAY_MS = 86400000;
/** How long the notes remember that an address was asked. Only the last two hours bind. */
const REMEMBER_ASKED_DAYS = 7;
/**
 * How long one run may go on asking, and how long one request may take. They
 * belong together: a request may begin a moment inside the budget and take its
 * whole timeout, so a run is done asking within their sum, 140 seconds, which
 * leaves the scheduled job's five minutes room to write and publish the notes.
 * A run that is killed writes no notes, and forgets what it asked.
 */
const RUN_BUDGET_MS = 120000;
const REQUEST_TIMEOUT_MS = 20000;
/**
 * What the notes may hold of problems. The notes are public once the file is
 * live, and a problem line quotes what went wrong: a refused record's name or
 * epoch, an address, a disk's own words. That is somebody else's text, of any
 * length. So each line is cut to 200 characters, the job's own lines being
 * shorter than that, and the notes hold 20 lines at most.
 */
const MAX_NOTED_PROBLEM_LENGTH = 200;
const MAX_NOTED_PROBLEMS = 20;
const CUT_MARK = '…';

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function emptyNotes() {
  return {
    version: NOTES_VERSION,
    ranAt: null,
    failed: false,
    fileWritten: false,
    problems: [],
    launchLibrary: { askedAt: null, status: null },
    celestrak: { nextAllowedAt: null, asked: {}, stations: {}, entriesAt: null, entries: [], files: {} },
    unknownRockets: [],
  };
}

/**
 * The problems of a run as the notes may hold them. Every line that reaches the
 * notes comes through here, whatever added it: no control character, 200 whole
 * characters at most with a mark where a line was cut, and 20 lines at most,
 * the last of them saying how many more there were.
 *
 * @param problems the run's problems, in the order they were met
 */
function notedProblems(problems) {
  const lines = [];
  for (const problem of problems) {
    if (typeof problem !== 'string') continue;
    const characters = Array.from(notedText(problem, MAX_NOTED_PROBLEM_LENGTH + 1));
    if (characters.length === 0) continue;
    lines.push(
      characters.length > MAX_NOTED_PROBLEM_LENGTH
        ? `${characters.slice(0, MAX_NOTED_PROBLEM_LENGTH - 1).join('')}${CUT_MARK}`
        : characters.join(''),
    );
  }
  if (lines.length <= MAX_NOTED_PROBLEMS) return lines;
  const kept = MAX_NOTED_PROBLEMS - 1;
  return [...lines.slice(0, kept), `And ${lines.length - kept} more problems, which are not listed here.`];
}

/**
 * Can the notes of the run before be relied on? Returns null when they can, or
 * what is wrong with them.
 *
 * The notes are what keep the job quiet towards CelesTrak: the back-off after a
 * refusal and the time each address was last asked live nowhere else. Notes that
 * are not JSON, that are of another version, or in which any of that cannot be
 * read may have lost either, and `run` then asks CelesTrak nothing for two hours.
 * `loadNotes` still keeps whatever it can read of them.
 */
function notesProblem(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'they are not JSON';
  }
  if (!isRecord(parsed)) return 'they are not an object';
  if (parsed.version !== NOTES_VERSION) return `they are not version ${NOTES_VERSION} of the notes`;
  const celestrak = parsed.celestrak;
  if (!isRecord(celestrak)) return 'their celestrak part is missing';
  if (celestrak.nextAllowedAt !== null && Number.isNaN(parseUtc(celestrak.nextAllowedAt))) {
    return 'their nextAllowedAt cannot be read';
  }
  if (!isRecord(celestrak.asked)) return 'their list of asked addresses is missing';
  for (const last of Object.values(celestrak.asked)) {
    if (!isRecord(last) || Number.isNaN(parseUtc(last.at))) return 'when an address was last asked cannot be read';
  }
  if (!isRecord(celestrak.stations) || !Array.isArray(celestrak.entries) || !isRecord(celestrak.files)) {
    return 'their held records are not in their shape';
  }
  return null;
}

/**
 * How a disk refused to open a file. "Not there" is how every disk says it on a
 * first run, and a refusal that names nothing is taken for that. Any other named
 * refusal (no permission, a folder in its place) means the file exists and this
 * run cannot see it.
 */
function refusal(err) {
  return err !== null && typeof err === 'object' && typeof err.code === 'string' ? err.code : 'ENOENT';
}

/**
 * The file as last published, as text.
 *
 * @returns `{ there, text }`. `there` is whether a file is in the folder at all, readable or not:
 *          it is what tells a run whose notes are missing that runs came before it.
 */
function readPublished(readText) {
  try {
    const text = readText(FEED_FILE);
    return { there: true, text: typeof text === 'string' ? text : '' };
  } catch (err) {
    return { there: refusal(err) !== 'ENOENT', text: '' };
  }
}

/**
 * Reads the notes of the run before.
 *
 * @param publishedThere is the published file in the folder (`readPublished`)?
 * @returns `{ text, problem }`. Notes that are not there at all, with no published file either (the
 *          very first run), are an empty text and no problem. Notes that are missing while the
 *          published file is there were lost, and whatever they held of CelesTrak with them: a
 *          problem. So are notes that are there and cannot be opened, or cannot be relied on.
 */
function readNotes(readText, publishedThere) {
  let text;
  try {
    text = readText(NOTES_FILE);
  } catch (err) {
    const code = refusal(err);
    if (code !== 'ENOENT') {
      const named = code.replace(/[^A-Za-z0-9_]/g, '').slice(0, 24);
      return { text: '', problem: `are there but could not be opened (${named})` };
    }
    return { text: '', problem: publishedThere ? `are missing, though ${FEED_FILE} is there: this is not a first run` : null };
  }
  if (typeof text !== 'string') return { text: '', problem: 'are there but cannot be relied on: they are not text' };
  const problem = notesProblem(text);
  return { text, problem: problem === null ? null : `are there but cannot be relied on: ${problem}` };
}

/**
 * The notes of the run before, read defensively: whatever is not in its shape is
 * dropped, so that a damaged file cannot crash the job. Whether anything was
 * dropped that the job's politeness rests on is `notesProblem`'s to say.
 */
function loadNotes(text) {
  const notes = emptyNotes();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return notes;
  }
  if (!isRecord(parsed) || !isRecord(parsed.celestrak)) return notes;
  const from = parsed.celestrak;
  const to = notes.celestrak;
  if (!Number.isNaN(parseUtc(from.nextAllowedAt))) to.nextAllowedAt = from.nextAllowedAt;
  if (isRecord(from.asked)) {
    for (const [url, last] of Object.entries(from.asked)) {
      if (isRecord(last) && !Number.isNaN(parseUtc(last.at))) {
        to.asked[url] = { at: last.at, status: Number(last.status) || 0 };
      }
    }
  }
  if (isRecord(from.stations)) {
    for (const satellite of SATELLITES) {
      if (isRecord(from.stations[satellite.slug])) to.stations[satellite.slug] = from.stations[satellite.slug];
    }
  }
  if (Array.isArray(from.entries)) {
    to.entries = from.entries.filter(
      (e) => isRecord(e) && groupOfFile(e.file) !== null && !Number.isNaN(parseUtc(e.launch)),
    );
    if (!Number.isNaN(parseUtc(from.entriesAt))) to.entriesAt = from.entriesAt;
  }
  if (isRecord(from.files)) {
    for (const [file, records] of Object.entries(from.files)) {
      if (groupOfFile(file) !== null && Array.isArray(records)) to.files[file] = records;
    }
  }
  // Version 2's held bright records: an additive part, so the notes stay version 1.
  if (isRecord(from.bright)) to.bright = loadHeldBright(from.bright);
  if (Array.isArray(parsed.unknownRockets)) notes.unknownRockets = notedNames(parsed.unknownRockets);
  return notes;
}

/** The file as last published: where the held launches and their `launchesAt` come from. */
function loadHeld(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.launches) || !Array.isArray(parsed.satellites)) return null;
  return parsed;
}

/**
 * The run's budget of time for asking, as the function every request is cleared
 * through. Once the budget is spent it says so in the notes, once, marks the run
 * failed, and from then on nothing more is asked: the run carries on with what
 * it holds and writes the file and the notes.
 *
 * @param startedMs the run instant
 * @returns `(atMs) => boolean`: is the budget spent at this reading of the clock?
 */
function budget(state, startedMs) {
  let said = false;
  return (atMs) => {
    if (atMs - startedMs < RUN_BUDGET_MS) return false;
    if (!said) {
      said = true;
      state.failed = true;
      state.problems.push(
        `The run's ${RUN_BUDGET_MS / 1000} seconds for asking were spent before everything due was asked. ` +
          'Nothing more is asked in this run; what was not asked is asked by a later one.',
      );
    }
    return true;
  };
}

/** Step 1. Returns the kept launches, or null when Launch Library gave no usable answer. */
async function askLaunchLibrary(notes, run, fetchImpl, nowMs) {
  // Not asked at all when the budget is already gone; the notes say why, and the held launches stand.
  if (run.outOfTime(run.now())) return null;
  const url = launchesUrl(nowMs);
  let status = 0;
  let body = '';
  try {
    const response = await fetchImpl(url);
    status = Number(response && response.status) || 0;
    if (status === 200) body = await response.text();
  } catch {
    status = 0;
  }
  notes.launchLibrary = { askedAt: isoSeconds(nowMs), status };
  if (status !== 200) {
    run.failed = true;
    run.problems.push(`Launch Library: ${status === 0 ? 'no answer' : `HTTP ${status}`}. The held launches are published.`);
    return null;
  }
  const results = readAnswer(body);
  if (results === null) {
    run.failed = true;
    run.problems.push('Launch Library: the answer is not a list of launches. The held launches are published.');
    return null;
  }
  // An empty list is an honest "nothing this week", and so is a list the rules leave nothing of.
  // A list of which nothing can even be read is an answer the job no longer understands.
  if (results.length > 0 && !results.some(isReadable)) {
    run.failed = true;
    run.problems.push(
      `Launch Library: none of its ${results.length} launches can be read (id, net, net_precision, status). ` +
        'The held launches are published.',
    );
    return null;
  }
  return keepLaunches(results, nowMs);
}

/** Steps 3 and 7: the two stations and the supplemental page, each when its turn has come. */
async function askCelestrak(notes, run, fetchImpl, nowMs) {
  const celestrak = notes.celestrak;
  for (const satellite of SATELLITES) {
    const body = await ask(celestrak, run, stationUrl(satellite.noradId), fetchImpl, nowMs);
    if (body === null) continue;
    const read = readStation(body, satellite, nowMs);
    // A record `validateOmm` accepts may still break the file checker's own record rules (its size, for
    // one). Held, it would be left out of every file and fail every run until CelesTrak's record changed
    // (verify round 4, finding 2). It is judged here as the file would judge it, at the file's own instant.
    const refused = read.ok
      ? ommProblem({ slug: satellite.slug, kind: 'station', omm: read.omm }, parseUtc(isoSeconds(nowMs)))
      : null;
    if (read.ok && refused === null) {
      celestrak.stations[satellite.slug] = read.omm;
    } else {
      run.failed = true;
      const why = read.ok ? `record rejected by the file's check (${refused.reason}): ${refused.detail}` : read.why;
      run.problems.push(`CelesTrak: ${satellite.slug}: ${why}. Its last good record is kept.`);
    }
  }
  const page = await ask(celestrak, run, PAGE_URL, fetchImpl, nowMs);
  if (page !== null) {
    if (listsAnyFile(page)) {
      celestrak.entries = readIndex(page);
      celestrak.entriesAt = isoSeconds(nowMs);
    } else {
      // A 200, so no back-off; but not the page either. What it does not list means nothing.
      run.failed = true;
      run.problems.push(
        'CelesTrak: the supplemental page answered 200 but lists no data file at all. ' +
          `The pre-launch entries already held${celestrak.entriesAt === null ? '' : ` (read ${celestrak.entriesAt})`} are kept.`,
      );
    }
  }
}

/** Steps 4 and 5: for each kept launch, the entry that fits it now and that file's ` SINGLE` record. */
async function joinLaunches(notes, run, launches, fetchImpl, nowMs) {
  const celestrak = notes.celestrak;
  const joins = new Map();
  for (const launch of launches) {
    const choice = chooseEntry(launch, celestrak.entries, nowMs);
    if (choice === null) continue;
    const body = await ask(celestrak, run, fileUrl(choice.file), fetchImpl, nowMs);
    if (body !== null) {
      const records = readFile(body);
      if (records === null) {
        delete celestrak.files[choice.file];
        run.problems.push(`CelesTrak: ${choice.file}: the answer is not a list of records.`);
      } else {
        celestrak.files[choice.file] = records;
      }
    }
    const record = singleRecord(celestrak.files[choice.file]);
    if (record === null) continue;
    joins.set(launch.id, { slug: choice.slug, netMs: choice.netMs, record });
  }
  return joins;
}

/**
 * One bad orbit record must not hold back the whole file: a satellite whose
 * record the checker would refuse is left out, and said so in the notes. The run
 * is marked failed (Kennett, 20 Dec 2026), so that a record that stays bad
 * reaches GitHub's email and is not only a line in public notes.
 */
function leaveOutBadSatellites(feed, run) {
  const generatedAt = parseUtc(feed.generatedAt);
  const out = new Set();
  feed.satellites = feed.satellites.filter((satellite) => {
    const problem = ommProblem(satellite, generatedAt);
    if (problem === null) return true;
    out.add(satellite.slug);
    run.failed = true;
    run.problems.push(`Left out (${problem.reason}): ${problem.detail}`);
    return false;
  });
  for (const launch of feed.launches) {
    if (launch.satellite !== undefined && out.has(launch.satellite)) delete launch.satellite;
  }
}

/**
 * Version 2, after v1 is done: the bright asks, the v2 file and its check. Every problem goes into
 * `v2Problems`; nothing here touches the run's `failed` or `problems`, or the v1 file.
 *
 * @param v1Feed the run's v1 feed object, or null when it could not be assembled
 */
async function writeV2({ v1Feed, notes, fetchImpl, now, nowMs, v2, v2Problems }) {
  if (v1Feed === null) {
    v2Problems.push('The v2 file was not written: the v1 feed could not be assembled in this run.');
    return;
  }
  // The bright asks share the run's budget, measured from the run instant, under their own state.
  const brightState = { failed: false, problems: [], now };
  brightState.outOfTime = budget(brightState, nowMs);
  try {
    const bright = await askBright({ celestrak: notes.celestrak, state: brightState, fetchImpl, nowMs });
    const assembled = assembleV2(v1Feed, bright);
    const verdict = validateFeedV2Text(`${JSON.stringify(assembled)}\n`, nowMs);
    if (!verdict.ok) {
      v2Problems.push(`The v2 file was not written: it does not pass the v2 check (${verdict.reason}): ${verdict.detail}`);
      return;
    }
    for (const d of verdict.dropped) v2Problems.push(`v2: left out ${d.record} (${d.reason}).`);
    for (const id of verdict.unlinked) v2Problems.push(`v2: launch ${id} is published without its satellite.`);
    v2.writeText(FEED_FILE, `${JSON.stringify(feedV2ToFile(verdict.feed))}\n`);
  } finally {
    v2Problems.unshift(...brightState.problems);
  }
}

function tidyNotes(notes, nowMs) {
  const celestrak = notes.celestrak;
  for (const [url, last] of Object.entries(celestrak.asked)) {
    if (nowMs - parseUtc(last.at) > REMEMBER_ASKED_DAYS * DAY_MS) delete celestrak.asked[url];
  }
  const listed = new Set(celestrak.entries.map((entry) => entry.file));
  for (const file of Object.keys(celestrak.files)) {
    if (!listed.has(file)) delete celestrak.files[file];
  }
}

/**
 * One run of the job.
 *
 * @param fetchImpl `(url) => Promise<{ status, text() }>`
 * @param now       `() => milliseconds`. Its first reading is the run instant, which every time in
 *                  the file is worked out from. It is read again before each request, for the
 *                  run's budget and for the instant the notes record a CelesTrak address as asked.
 * @param readText  `(name) => string`, throwing when the file is not there
 * @param writeText `(name, text) => void`
 * @param rockets   the list of rocket names; the tests hand in a shorter one
 * @param v2        the second folder, `{ readText, writeText }`, optional: without it nothing of
 *                  version 2 happens, and the notes hold no `v2Problems`
 * @returns `{ failed, fileWritten, notesWritten, feed, notes }`. It does not throw, unless the clock
 *          itself does.
 */
async function run({ fetchImpl, now, readText, writeText, rockets = ROCKETS, v2 }) {
  const nowMs = now();
  const published = readPublished(readText);
  const before = readNotes(readText, published.there);
  const notes = loadNotes(before.text);
  const state = { failed: false, problems: [], now };
  state.outOfTime = budget(state, nowMs);
  if (before.problem !== null) {
    // When each address was last asked may be lost, so the two-hour rule can only be kept by
    // asking nothing for two hours. A back-off that can still be read, and lasts longer, stands.
    // One that could not be read, or went with notes that are gone, is lost: nothing here can
    // know of it.
    state.failed = true;
    keepQuietUntil(notes.celestrak, nowMs + MIN_GAP_MS);
    state.problems.push(
      `The notes of the run before ${before.problem}. ` +
        `So CelesTrak is asked nothing before ${notes.celestrak.nextAllowedAt}.`,
    );
  }
  let feed = null;
  let fileWritten = false;
  /** The v1 feed object, once assembled and its bad satellites left out: what v2 is copied from. */
  let v1Feed = null;

  try {
    const held = loadHeld(published.text);
    const launches = await askLaunchLibrary(notes, state, fetchImpl, nowMs);
    await askCelestrak(notes, state, fetchImpl, nowMs);

    const stations = SATELLITES.filter((s) => notes.celestrak.stations[s.slug] !== undefined).map((s) => ({
      slug: s.slug,
      magnitude: s.magnitude,
      omm: notes.celestrak.stations[s.slug],
    }));

    if (launches === null) {
      feed = assembleHeld({ nowMs, stations, held, rockets });
    } else {
      const joins = await joinLaunches(notes, state, launches, fetchImpl, nowMs);
      const assembled = assembleFeed({ nowMs, stations, launches, joins, rockets });
      feed = assembled.feed;
      notes.unknownRockets = assembled.unknownRockets;
      if (assembled.problems.length > 0) {
        state.failed = true;
        state.problems.push(...assembled.problems);
      }
    }

    leaveOutBadSatellites(feed, state);
    v1Feed = feed;
    // The text is what is checked and what is written: its length is the file's length (64,000 at most).
    const text = `${JSON.stringify(feed)}\n`;
    const verdict = validateFeedText(text, nowMs);
    if (verdict.ok) {
      writeText(FEED_FILE, text);
      fileWritten = true;
    } else {
      state.failed = true;
      state.problems.push(`The file was not written: it does not pass the check (${verdict.reason}): ${verdict.detail}`);
    }
  } catch (err) {
    state.failed = true;
    state.problems.push(`The run broke: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Version 2 only once the v1 file is written, or is known not to be.
  if (v2 !== undefined) {
    const v2Problems = [];
    try {
      await writeV2({ v1Feed, notes, fetchImpl, now, nowMs, v2, v2Problems });
    } catch (err) {
      v2Problems.push(`The v2 file was not written: ${err instanceof Error ? err.message : String(err)}`);
    }
    notes.v2Problems = notedProblems(v2Problems);
  }

  notes.ranAt = isoSeconds(nowMs);
  notes.failed = state.failed;
  notes.fileWritten = fileWritten;
  notes.problems = notedProblems(state.problems);
  let notesWritten = false;
  try {
    tidyNotes(notes, nowMs);
    writeText(NOTES_FILE, `${JSON.stringify(notes, null, 2)}\n`);
    notesWritten = true;
  } catch (err) {
    // Nothing on the disk says what this run did. The caller has to: `main` returns 1.
    state.failed = true;
    notes.failed = true;
    state.problems.push(`The notes could not be written: ${err instanceof Error ? err.message : String(err)}`);
    notes.problems = notedProblems(state.problems);
  }
  return { failed: state.failed, fileWritten, notesWritten, feed: fileWritten ? feed : null, notes };
}

/**
 * The command. Returns the exit code: 0 whatever happened to the run, and 1 in
 * the one case that the notes could not be written.
 *
 * @param deps `{ fetchImpl, now, fs?, path?, log? }`; the disk and the log default to Node's
 */
async function main(argv, deps) {
  const log = deps.log || ((line) => console.error(line));
  try {
    const folder = argv[0];
    if (typeof folder !== 'string' || folder === '') {
      log('Usage: node scripts/sky-feed/build-feed.js <folder> [<second folder>]. Nothing was asked and nothing was written.');
      return 0;
    }
    const fs = deps.fs || require('fs');
    const path = deps.path || require('path');
    fs.mkdirSync(folder, { recursive: true });
    const second = argv[1];
    let v2;
    if (typeof second === 'string' && second !== '') {
      fs.mkdirSync(second, { recursive: true });
      v2 = {
        readText: (name) => fs.readFileSync(path.join(second, name), 'utf8'),
        writeText: (name, text) => fs.writeFileSync(path.join(second, name), text),
      };
    }
    const result = await run({
      fetchImpl: deps.fetchImpl,
      now: deps.now,
      rockets: deps.rockets,
      readText: (name) => fs.readFileSync(path.join(folder, name), 'utf8'),
      writeText: (name, text) => fs.writeFileSync(path.join(folder, name), text),
      ...(v2 === undefined ? {} : { v2 }),
    });
    for (const problem of result.notes.problems) log(problem);
    for (const problem of result.notes.v2Problems || []) log(`v2: ${problem}`);
    if (!result.notesWritten) {
      log(`sky-feed: ${result.fileWritten ? 'file written' : 'file NOT written'}; the notes were NOT written: FAILED.`);
    } else {
      log(
        `sky-feed: ${result.fileWritten ? 'file written' : 'file NOT written'}; ` +
          `the notes say ${result.failed ? 'FAILED' : 'ok'}.`,
      );
    }
    if (!result.notesWritten) return 1;
  } catch (err) {
    log(`sky-feed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return 0;
}

if (require.main === module) {
  // The one place the real network and the real clock are handed in.
  main(process.argv.slice(2), {
    fetchImpl: (url) => fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    now: () => Date.now(),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      process.exitCode = 0;
    },
  );
}

module.exports = {
  run,
  main,
  loadNotes,
  notesProblem,
  notedProblems,
  loadHeld,
  emptyNotes,
  FEED_FILE,
  NOTES_FILE,
  NOTES_VERSION,
  RUN_BUDGET_MS,
  REQUEST_TIMEOUT_MS,
  MAX_NOTED_PROBLEM_LENGTH,
  MAX_NOTED_PROBLEMS,
};
