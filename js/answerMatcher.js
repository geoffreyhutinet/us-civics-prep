/**
 * Smart, forgiving USCIS Civics answer grader for "Type Your Answer" mode.
 *
 * Handles:
 * - Case, punctuation, smart quotes, accents, articles ("the", "a", "an")
 * - Number words ("27" <-> "twenty-seven", "14th" <-> "fourteenth", "435" <-> "four hundred thirty-five")
 * - Optional parentheticals in official USCIS answers: "(Thomas) Jefferson" accepts "Thomas Jefferson" OR "Jefferson"
 * - Multi-answer questions ("Name two...", "Name three...", "Name five...") by splitting user input
 *   and counting distinct official answers matched
 * - Minor spelling typos via normalized Levenshtein distance
 */

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'for', 'in', 'on', 'at', 'by', 'is', 'are',
  'was', 'were', 'be', 'it', 'its', 'that', 'this', 'our', 'their', 'your',
  'because', 'there', 'they', 'we', 'you', 'from', 'with', 'about'
]);

const NUMBER_MAP = {
  '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four',
  '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine',
  '10': 'ten', '11': 'eleven', '12': 'twelve', '13': 'thirteen',
  '14': 'fourteen', '15': 'fifteen', '16': 'sixteen', '17': 'seventeen',
  '18': 'eighteen', '19': 'nineteen', '20': 'twenty', '21': 'twenty one',
  '22': 'twenty two', '25': 'twenty five', '26': 'twenty six',
  '27': 'twenty seven', '34': 'thirty four', '50': 'fifty',
  '100': 'one hundred', '435': 'four hundred thirty five',
  '1st': 'first', '2nd': 'second', '3rd': 'third', '4th': 'fourth',
  '10th': 'tenth', '14th': 'fourteenth', '15th': 'fifteenth',
  '16th': 'sixteenth', '19th': 'nineteenth', '22nd': 'twenty second',
  '26th': 'twenty sixth', '34th': 'thirty fourth'
};

const REVERSE_NUMBER_MAP = Object.fromEntries(
  Object.entries(NUMBER_MAP).map(([num, word]) => [word, num])
);

