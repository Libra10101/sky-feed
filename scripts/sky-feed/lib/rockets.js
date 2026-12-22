const { isPlainRocketName } = require('./validateFeed');

/**
 * The job's own list of rocket names (decision 9: nothing a stranger wrote
 * reaches a child).
 *
 * The key is Launch Library's `rocket.configuration.name`; the value is the name
 * a child reads. A name that is not a key here is published as an empty string,
 * which the app shows as "Rocket", and is written into the job's notes so that a
 * person can add it: one line, by hand, after reading it.
 *
 * It started with the nine names in the recorded answer of 18 Dec 2026. Three
 * more seen in Launch Library on 20 and 21 Dec were added with Kennett's approval
 * (21 Dec 2026, item 8 of night-sky-next). This is the one list: the v1 and the
 * v2 file both take their rocket names from it.
 */
const ROCKETS = Object.freeze({
  'Ariane 62': 'Ariane 62',
  Electron: 'Electron',
  'Falcon 9': 'Falcon 9',
  'Kinetica 1': 'Kinetica 1',
  'Kuaizhou 11': 'Kuaizhou 11',
  'Long March 2C': 'Long March 2C',
  'Long March 4B': 'Long March 4B',
  'Long March 6A': 'Long March 6A',
  'Long March 8A': 'Long March 8A',
  'Smart Dragon 3': 'Smart Dragon 3',
  Starship: 'Starship',
  'Vega-C': 'Vega-C',
});

/** Launch Library's name for the one rocket whose satellite is a `ship` (step 6). */
const SHIP_ROCKET = 'Starship';

/**
 * @param configurationName Launch Library's `rocket.configuration.name`
 * @param rockets           the list; the tests hand in a shorter one
 * @returns the name to publish, or '' when the list does not know it
 */
function shownName(configurationName, rockets = ROCKETS) {
  if (typeof configurationName !== 'string') return '';
  if (!Object.prototype.hasOwnProperty.call(rockets, configurationName)) return '';
  const shown = rockets[configurationName];
  // A line of the list whose shown name is not plain is as good as no line (decision of 20 Dec 2026).
  return typeof shown === 'string' && isPlainRocketName(shown) ? shown : '';
}

/**
 * The notes are public once the file is live, and an unknown name is Launch
 * Library's text, not the job's. So the notes hold little of it: each name cut
 * to its first 80 characters, with no control character, and 20 names at most.
 * That is enough for a person to recognise the rocket and add it to the list.
 */
const MAX_NOTED_NAME_LENGTH = 80;
const MAX_NOTED_NAMES = 20;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * What the notes may hold of a text the job did not write itself: the text with
 * no control character (C0, DEL, C1), cut to its first `maxLength` characters.
 * By whole characters, so that a text is never cut through the middle of one.
 */
function notedText(text, maxLength) {
  const clean = text.replace(CONTROL_CHARACTERS, '');
  return Array.from(clean.slice(0, 2 * maxLength)).slice(0, maxLength).join('');
}

/**
 * @param names anything that can be gone through: the names this run did not know, or the list
 *              read back from the notes of the run before
 * @returns the names as the notes may hold them, each once, in order
 */
function notedNames(names) {
  const noted = new Set();
  for (const name of names) {
    if (typeof name !== 'string') continue;
    const cut = notedText(name, MAX_NOTED_NAME_LENGTH);
    if (cut !== '') noted.add(cut);
  }
  return [...noted].sort().slice(0, MAX_NOTED_NAMES);
}

module.exports = { ROCKETS, SHIP_ROCKET, shownName, notedText, notedNames, MAX_NOTED_NAME_LENGTH, MAX_NOTED_NAMES };
