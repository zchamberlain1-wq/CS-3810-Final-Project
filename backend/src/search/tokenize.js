/**
 * Text analysis for Skim's index and queries.
 *
 * Three jobs, in order:
 *   1. tokenize — split text into lowercase word tokens
 *   2. remove stopwords — "the", "of", "and" carry no meaning but appear
 *      everywhere, so indexing them would bloat the index and skew scoring
 *   3. stem — reduce inflected words to a common root so "searching",
 *      "searches" and "search" all match the same posting
 *
 * The stemmer is the Porter (1980) algorithm, the classic reference
 * implementation used by most search engines.
 */

const STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and',
  'any', 'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below',
  'between', 'both', 'but', 'by', 'can', 'did', 'do', 'does', 'doing', 'down',
  'during', 'each', 'few', 'for', 'from', 'further', 'had', 'has', 'have',
  'having', 'he', 'her', 'here', 'hers', 'herself', 'him', 'himself', 'his',
  'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me',
  'more', 'most', 'my', 'myself', 'no', 'nor', 'not', 'now', 'of', 'off', 'on',
  'once', 'only', 'or', 'other', 'our', 'ours', 'ourselves', 'out', 'over',
  'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than', 'that', 'the',
  'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these', 'they',
  'this', 'those', 'through', 'to', 'too', 'under', 'until', 'up', 'very',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom',
  'why', 'will', 'with', 'you', 'your', 'yours', 'yourself', 'yourselves',
]);

const VOWELS = new Set(['a', 'e', 'i', 'o', 'u']);

function isConsonant(word, i) {
  const c = word[i];
  if (VOWELS.has(c)) return false;
  if (c === 'y') return i === 0 ? true : !isConsonant(word, i - 1);
  return true;
}

/** Porter's m(): the number of vowel-consonant sequences in the stem. */
function measure(stem) {
  const n = stem.length;
  let m = 0;
  let i = 0;

  while (i < n && isConsonant(stem, i)) i++;

  while (i < n) {
    while (i < n && !isConsonant(stem, i)) i++;
    if (i >= n) break;
    while (i < n && isConsonant(stem, i)) i++;
    m++;
  }

  return m;
}

function containsVowel(stem) {
  for (let i = 0; i < stem.length; i++) {
    if (!isConsonant(stem, i)) return true;
  }
  return false;
}

function endsWithDoubleConsonant(stem) {
  const n = stem.length;
  return n >= 2 && stem[n - 1] === stem[n - 2] && isConsonant(stem, n - 1);
}

/** Ends consonant-vowel-consonant, where the final consonant is not w, x or y. */
function endsCvc(stem) {
  const n = stem.length;
  if (n < 3) return false;
  const [a, b, c] = [n - 3, n - 2, n - 1];
  if (!isConsonant(stem, a) || isConsonant(stem, b) || !isConsonant(stem, c)) {
    return false;
  }
  return !['w', 'x', 'y'].includes(stem[c]);
}

function replaceSuffix(word, suffix, replacement, minMeasure) {
  if (!word.endsWith(suffix)) return null;
  const stem = word.slice(0, word.length - suffix.length);
  if (measure(stem) > minMeasure) return stem + replacement;
  return null;
}

/** Apply the first matching replacement whose stem measure is above the bar. */
function replaceAny(word, rules) {
  for (const [suffix, replacement] of rules) {
    const result = replaceSuffix(word, suffix, replacement, 0);
    if (result !== null) return result;
  }
  return null;
}

const STEP2_RULES = [
  ['ational', 'ate'], ['tional', 'tion'], ['enci', 'ence'], ['anci', 'ance'],
  ['izer', 'ize'], ['bli', 'ble'], ['alli', 'al'], ['entli', 'ent'],
  ['eli', 'e'], ['ousli', 'ous'], ['ization', 'ize'], ['ation', 'ate'],
  ['ator', 'ate'], ['alism', 'al'], ['iveness', 'ive'], ['fulness', 'ful'],
  ['ousness', 'ous'], ['aliti', 'al'], ['iviti', 'ive'], ['biliti', 'ble'],
];

const STEP3_RULES = [
  ['icate', 'ic'], ['ative', ''], ['alize', 'al'], ['iciti', 'ic'],
  ['ical', 'ic'], ['ful', ''], ['ness', ''],
];

