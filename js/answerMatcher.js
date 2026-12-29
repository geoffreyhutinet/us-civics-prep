/**
 * Smart, forgiving USCIS Civics answer grader for "Type Your Answer" and "Oral Interview" modes.
 *
 * Handles:
 * - Case, punctuation, smart quotes, accents, articles ("the", "a", "an")
 * - Conversational spoken lead-ins ("um", "uh", "I think it's", "my governor is", "the answer is", etc.)
 * - Middle initials in official names ("Sam T. Liccardo" accepts "Sam Liccardo", "Adam B. Schiff" accepts "Adam Schiff")
 * - Spoken numbers, years, and ordinals ("27" <-> "twenty-seven", "435" <-> "four thirty five",
 *   "1776" <-> "seventeen seventy six", "14th" <-> "fourteenth" <-> "14")
 * - Optional parentheticals in official USCIS answers: "(Thomas) Jefferson" accepts "Thomas Jefferson" OR "Jefferson"
 * - Multi-answer questions ("Name two...", "Name three...", "Name five...") by splitting user input
 *   and counting distinct official answers matched
 * - Spoken homophones & phonetic / Levenshtein typo tolerance
 */

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'for', 'in', 'on', 'at', 'by', 'is', 'are',
  'was', 'were', 'be', 'it', 'its', 'that', 'this', 'our', 'their', 'your',
  'because', 'there', 'they', 'we', 'you', 'from', 'with', 'about', 'my',
  'he', 'she', 'his', 'her', 'uh', 'um', 'uhm', 'er', 'well', 'so', 'like',
  'actually', 'probably', 'maybe', 'basically', 'think', 'believe', 'guess',
  'answer', 'would', 'say', 'called', 'named', 'name', 'currently', 'now'
]);

const SPOKEN_LEADIN_REGEXES = [
  /^(uh+|um+|uhm+|er+|well|so|okay|ok)\b[\s,]*/gi,
  /^(i think|i believe|i guess|i would say|let me see|let me think)\b[\s,]*/gi,
  /^(the answer is|it is|its|it was|that is|thats|that would be|they are|he is|she is|he was|she was)\b[\s,]*/gi,
  /^(my (states? )?(u\.?s\.? )?(senator|senators|representative|congressman|congresswoman|governor|capital) (is|are|would be))\b[\s,]*/gi,
  /^(the (u\.?s\.? )?(president|vice president|speaker|chief justice|governor|capital|supreme law|national anthem) (now |currently )?(is|was|would be))\b[\s,]*/gi
];

const SPOKEN_PHRASE_EQUIV = [
  [/\bwwii\b|\bww2\b|\bworld war ii\b|\bworld war two\b|\bsecond world war\b/g, 'world war 2'],
  [/\bwwi\b|\bww1\b|\bworld war i\b|\bworld war one\b|\bfirst world war\b/g, 'world war 1'],
  [/\bfdr\b/g, 'franklin roosevelt'],
  [/\bmlk\b/g, 'martin luther king'],
  [/\bpotus\b/g, 'president'],
  [/\bscotus\b/g, 'supreme court'],
  [/\b4th of july\b|\bfourth of july\b|\bjuly 4th\b|\bjuly fourth\b/g, 'july 4'],
  [/\bapril 15th\b|\bapril fifteenth\b/g, 'april 15'],
  [/\bseventeen seventy six\b/g, '1776'],
  [/\bseventeen eighty seven\b/g, '1787'],
  [/\beighteen oh three\b|\beighteen zero three\b|\beighteen hundred three\b/g, '1803'],
  [/\beighteen twelve\b/g, '1812'],
  [/\beighteen seventy\b/g, '1870'],
  [/\bnineteen twenty nine\b/g, '1929'],
  [/\bnineteen twenty\b/g, '1920'],
  [/\bfour hundred and thirty five\b|\bfour hundred thirty five\b|\bfour thirty five\b/g, '435'],
  [/\bone hundred\b|\ba hundred\b/g, '100'],
  [/\btwo hundred\b/g, '200'],
  [/\bsue\b|\bsoo\b/g, 'sioux'], // Common STT transcription for "Sioux" tribe
  [/\be pluribus unum\b|\ba pluribus unum\b|\be pluribus\b/g, 'e pluribus unum'],
  [/\bchecks in balances\b|\bcheck and balance\b/g, 'checks and balances'],
  [/\bfreed the slave\b/g, 'freed the slaves'],
  [/\bcommander-in-chief\b/g, 'commander in chief'],
  [/\bright to bear arm\b|\bright to bare arms\b/g, 'right to bear arms'],
  [/\bfree market\b/g, 'free market economy'],
  [/\bcapitalist\b/g, 'capitalism']
];

