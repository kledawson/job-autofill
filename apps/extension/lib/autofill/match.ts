import { parseExactGpa } from '../education-facts';
import { bachelorDegreeAliases, standardDegree } from '../degree';

// Words that appear in many options and say little on their own ("Stanford University" vs "Aalborg University").
const GENERIC_TOKENS = new Set(['university', 'college', 'school', 'institute', 'technology', 'degree', 'state', 'community', 'academy']);

const STOPWORDS = new Set(['a', 'an', 'the', 'of', 'in', 'to', 'and', 'or', 'i', 'my', 'am', 'is', 'are', 'for', 'as', 'with']);

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/'s\b/g, '')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .trim();
}

function tokens(s: string): string[] {
  return normalize(s)
    .split(' ')
    .filter((t) => t && !STOPWORDS.has(t));
}

const DECLINE_RE =
  /decline|prefer not|rather not|not (wish|want) to|don.?t (wish|want)|choose not|not to (answer|say|disclose|self)|wish to not|opt out/i;

/** A negated answer, on normalized text ("i do not agree", "dont consent", "disagree"). */
const NEGATION_RE = /\b(not|don t|dont|doesn t|disagree|opt out)\b/;

export function isDecline(s: string): boolean {
  return DECLINE_RE.test(s);
}

export function isPlaceholderOption(s: string): boolean {
  const n = normalize(s);
  return !n || /^(select|please select|choose|select an? option|select one|click here|none selected)\b/.test(n) || /^-+$/.test(s.trim());
}

function polarity(s: string): 'yes' | 'no' | null {
  const first = normalize(s).split(' ')[0];
  if (first === 'yes' || first === 'y') return 'yes';
  if (first === 'no' || first === 'n') return 'no';
  return null;
}

/** Similarity between a desired value and an option label, 0..1. */
export function similarity(want: string, option: string): number {
  const w = normalize(want);
  const o = normalize(option);
  if (!w || !o) return 0;
  if (w === o) return 1;

  const wantDecline = isDecline(want);
  const optDecline = isDecline(option);
  if (wantDecline || optDecline) return wantDecline && optDecline ? 0.95 : 0;

  const pw = polarity(want);
  const po = polarity(option);
  if (pw && po) {
    if (pw !== po) return 0;
    // "Yes" vs "Yes, I am authorized..." is a match; longer phrases fall through to token overlap.
    if (w === pw) return 0.9;
  } else if (pw && w === pw) {
    return 0;
  }

  // "I agree" is not "I do not agree", however many words they share.
  if (NEGATION_RE.test(w) !== NEGATION_RE.test(o)) return 0;

  if (o.startsWith(`${w} `) || w.startsWith(`${o} `)) return 0.85;

  const wt = [...new Set(tokens(want))];
  const ot = [...new Set(tokens(option))];
  if (!wt.length || !ot.length) return 0;
  const oset = new Set(ot);
  const weight = (ts: string[]) => ts.reduce((sum, t) => sum + (GENERIC_TOKENS.has(t) ? 0.3 : 1), 0);
  const shared = weight(wt.filter((t) => oset.has(t)));
  if (!shared) return 0;
  const dice = (2 * shared) / (weight(wt) + weight(ot));
  const coverage = shared / weight(wt);
  return Math.max(dice, coverage * 0.8);
}

export const MATCH_THRESHOLD = 0.5;

/** Match a year to an exact year or a single inclusive year range. */
export function bestYearOption(candidates: string[], options: string[]): number {
  const year = candidates.map(c => /^\d{4}$/.test(c.trim()) ? Number(c.trim()) : NaN).find(Number.isFinite);
  if (year === undefined) return -1;
  const exact = options.map((option, index) => ({ option, index }))
    .filter(({ option }) => option.trim() === String(year));
  if (exact.length) return exact.length === 1 ? exact[0]!.index : -1;
  const ranges = options.map((option, index) => ({ option, index }))
    .filter(({ option }) => {
      const range = /^\s*(\d{4})\s*(?:[-–—]|to|through)\s*(\d{4})\s*$/i.exec(option);
      return range && Number(range[1]) <= year && year <= Number(range[2]);
    });
  return ranges.length === 1 ? ranges[0]!.index : -1;
}

/** Normalize common campus spellings while keeping the full institution and campus. */
export function schoolNameKey(name: string): string {
  return normalize(name).replace(/^the /, '').replace(/^u c (?=\w)/, 'university of california ')
    .replace(/^uc (?=\w)/, 'university of california ').replace(/\s+/g, ' ').trim();
}

