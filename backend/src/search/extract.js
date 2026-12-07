/**
 * Turn raw HTML into the fields Skim indexes.
 *
 * Deliberately regex-based rather than DOM-based: we need a title, a
 * description, some body text and link count, not a queryable tree. This
 * keeps the crawler dependency-free and fast enough to process a seed list
 * in seconds.
 */

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', middot: '·', bull: '•', copy: '©',
  reg: '®', trade: '™', deg: '°', euro: '€', pound: '£',
  yen: '¥', cent: '¢', sect: '§', para: '¶', laquo: '«', raquo: '»',
};

export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body) => {
    if (body[0] === '#') {
      const isHex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return ENTITIES[body.toLowerCase()] ?? match;
  });
}

function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function metaContent(html, name) {
  // Order between name/content varies, so try both.
  const patterns = [
    new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["']${name}["']`, 'i'),
  ];
  for (const pattern of patterns) {
    const m = html.match(pattern);
    if (m) return decodeEntities(m[1]);
  }
  return '';
}

/** Remove tags that never contain indexable prose. */
function stripNonProse(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|canvas|template|iframe)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/gi, ' ');
}

export function extractTitle(html) {
  const openGraph = metaContent(html, 'og:title');
  if (openGraph) return collapse(openGraph);

  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (m) {
    const title = collapse(decodeEntities(m[1].replace(/<[^>]+>/g, ' ')));
    if (title) return title;
  }
  return '';
}

export function extractDescription(html, title = '') {
  for (const key of ['description', 'og:description', 'twitter:description']) {
    const value = metaContent(html, key);
    if (value && value.trim()) return collapse(value);
  }

  // No meta description: take the first substantial paragraph.
  const body = stripNonProse(html);
  const paragraphs = body.match(/<p\b[^>]*>([\s\S]*?)<\/p>/gi) ?? [];
  for (const para of paragraphs) {
    const text = collapse(decodeEntities(para.replace(/<[^>]+>/g, ' ')));
    if (text.length > 60 && text !== title) return text.slice(0, 300);
  }
  return '';
}

/** Visible body text, used for indexing and for building snippets. */
export function extractText(html) {
  const body = stripNonProse(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ');
  return collapse(decodeEntities(body));
}

export function countLinks(html) {
  return (html.match(/<a\b[^>]*href=/gi) ?? []).length;
}

/**
 * A short sentence-ish fragment containing the query words, for the
 * description line under each result. Falls back to the page description.
 */
export function buildSnippet(text, queryTerms, maxLength = 220) {
  if (!text) return '';
  // Short text needs no trimming: showing the whole sentence beats an
  // ellipsis-prefixed fragment that starts mid-thought.
  if (text.length <= maxLength) return text;
  if (!queryTerms?.length) return text.slice(0, maxLength);

  const lowered = text.toLowerCase();
  let bestIndex = -1;
  let bestHits = 0;

  for (const term of queryTerms) {
    let from = 0;
    let index;
    while ((index = lowered.indexOf(term, from)) !== -1) {
      // Count how many distinct query terms appear in a window from here.
      const window = lowered.slice(index, index + maxLength);
      const hits = queryTerms.filter((t) => window.includes(t)).length;
      if (hits > bestHits) {
        bestHits = hits;
        bestIndex = index;
      }
      from = index + term.length;
    }
  }

  if (bestIndex === -1) return text.slice(0, maxLength);

  // Back up to a word boundary so the snippet does not start mid-word.
  let start = Math.max(0, bestIndex - 60);
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space !== -1 && space < bestIndex) start = space + 1;
  }

  let snippet = text.slice(start, start + maxLength);
  if (start > 0) snippet = '…' + snippet;
  if (start + maxLength < text.length) snippet += '…';
  return snippet;
}

export function parsePage(html) {
  const title = extractTitle(html);
  return {
    title,
    description: extractDescription(html, title),
    text: extractText(html),
    linkCount: countLinks(html),
  };
}