export function normalizeText(str) {
  if (!str) return '';
  let s = String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip accents
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[“”"]/g, '')
    .replace(/\bu\.s\.a\.?\b/g, 'us')
    .replace(/\bu\.s\.?\b/g, 'us')
    .replace(/\bd\.c\.?\b/g, 'dc')
    .replace(/\bjr\.?\b/g, 'jr')
    .replace(/\bst\.?\b/g, 'saint')
    .replace(/\bwwii\b|\bww2\b/g, 'world war 2')
    .replace(/\bwwi\b|\bww1\b/g, 'world war 1')
    .replace(/\bworld war ii\b/g, 'world war 2')
    .replace(/\bworld war i\b/g, 'world war 1')
    .replace(/\bfdr\b/g, 'franklin roosevelt')
    .replace(/\bmlk\b/g, 'martin luther king')
    .replace(/\b4th of july\b|\bfourth of july\b/g, 'july 4')
    .replace(/\bjuly 4th\b|\bjuly fourth\b/g, 'july 4')
    .replace(/\bapril 15th\b/g, 'april 15')
    .replace(/[^a-z0-9\s']/g, ' ')
    .replace(/'s\b/g, '')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Normalize number words to digits for consistent comparison
  for (const [word, digit] of Object.entries(REVERSE_NUMBER_MAP)) {
    const rx = new RegExp(`\\b${word}\\b`, 'g');
    s = s.replace(rx, digit);
  }
  return s.replace(/\s+/g, ' ').trim();
}

function getCoreTokens(normalized) {
  const tokens = normalized.split(' ').filter(Boolean);
  const filtered = tokens.filter((t) => !STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : tokens;
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const v0 = new Array(b.length + 1);
  const v1 = new Array(b.length + 1);
  for (let i = 0; i <= b.length; i++) v0[i] = i;
  for (let i = 0; i < a.length; i++) {
    v1[0] = i + 1;
    for (let j = 0; j < b.length; j++) {
      const cost = a[i] === b[j] ? 0 : 1;
      v1[j + 1] = Math.min(v1[j] + 1, v0[j + 1] + 1, v0[j] + cost);
    }
    for (let j = 0; j <= b.length; j++) v0[j] = v1[j];
  }
  return v0[b.length];
}

function tokenSimilar(t1, t2) {
  if (t1 === t2) return true;
  if (t1.length >= 4 && t2.length >= 4) {
    // Prefix/stem check (e.g. "amendment" vs "amendments", "vote" vs "voting")
    if (t1.startsWith(t2) || t2.startsWith(t1)) {
      if (Math.abs(t1.length - t2.length) <= 3) return true;
    }
    const maxDist = t1.length >= 7 || t2.length >= 7 ? 2 : 1;
    if (levenshtein(t1, t2) <= maxDist) return true;
  }
  return false;
}

/**
 * Expand an official USCIS answer string into acceptable normalized variants:
 * - full text with parentheses removed: "(Thomas) Jefferson" -> "thomas jefferson"
 * - without parenthetical segments: "(Thomas) Jefferson" -> "jefferson"
 * - parenthetical content alone when it's an alternate name: "Twenty-seven (27)" -> "27"
 * - slash alternatives: "Antietam/Sharpsburg" -> "antietam", "sharpsburg"
 */
function expandOfficialVariants(officialAnswer) {
  const variants = new Set();
  const raw = String(officialAnswer || '');

  // Full string (parentheses stripped, keeping inner words)
  variants.add(normalizeText(raw.replace(/[()]/g, ' ')));

  // Without parenthetical clauses
  const withoutParens = raw.replace(/\([^)]*\)/g, ' ');
  const normNoParens = normalizeText(withoutParens);
  if (normNoParens) variants.add(normNoParens);

  // Inside parentheses if standalone alias (e.g., "(27)", "(Emancipation Proclamation)", "(1929)")
  const parenMatches = [...raw.matchAll(/\(([^)]+)\)/g)];
  for (const m of parenMatches) {
    const inner = normalizeText(m[1]);
    if (inner && inner.length >= 1) {
      // Split comma-separated inner aliases like "(cars, internal combustion engine)"
      for (const part of m[1].split(',')) {
        const p = normalizeText(part);
        if (p && p.length >= 2) variants.add(p);
      }
      if (/^\d+$/.test(inner)) variants.add(inner);
    }
  }

  // Slash variants (e.g. Antietam/Sharpsburg)
  if (raw.includes('/')) {
    for (const part of raw.split('/')) {
      const p = normalizeText(part.replace(/[()]/g, ' '));
      if (p) variants.add(p);
    }
  }

  // Optional trailing "day" for U.S. holidays (e.g., "Thanksgiving Day" -> "thanksgiving", "Christmas Day" -> "christmas")
  for (const v of [...variants]) {
    if (/\bday$/.test(v)) {
      const trimmed = v.replace(/\s+day$/, '').trim();
      if (trimmed.length >= 4) variants.add(trimmed);
    }
  }

  // Remove empty strings
  variants.delete('');
  return [...variants];
}

/**
 * Check if a single user chunk matches a single official answer.
 * Returns { matched: boolean, exact: boolean, score: number }
 */
function matchSingleAnswer(userNorm, officialAnswer) {
  if (!userNorm) return { matched: false, exact: false, score: 0 };

  const variants = expandOfficialVariants(officialAnswer);
  const userCore = getCoreTokens(userNorm);

  let best = { matched: false, exact: false, score: 0 };

  for (const variant of variants) {
    if (!variant) continue;

    // 1. Exact normalized match
    if (userNorm === variant) {
      return { matched: true, exact: true, score: 1 };
    }

    const varCore = getCoreTokens(variant);

    // 2. Exact core token equality (ignoring "the", "a", "to", etc.)
    if (userCore.join(' ') === varCore.join(' ') && varCore.length > 0) {
      return { matched: true, exact: true, score: 0.98 };
    }

    // 3. Direct typo match on whole short phrases
    if (variant.length >= 4) {
      const dist = levenshtein(userNorm, variant);
      const ratio = 1 - dist / Math.max(userNorm.length, variant.length);
      if (ratio >= 0.82) {
        if (ratio > best.score) best = { matched: true, exact: false, score: ratio };
        continue;
      }
    }

    // 4. Token overlap check (ideal for multi-word civics concepts)
    if (varCore.length > 0 && userCore.length > 0) {
      let varCovered = 0;
      for (const vt of varCore) {
        if (userCore.some((ut) => tokenSimilar(ut, vt))) {
          varCovered++;
        }
      }
      let userCovered = 0;
      for (const ut of userCore) {
        if (varCore.some((vt) => tokenSimilar(ut, vt))) {
          userCovered++;
        }
      }

      const recall = varCovered / varCore.length;
      const precision = userCovered / userCore.length;

      // Short 1-2 token answers need full recall & strong precision
      if (varCore.length <= 2) {
        if (recall === 1 && precision >= 0.5) {
          const sc = 0.85 * recall + 0.15 * precision;
          if (sc > best.score) best = { matched: true, exact: recall === 1 && precision === 1, score: sc };
        }
      } else {
        // Longer descriptive official answers (3+ core tokens):
        // accept if >= 65% of official key concepts are present and user isn't rambling unrelated words
        if (recall >= 0.65 && precision >= 0.5) {
          const sc = (recall + precision) / 2;
          if (sc > best.score) best = { matched: true, exact: recall >= 0.9, score: sc };
        }
      }
    }
  }

  return best;
}

/**
 * Split a multi-answer user response (e.g., "New York, Virginia, Georgia, Delaware and Maryland")
 * into individual candidate chunks.
 */
function splitMultiInput(input) {
  return String(input || '')
    .split(/[\n,;]+|\band\b/gi)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Grade a user's typed answer against a resolved USCIS question.
 *
 * Returns:
 * {
 *   isCorrect: boolean,
 *   status: 'exact' | 'close' | 'partial' | 'incorrect',
 *   matchedAnswers: string[],
 *   requiredCount: number,
 *   message: string
 * }
 */
export function gradeTypedAnswer(userInput, resolvedQ) {
  const rawInput = (userInput || '').trim();
  const required = resolvedQ.requiredCount || 1;
  const accepted = resolvedQ.acceptedAnswers || resolvedQ.displayAnswers || [];

  if (!rawInput) {
    return {
      isCorrect: false,
      status: 'incorrect',
      matchedAnswers: [],
      requiredCount: required,
      message: 'Type an answer before checking.'
    };
  }

  // Single-answer question
  if (required <= 1) {
    const userNorm = normalizeText(rawInput);
    let bestMatch = null;
    let bestOfficial = null;

    for (const ans of accepted) {
      const res = matchSingleAnswer(userNorm, ans);
      if (res.matched && (!bestMatch || res.score > bestMatch.score)) {
        bestMatch = res;
        bestOfficial = ans;
      }
    }

    if (bestMatch) {
      return {
        isCorrect: true,
        status: bestMatch.exact ? 'exact' : 'close',
        matchedAnswers: [bestOfficial],
        requiredCount: 1,
        message: bestMatch.exact
          ? 'Correct! Matches an official USCIS answer.'
          : 'Correct! (Minor wording or spelling variation accepted.)'
      };
    }

    return {
      isCorrect: false,
      status: 'incorrect',
      matchedAnswers: [],
      requiredCount: 1,
      message:
        'Not quite an exact match — compare with the official USCIS answers below (you can override if your phrasing means the same thing).'
    };
  }

  // Multi-answer question (Name two / three / five ...)
  const chunks = splitMultiInput(rawInput);
  const matchedSet = new Set();
  const matchedDisplay = [];
  let anyFuzzy = false;

  // First try matching each split chunk
  for (const chunk of chunks) {
    const chunkNorm = normalizeText(chunk);
    if (!chunkNorm) continue;

    let bestAns = null;
    let bestScore = 0;
    let bestExact = false;

    for (const ans of accepted) {
      if (matchedSet.has(ans)) continue;
      const res = matchSingleAnswer(chunkNorm, ans);
      if (res.matched && res.score > bestScore) {
        bestScore = res.score;
        bestAns = ans;
        bestExact = res.exact;
      }
    }

    if (bestAns) {
      matchedSet.add(bestAns);
      matchedDisplay.push(bestAns);
      if (!bestExact) anyFuzzy = true;
    }
  }

  // Fallback: if user didn't use commas (e.g. "life liberty" or "New York Virginia"),
  // scan normalized full string for distinct official answers
  if (matchedDisplay.length < required) {
    const fullNorm = normalizeText(rawInput);
    for (const ans of accepted) {
      if (matchedSet.has(ans)) continue;
      const variants = expandOfficialVariants(ans);
      for (const v of variants) {
        if (v.length >= 3 && fullNorm.includes(v)) {
          matchedSet.add(ans);
          matchedDisplay.push(ans);
          break;
        }
      }
    }
  }

  if (matchedDisplay.length >= required) {
    return {
      isCorrect: true,
      status: anyFuzzy ? 'close' : 'exact',
      matchedAnswers: matchedDisplay,
      requiredCount: required,
      message: `Correct! Matched ${matchedDisplay.length} of ${required} required official answers.`
    };
  }

  if (matchedDisplay.length > 0) {
    return {
      isCorrect: false,
      status: 'partial',
      matchedAnswers: matchedDisplay,
      requiredCount: required,
      message: `Almost! You got ${matchedDisplay.length} of ${required} required answers (${matchedDisplay.join(', ')}). Need ${required - matchedDisplay.length} more.`
    };
  }

  return {
    isCorrect: false,
    status: 'incorrect',
    matchedAnswers: [],
    requiredCount: required,
    message: `This question asks for ${required} answers. Separate them with commas (e.g., "Answer 1, Answer 2").`
  };
}