/** Select only a unique equivalent school, including punctuation and UC campus abbreviations. */
export function bestSchoolOption(candidates: string[], options: string[]): number {
  for (const candidate of candidates) {
    const literal = options.map((option, index) => ({ option, index }))
      .filter(({ option }) => !isPlaceholderOption(option) && normalize(option) === normalize(candidate));
    if (literal.length) return literal.length === 1 ? literal[0]!.index : -1;
    const key = schoolNameKey(candidate);
    const matches = options.map((option, index) => ({ option, index }))
      .filter(({ option }) => !isPlaceholderOption(option) && schoolNameKey(option) === key);
    if (matches.length) return matches.length === 1 ? matches[0]!.index : -1;
  }
  return -1;
}

export function schoolSearchQueries(name: string): string[] {
  const clean = name.replace(/[,–—-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const campus = name.match(/(?:,|\s[-–—]\s)\s*(.+)$/)?.[1]?.trim();
  const hyphen = name.replace(/,\s*/g, ' - ');
  return [...new Set([name, hyphen, clean, ...(campus ? [campus] : [])].filter(Boolean))];
}

/**
 * Index of the option that best matches any of the candidate values (earlier candidates win ties),
 * or -1 when nothing is close enough. Guessing is worse than leaving a field for the user.
 */
export function bestOption(candidates: string[], options: string[], opts: { strict?: boolean } = {}): number {
  let best = -1;
  let bestScore = 0;
  candidates.forEach((cand, ci) => {
    options.forEach((opt, oi) => {
      if (isPlaceholderOption(opt)) return;
      if (opts.strict && !coversDistinctWords(cand, opt)) return;
      const score = similarity(cand, opt) - ci * 0.001;
      if (score > bestScore) {
        bestScore = score;
        best = oi;
      }
    });
  });
  return bestScore >= MATCH_THRESHOLD ? best : -1;
}

/**
 * Every distinctive word of the wanted value appears in the option. Schools and majors need this: "University
 * of California" shares most words with "University of California, Santa Cruz" but is a different answer.
 */
function coversDistinctWords(want: string, option: string): boolean {
  if (normalize(want) === normalize(option)) return true;
  // Plurals count as the same word ("Sciences" covers "Science").
  const stem = (t: string) => (t.length > 3 ? t.replace(/s$/, '') : t);
  const have = new Set(tokens(option).map(stem));
  return tokens(want)
    .filter((t) => !GENERIC_TOKENS.has(t))
    .every((t) => have.has(stem(t)));
}

/** "Bachelor of Business Management": a degree in a named field, not a generic "Bachelor's Degree". */
const NAMED_FIELD_RE = /\b(of|in)\s+[a-z]/i;

/** Authored answers select an exact option or an unambiguous Yes/No expansion, never a fuzzy guess. */
export function bestRememberedOption(candidates: string[], options: string[]): number {
  for (const candidate of candidates) {
    const wanted = normalize(candidate);
    const exact = options.map((option, index) => ({ option, index }))
      .filter(({ option }) => !isPlaceholderOption(option) && normalize(option) === wanted);
    if (exact.length === 1) return exact[0]!.index;
    if (exact.length > 1) return -1;
    if (wanted === 'yes' || wanted === 'no') {
      const expanded = options.map((option, index) => ({ option, index }))
        .filter(({ option }) => !isPlaceholderOption(option) && polarity(option) === wanted);
      if (expanded.length === 1) return expanded[0]!.index;
    }
  }
  return -1;
}
/** Match degree levels and known aliases without confusing BS with BA or a different degree level. */
export function bestDegreeOption(candidates: string[], options: string[]): number {
  const level = candidates.map(standardDegree).find(Boolean);
  if (!level) return bestOption(candidates, options);
  const qualification = candidates.map((c) => bachelorDegreeAliases(c)[0]).find(Boolean);
  const eligible = options.map((option, index) => ({ option, index, qualification: bachelorDegreeAliases(option)[0] }))
    .filter((o) => !isPlaceholderOption(o.option) && standardDegree(o.option) === level &&
      // A Bachelor of Science never becomes some other named bachelor's ("Bachelor of Business Management").
      (!qualification || (o.qualification ? qualification === o.qualification : !NAMED_FIELD_RE.test(o.option))));

  // Literal or known-alias matches are stronger than the shared word "Bachelor".
  for (const candidate of candidates) {
    const exact = eligible.find((o) => normalize(o.option) === normalize(candidate));
    if (exact) return exact.index;
  }
  // The same named degree ("Bachelor of Science (BS)" for a saved BS) beats any generic option.
  if (qualification) {
    const same = eligible.filter((o) => o.qualification === qualification);
    if (same.length) return same[0]!.index;
  }
  // A generic option ("Bachelor's Degree", "Bachelors") fits when it is the only one. A degree in a named field
  // ("Bachelor of Business Management") is never a stand-in for a generic or different degree.
  const generic = eligible.filter((o) => !o.qualification && !NAMED_FIELD_RE.test(o.option));
  if (generic.length) return generic.length === 1 ? generic[0]!.index : -1;
  // A level-only profile can match BS when it is the sole known bachelor's option, but cannot choose BA vs BS.
  const known = eligible.filter((o) => o.qualification);
  return known.length === 1 ? known[0]!.index : -1;
}

/** Character limit stated by the field or its label ("max 500 characters", "250 words"). */
export function detectedCharacterLimit(label: string, maxLength?: number): number | undefined {
  const limits: number[] = [];
  if (maxLength && maxLength > 0 && maxLength < 100000) limits.push(maxLength);
  const chars = label.match(/(\d[\d,]*)\s*(characters|chars|character)/i);
  if (chars?.[1]) limits.push(parseInt(chars[1].replace(/,/g, ''), 10));
  return limits.length ? Math.max(1, Math.min(...limits)) : undefined;
}

/** Explicit maximum word count in a field label or associated help text. */
export function detectedWordLimit(label: string): number | undefined {
  const text = label.replace(/,/g, '');
  const range = /\b(\d+)\s*(?:-|–|—|to)\s*(\d+)\s*words?\b/i.exec(text) ?? /\bbetween\s+(\d+)\s+and\s+(\d+)\s*words?\b/i.exec(text);
  if (range?.[2]) {
    const value = Number(range[2]);
    if (Number.isSafeInteger(value) && value > 0 && value <= 5000) return value;
  }
  const patterns = [
    /(?:maximum|max(?:imum)?(?:\s+(?:word count|limit|of))?|no more than|up to|at most|limit(?:ed)? to)\s*(?:is\s*)?(\d+)\s*words?\b/i,
    /(\d+)\s*words?\s*(?:maximum|max|or less|or fewer)\b/i,
  ];
  for (const pattern of patterns) {
    const value = Number(pattern.exec(text)?.[1]);
    if (Number.isSafeInteger(value) && value > 0 && value <= 5000) return value;
  }
  return undefined;
}

/** Explicit lower word count from a stated range such as "150–250 words". */
export function detectedWordMinimum(label: string): number | undefined {
  const text = label.replace(/,/g, '');
  const range = /\b(\d+)\s*(?:-|–|—|to)\s*(\d+)\s*words?\b/i.exec(text) ?? /\bbetween\s+(\d+)\s+and\s+(\d+)\s*words?\b/i.exec(text);
  if (!range?.[1]) return undefined;
  const minimum = Number(range[1]), maximum = Number(range[2]);
  return Number.isSafeInteger(minimum) && minimum > 0 && minimum <= 5000 && minimum < maximum ? minimum : undefined;
}

/** Character limit used by an answer, falling back when the form does not state one. */
export function characterLimitFor(label: string, maxLength?: number): number {
  const DEFAULT = 1500;
  let limit = detectedCharacterLimit(label, maxLength) ?? DEFAULT;
  const words = label.match(/(\d[\d,]*)\s*words?/i);
  if (words?.[1]) limit = Math.min(limit, parseInt(words[1].replace(/,/g, ''), 10) * 6);
  return Math.max(1, limit);
}

/** GPA is numeric, so shared text tokens must never choose a different score. */
export function bestGpaOption(candidates: string[], options: string[]): number {
  const raw = candidates.map(parseExactGpa).find(score => score !== null);
  if (raw === undefined || raw === null) return -1;
  const score = Number(raw);
  const exact = options.map((option, i) => { const n = parseExactGpa(option); return n !== null && Number(n) === score ? i : -1; }).filter(i => i >= 0);
  if (exact.length) return exact.length === 1 ? exact[0]! : -1;
  const ranges = options.map((option, i) => {
    const range = /^(\d(?:\.\d+)?)\s*[-–—]\s*(\d(?:\.\d+)?)(?:\s*(?:out of|of|\/)\s*4(?:\.0)?)?$/.exec(option.trim());
    if (!range) return -1;
    const lo = +range[1]!, hi = +range[2]!;
    return lo >= 0 && hi <= 4 && lo <= hi && score >= lo && score <= hi ? i : -1;
  }).filter(i => i >= 0);
  return ranges.length === 1 ? ranges[0]! : -1;
}