const STEP4_SUFFIXES = [
  'al', 'ance', 'ence', 'er', 'ic', 'able', 'ible', 'ant', 'ement',
  'ment', 'ent', 'ou', 'ism', 'ate', 'iti', 'ous', 'ive', 'ize',
];

/**
 * Reduce a word to its stem. "Youtube" -> "youtub", "searching" -> "search".
 * Short words (<= 2 chars) are returned unchanged: stemming them produces
 * more harm than good.
 */
export function stem(word) {
  if (word.length <= 2) return word;

  let w = word;

  // --- Step 1a: plurals -------------------------------------------------
  if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('ies')) w = w.slice(0, -2);
  else if (w.endsWith('ss')) {
    // leave as is
  } else if (w.endsWith('s')) w = w.slice(0, -1);

  // --- Step 1b: -ed, -ing, -ly -----------------------------------------
  let step1bApplied = false;

  if (w.endsWith('eed')) {
    const stemPart = w.slice(0, -3);
    if (measure(stemPart) > 0) w = stemPart + 'ee';
  } else if (w.endsWith('ed')) {
    const stemPart = w.slice(0, -2);
    if (containsVowel(stemPart)) {
      w = stemPart;
      step1bApplied = true;
    }
  } else if (w.endsWith('ing')) {
    const stemPart = w.slice(0, -3);
    if (containsVowel(stemPart)) {
      w = stemPart;
      step1bApplied = true;
    }
  }

  if (step1bApplied) {
    if (w.endsWith('at') || w.endsWith('bl') || w.endsWith('iz')) {
      w += 'e';
    } else if (endsWithDoubleConsonant(w) && !/[lsz]$/.test(w)) {
      w = w.slice(0, -1);
    } else if (measure(w) === 1 && endsCvc(w)) {
      w += 'e';
    }
  }

  // --- Step 1c: y -> i --------------------------------------------------
  if (w.endsWith('y') && containsVowel(w.slice(0, -1))) {
    w = w.slice(0, -1) + 'i';
  }

  // --- Step 2: derivational suffixes ------------------------------------
  const after2 = replaceAny(w, STEP2_RULES);
  if (after2 !== null) w = after2;

  // --- Step 3 -----------------------------------------------------------
  const after3 = replaceAny(w, STEP3_RULES);
  if (after3 !== null) w = after3;

  // --- Step 4: strip remaining suffixes ---------------------------------
  for (const suffix of STEP4_SUFFIXES) {
    if (!w.endsWith(suffix)) continue;
    const stemPart = w.slice(0, -suffix.length);
    if (measure(stemPart) > 1) {
      w = stemPart;
      break;
    }
  }
  // -ion only after s or t, e.g. "adoption" -> "adopt" but not "lion".
  if (w.endsWith('ion') && measure(w.slice(0, -3)) > 1) {
    if (/[st]$/.test(w.slice(0, -3))) w = w.slice(0, -3);
  }

  // --- Step 5a: final e -------------------------------------------------
  if (w.endsWith('e')) {
    const stemPart = w.slice(0, -1);
    const m = measure(stemPart);
    if (m > 1 || (m === 1 && !endsCvc(stemPart))) w = stemPart;
  }

  // --- Step 5b: -ll -> -l -----------------------------------------------
  if (w.endsWith('ll') && measure(w) > 1) w = w.slice(0, -1);

  return w;
}

/**
 * Split text into lowercase alphanumeric tokens.
 * \p{L} and \p{N} keep accented and non-Latin words intact instead of
 * dropping them, which matters as soon as a page is not in English.
 */
export function tokenize(text) {
  if (!text) return [];
  const matches = String(text).toLowerCase().match(/[\p{L}\p{N}]+/gu);
  return matches ?? [];
}

/**
 * Full analysis pipeline for indexing: tokenize, drop stopwords, stem.
 *
 * Returns:
 *   tokens  every original word, in order (used for exact-phrase matching and
 *           for showing the user what they typed)
 *   terms   the surviving words after stopword removal, stemmed, in order
 *   pairs   { surface, term } for each surviving word, keeping the original
 *           spelling next to its stem so autocomplete can offer real words
 */
export function analyze(text) {
  const tokens = tokenize(text);
  const terms = [];
  const pairs = [];

  for (const token of tokens) {
    if (STOPWORDS.has(token)) continue;
    if (token.length === 1 && !/\d/.test(token)) continue;
    const term = stem(token);
    terms.push(term);
    pairs.push({ surface: token, term });
  }

  return { terms, tokens, pairs };
}

export { STOPWORDS };
