/**
 * Step 3 of the job: reading CelesTrak's supplemental page for pre-launch entries.
 *
 * An entry is a link `sup-gp.php?FILE=<name>&…` whose name is `starlink-g<digits>-<digits>`,
 * with or without a `b<digits>` ending (a backup launch opportunity), together
 * with the first `Launch: YYYY-MM-DD HH:MM:SS UTC` that follows it and comes
 * before the next `sup-gp.php` link. An entry with no stated launch is ignored.
 *
 * "Launch window: …" is not a stated launch, the plain `starlink` file is not a
 * pre-launch file, and a `table.php` link is not a data link.
 */
const { isoSeconds } = require('./launchLibrary');

const LINK = /sup-gp\.php\?FILE=([^&"'<>\s]*)&/g;
const NAME = /^(starlink-g\d+-\d+)(?:b\d+)?$/;
const STATED_LAUNCH = /Launch: (\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) UTC/;
/** No real page comes near this; it only bounds what the notes can grow to. */
const MAX_ENTRIES = 200;

/**
 * Is this the supplemental page at all? The real page always lists data files
 * (the plain `starlink` file, whatever else it holds), so a 200 with no
 * `sup-gp.php?FILE=` link in it is not the page, and its silence about
 * pre-launch files means nothing.
 */
function listsAnyFile(html) {
  if (typeof html !== 'string') return false;
  LINK.lastIndex = 0;
  const found = LINK.test(html);
  LINK.lastIndex = 0;
  return found;
}

/** `starlink-g31-3b6` and `starlink-g31-3` both give `starlink-g31-3`; anything else gives null. */
function groupOfFile(file) {
  const m = typeof file === 'string' ? NAME.exec(file) : null;
  return m ? m[1] : null;
}

/**
 * @param html the page as fetched
 * @returns `[{ file, launch }]` in page order, `launch` as `YYYY-MM-DDTHH:MM:SSZ`
 */
function readIndex(html) {
  if (typeof html !== 'string') return [];
  const links = [];
  LINK.lastIndex = 0;
  let found = LINK.exec(html);
  while (found) {
    links.push({ name: found[1], start: found.index, end: LINK.lastIndex });
    found = LINK.exec(html);
  }
  const seen = new Set();
  const entries = [];
  links.forEach((link, i) => {
    if (entries.length >= MAX_ENTRIES) return;
    if (groupOfFile(link.name) === null || seen.has(link.name)) return;
    const stop = i + 1 < links.length ? links[i + 1].start : html.length;
    const stated = STATED_LAUNCH.exec(html.slice(link.end, stop));
    if (!stated) return;
    const [year, month, day, hour, minute, second] = stated.slice(1, 7).map(Number);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return;
    seen.add(link.name);
    entries.push({ file: link.name, launch: isoSeconds(Date.UTC(year, month - 1, day, hour, minute, second)) });
  });
  return entries;
}

module.exports = { readIndex, listsAnyFile, groupOfFile, MAX_ENTRIES };