const NUMBER_WORDS = [
  ['twenty seven', '27'], ['twenty six', '26'], ['twenty five', '25'],
  ['twenty two', '22'], ['twenty one', '21'], ['thirty four', '34'],
  ['twenty sixth', '26th'], ['twenty second', '22nd'], ['thirty fourth', '34th'],
  ['nineteenth', '19th'], ['sixteenth', '16th'], ['fifteenth', '15th'],
  ['fourteenth', '14th'], ['tenth', '10th'], ['fourth', '4th'],
  ['third', '3rd'], ['second', '2nd'], ['first', '1st'],
  ['nineteen', '19'], ['eighteen', '18'], ['seventeen', '17'],
  ['sixteen', '16'], ['fifteen', '15'], ['fourteen', '14'],
  ['thirteen', '13'], ['twelve', '12'], ['eleven', '11'],
  ['twenty', '20'], ['fifty', '50'], ['ten', '10'], ['nine', '9'],
  ['eight', '8'], ['seven', '7'], ['six', '6'], ['five', '5'],
  ['four', '4'], ['three', '3'], ['two', '2'], ['one', '1'], ['zero', '0']
];

export function stripSpokenLeadIns(str) {
  let s = String(str || '').trim();
  let prev = '';
  // Repeat in case user combined fillers: "Um, I think my governor is Gavin Newsom"
  while (s !== prev) {
    prev = s;
    for (const rx of SPOKEN_LEADIN_REGEXES) {
      s = s.replace(rx, '').trim();
    }
  }
  return s;
}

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
    .replace(/[^a-z0-9\s']/g, ' ')
    .replace(/'s\b/g, '')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  for (const [rx, rep] of SPOKEN_PHRASE_EQUIV) {
    s = s.replace(rx, rep);
  }

  for (const [word, digit] of NUMBER_WORDS) {
    const rx = new RegExp(`\\b${word}\\b`, 'g');
    s = s.replace(rx, digit);
  }

  // Normalize ordinal amendment numbers: "14 amendment" <-> "14th amendment"
  s = s.replace(/\b(\d+)(st|nd|rd|th)\s+amendment\b/g, '$1 amendment');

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

/**
 * Simple phonetic skeleton for matching slightly misheard proper names
 * (e.g. "Licardo" <-> "Liccardo", "Shiff" <-> "Schiff", "Newsome" <-> "Newsom", "Padia" <-> "Padilla").
 */
function phoneticKey(word) {
  return String(word || '')
    .toLowerCase()
    .replace(/ph/g, 'f')
    .replace(/sch/g, 'sh')
    .replace(/ck/g, 'k')
    .replace(/c(?=[ei])/g, 's')
    .replace(/c/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/ll/g, 'l')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/e$/, '');
}

function tokenSimilar(t1, t2) {
  if (t1 === t2) return true;
  // Exact phonetic match for 4+ letter words
  if (t1.length >= 4 && t2.length >= 4) {
    const p1 = phoneticKey(t1);
    const p2 = phoneticKey(t2);
    if (p1 === p2) return true;
    if (levenshtein(p1, p2) <= 1 && Math.min(p1.length, p2.length) >= 4) return true;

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
 * - without middle initials: "Sam T. Liccardo" -> "sam liccardo", "Adam B. Schiff" -> "adam schiff"
 * - parenthetical content alone when it's an alternate name: "Twenty-seven (27)" -> "27"
 * - slash alternatives: "Antietam/Sharpsburg" -> "antietam", "sharpsburg"
 * - trailing "day" stripped for U.S. holidays: "Thanksgiving Day" -> "thanksgiving"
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

  // Strip middle initials and suffixes like "Jr." so spoken names match naturally
  const withoutMiddle = raw
    .replace(/[()]/g, ' ')
    .replace(/\b[A-Z]\.\s+/g, ' ')
    .replace(/,?\s*\bJr\.?\b/gi, '');
  const normNoMiddle = normalizeText(withoutMiddle);
  if (normNoMiddle) variants.add(normNoMiddle);

  // Inside parentheses if standalone alias (e.g., "(27)", "(Emancipation Proclamation)", "(1929)")
  const parenMatches = [...raw.matchAll(/\(([^)]+)\)/g)];
  for (const m of parenMatches) {
    const inner = normalizeText(m[1]);
    if (inner && inner.length >= 1) {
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

  // Optional trailing "day" for U.S. holidays
  for (const v of [...variants]) {
    if (/\bday$/.test(v)) {
      const trimmed = v.replace(/\s+day$/, '').trim();
      if (trimmed.length >= 4) variants.add(trimmed);
    }
  }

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

    // 2. Exact core token equality (ignoring "the", "a", "my", "is", etc.)
    if (userCore.join(' ') === varCore.join(' ') && varCore.length > 0) {
      return { matched: true, exact: true, score: 0.98 };
    }

    // 3. Direct substring match inside a natural spoken sentence
    // e.g. "The capital of California is Sacramento" contains "sacramento"
    if (variant.length >= 4 && new RegExp(`\\b${variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(userNorm)) {
      if (0.94 > best.score) best = { matched: true, exact: true, score: 0.94 };
      continue;
    }

    // 4. Direct typo/phonetic match on whole short phrases
    if (variant.length >= 4) {
      const dist = levenshtein(userNorm, variant);
      const ratio = 1 - dist / Math.max(userNorm.length, variant.length);
      if (ratio >= 0.8) {
        if (ratio > best.score) best = { matched: true, exact: false, score: ratio };
        continue;
      }
    }

    // 5. Token overlap check (for spoken sentences & multi-word civics concepts)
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

      // Short 1-2 token answers: accept full recall even inside a short spoken sentence (up to ~6 words)
      if (varCore.length <= 2) {
        if (recall === 1 && (precision >= 0.34 || userCore.length <= 5)) {
          const sc = 0.85 * recall + 0.15 * precision;
          if (sc > best.score) best = { matched: true, exact: recall === 1 && precision === 1, score: sc };
        }
      } else {
        // Longer descriptive official answers (3+ core tokens):
        // accept if >= 62% of official key concepts are present
        if (recall >= 0.62 && precision >= 0.4) {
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
    .split(/[\n,;]+|\band\b|\balso\b/gi)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Grade a user's typed or spoken answer against a resolved USCIS question.
 */
export function gradeTypedAnswer(userInput, resolvedQ) {
  const rawInput = (userInput || '').trim();
  const strippedInput = stripSpokenLeadIns(rawInput);
  const required = resolvedQ.requiredCount || 1;
  const accepted = resolvedQ.acceptedAnswers || resolvedQ.displayAnswers || [];

  if (!rawInput) {
    return {
      isCorrect: false,
      status: 'incorrect',
      matchedAnswers: [],
      requiredCount: required,
      message: 'Provide an answer before checking.'
    };
  }

  // Single-answer question
  if (required <= 1) {
    const candidatesToCheck = [
      normalizeText(strippedInput),
      normalizeText(rawInput)
    ].filter(Boolean);

    let bestMatch = null;
    let bestOfficial = null;

    for (const userNorm of candidatesToCheck) {
      for (const ans of accepted) {
        const res = matchSingleAnswer(userNorm, ans);
        if (res.matched && (!bestMatch || res.score > bestMatch.score)) {
          bestMatch = res;
          bestOfficial = ans;
        }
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
          : 'Correct! (Minor wording or pronunciation variation accepted.)'
      };
    }

    return {
      isCorrect: false,
      status: 'incorrect',
      matchedAnswers: [],
      requiredCount: 1,
      message:
        'Not quite an exact match — compare with the official USCIS answers below (you can retry voice or override if your phrasing matched).'
    };
  }

  // Multi-answer question (Name two / three / five ...)
  const chunks = splitMultiInput(strippedInput || rawInput);
  const matchedSet = new Set();
  const matchedDisplay = [];
  let anyFuzzy = false;

  for (const chunk of chunks) {
    const chunkNorm = normalizeText(stripSpokenLeadIns(chunk));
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

  // Fallback: scan full spoken string for distinct official answers when user didn't pause/add commas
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
      message: `Almost! Matched ${matchedDisplay.length} of ${required} required answers (${matchedDisplay.join(', ')}). Need ${required - matchedDisplay.length} more.`
    };
  }

  return {
    isCorrect: false,
    status: 'incorrect',
    matchedAnswers: [],
    requiredCount: required,
    message: `This question asks for ${required} answers. Pause slightly or say "and" between each one.`
  };
}
