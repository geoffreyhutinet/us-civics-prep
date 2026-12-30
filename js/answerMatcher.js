/**
 * Smart, Accent-Aware USCIS Civics Answer Grader ("Type Your Answer" & "Oral Interview").
 *
 * Per USCIS Policy Manual Vol. 12, Part E, Ch. 2:
 * Naturalization applicants are NEVER penalized for foreign accents as long as the spoken
 * response conveys an accepted official civics answer.
 *
 * Handles:
 * - L2 non-native English accent phonology via `accentPhoneticKey()`:
 *   - Dental fricative shifts (`th` -> `t`/`d`/`s`/`z`, e.g., "fader" -> "father", "tree" -> "three", "sout" -> "south")
 *   - Labial shifts (`v`/`b`/`w` and `p`/`b`/`f`, e.g., "bote"/"boating" -> "vote", "gubernor" -> "governor", "facific" -> "pacific")
 *   - Liquid shifts (`l` <-> `r`, e.g., "riberty" -> "liberty", "carifornia" -> "california", "rincoln" -> "lincoln")
 *   - Palatal shifts (`j`/`y`/`ch`/`sh`, e.g., "yefferson" -> "jefferson", "yuly" -> "july", "shecks" -> "checks")
 *   - Spanish/Portuguese prosthetic `es-` ("espeech" -> "speech", "estate" -> "state", "esupreme" -> "supreme")
 *   - Final consonant-cluster drops ("presiden" -> "president", "governmen" -> "government", "amendmen" -> "amendment", "firs" -> "first")
 *   - Vowel-shift neutralization on interior unstressed vowels
 * - Common Whisper near-homophone rescues on accented civics vocabulary
 *   ("specific ocean" -> "pacific ocean", "precedent"/"resident" -> "president",
 *    "institution"/"constituent" -> "constitution", "build of rights" -> "bill of rights", etc.)
 * - Conversational spoken lead-ins, middle initials, spoken years/numbers, and multi-answer questions.
 */

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'for', 'in', 'on', 'at', 'by', 'is', 'are',
  'was', 'were', 'be', 'it', 'its', 'that', 'this', 'our', 'their', 'your',
  'because', 'there', 'they', 'we', 'you', 'from', 'with', 'about', 'my',
  'he', 'she', 'his', 'her', 'uh', 'um', 'uhm', 'er', 'well', 'so', 'like',
  'actually', 'probably', 'maybe', 'basically', 'think', 'believe', 'guess',
  'answer', 'would', 'say', 'called', 'named', 'name', 'currently', 'now',
  'de', 'da', 'ze' // common accented "the" transcriptions
]);

const SPOKEN_LEADIN_REGEXES = [
  /^(uh+|um+|uhm+|er+|ah+|eh+|well|so|okay|ok|yes)\b[\s,]*/gi,
  /^(i think|i believe|i guess|i would say|let me see|let me think)\b[\s,]*/gi,
  /^(the answer is|it is|its|it was|that is|thats|that would be|they are|he is|she is|he was|she was)\b[\s,]*/gi,
  /^(my (states? )?(u\.?s\.? )?(senator|senators|representative|congressman|congresswoman|governor|capital) (is|are|would be))\b[\s,]*/gi,
  /^(the (u\.?s\.? )?(president|vice president|speaker|chief justice|governor|capital|supreme law|national anthem) (now |currently )?(is|was|would be))\b[\s,]*/gi
];

/**
 * High-frequency Whisper acoustic confusions when transcribing non-native L2 English accents
 * on U.S. Civics vocabulary.
 */
const SPOKEN_PHRASE_EQUIV = [
  [/\bwwii\b|\bww2\b|\bworld war ii\b|\bworld war two\b|\bsecond world war\b/g, 'world war 2'],
  [/\bwwi\b|\bww1\b|\bworld war i\b|\bworld war one\b|\bfirst world war\b/g, 'world war 1'],
  [/\bfdr\b/g, 'franklin roosevelt'],
  [/\bmlk\b/g, 'martin luther king'],
  [/\bpotus\b/g, 'president'],
  [/\bscotus\b/g, 'supreme court'],
  [/\b4th of july\b|\bfourth of july\b|\bjuly 4th\b|\bjuly fourth\b|\bfors of july\b|\bfour of july\b/g, 'july 4'],
  [/\bapril 15th\b|\bapril fifteenth\b|\bapril fifteen\b/g, 'april 15'],
  [/\bseventeen seventy six\b|\b17 76\b/g, '1776'],
  [/\bseventeen eighty seven\b|\b17 87\b/g, '1787'],
  [/\beighteen oh three\b|\beighteen zero three\b|\beighteen hundred three\b|\b18 03\b/g, '1803'],
  [/\beighteen twelve\b|\b18 12\b/g, '1812'],
  [/\beighteen seventy\b|\b18 70\b/g, '1870'],
  [/\bnineteen twenty nine\b|\b19 29\b/g, '1929'],
  [/\bnineteen twenty\b|\b19 20\b/g, '1920'],
  [/\bfour hundred and thirty five\b|\bfour hundred thirty five\b|\bfour thirty five\b|\b4 35\b/g, '435'],
  [/\bone hundred\b|\ba hundred\b/g, '100'],
  [/\btwo hundred\b/g, '200'],
  // Whisper L2 accent near-homophone rescues on U.S. Civics terms:
  [/\bspecific ocean\b|\bfacific ocean\b|\bbasific ocean\b/g, 'pacific ocean'],
  [/\batlanticotion\b|\batlantico\b/g, 'atlantic ocean'],
  [/\bbuild of rights?\b|\bbill of write\b|\bbill of right\b|\bpill of rights?\b|\bville of rights?\b/g, 'bill of rights'],
  [/\bsupreme cart\b|\bsupreme coat\b|\bsupreme cord\b|\bsupreme cold\b|\besupreme court\b/g, 'supreme court'],
  [/\bchecks in balances?\b|\bcheck and balance\b|\bchecks and balance\b|\bshecks and balances?\b|\bjacks and balances?\b/g, 'checks and balances'],
  [/\bseperation of powers?\b|\bseparation of power\b/g, 'separation of powers'],
  [/\bfreed the slave\b|\bfree the slaves?\b|\bfreed slaves?\b/g, 'freed the slaves'],
  [/\bcommander-in-chief\b|\bcommander and chief\b/g, 'commander in chief'],
  [/\bright to bear arm\b|\bright to bare arms?\b|\bright to beer arms?\b/g, 'right to bear arms'],
  [/\bfreedom of espeech\b|\bfreedom of pitch\b|\bfreedom of beach\b/g, 'freedom of speech'],
  [/\bespeech\b/g, 'speech'],
  [/\bstar bangle banner\b|\bstar spangle banner\b|\bstar spangled banners\b/g, 'star spangled banner'],
  [/\be pluribus unum\b|\ba pluribus unum\b|\be pluribus\b|\bout of many won\b/g, 'out of many one'],
  [/\bdeclaration of independent\b/g, 'declaration of independence'],
  [/\bemancipation of proclamation\b/g, 'emancipation proclamation'],
  [/\bfader of our country\b|\bfather of a country\b/g, 'father of our country'],
  [/\bwe de people\b|\bwe da people\b|\bwith the people\b/g, 'we the people'],
  [/\brule of low\b|\brole of law\b|\brules of law\b/g, 'rule of law'],
  [/\bfree market\b/g, 'free market economy'],
  [/\bcapitalist\b/g, 'capitalism'],
  [/\bsue\b|\bsoo\b/g, 'sioux'],
  [/\bnavaho\b/g, 'navajo'],
  [/\bporto rico\b/g, 'puerto rico'],
  [/\bboating\b|\bbote\b/g, 'vote'],
  [/\bbeto\b|\bbeetle bills?\b/g, 'veto']
];

const NUMBER_WORDS = [
  ['twenty seven', '27'], ['twenty six', '26'], ['twenty five', '25'],
  ['twenty two', '22'], ['twenty one', '21'], ['thirty four', '34'],
  ['tweny seven', '27'], ['tweny six', '26'], ['tweny five', '25'],
  ['twenty sixth', '26th'], ['twenty second', '22nd'], ['thirty fourth', '34th'],
  ['nineteenth', '19th'], ['sixteenth', '16th'], ['fifteenth', '15th'],
  ['fourteenth', '14th'], ['tenth', '10th'], ['fourth', '4th'],
  ['third', '3rd'], ['second', '2nd'], ['first', '1st'],
  ['nineteen', '19'], ['eighteen', '18'], ['seventeen', '17'],
  ['sixteen', '16'], ['fifteen', '15'], ['fourteen', '14'],
  ['thirteen', '13'], ['twelve', '12'], ['eleven', '11'],
  ['twenty', '20'], ['tweny', '20'], ['fifty', '50'], ['ten', '10'],
  ['nine', '9'], ['eight', '8'], ['seven', '7'], ['six', '6'],
  ['five', '5'], ['four', '4'], ['three', '3'], ['tree', '3'],
  ['two', '2'], ['one', '1'], ['won', '1'], ['zero', '0']
];

export function stripSpokenLeadIns(str) {
  let s = String(str || '').trim();
  let prev = '';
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
    .replace(/[\u0300-\u036f]/g, '')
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

  // Normalize ordinal amendment numbers ("14 amendment" <-> "14th amendment")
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
 * L2 Non-Native Accent Phonetic Skeleton.
 * Normalizes the most common cross-linguistic pronunciation shifts in accented English
 * (Spanish, Chinese, Vietnamese, Tagalog, Hindi, Arabic, Korean, French, Russian, Portuguese)
 * while keeping distinct concepts well-separated.
 */
export function accentPhoneticKey(word) {
  let w = String(word || '').toLowerCase().trim();
  if (!w || /^\d+$/.test(w)) return w;

  // Spanish / Portuguese prosthetic 'e' before s+consonant ("estate" -> "state", "espeech" -> "speech")
  w = w.replace(/^es(?=[ptkcmnl])/, 's');

  // Silent English letter combinations
  w = w
    .replace(/^kn/, 'n')
    .replace(/^wr/, 'r')
    .replace(/^wh/, 'w')
    .replace(/gh/g, '')
    .replace(/ph/g, 'f')
    .replace(/tion\b|sion\b|cion\b/g, 'shn')
    .replace(/ture\b/g, 'chr');

  // Dental fricative 'th' -> 't' ("father"/"fader"/"fazer", "south"/"sout", "three"/"tree")
  w = w.replace(/th/g, 't').replace(/dh/g, 't');

  // Palatal & sibilant mergers ("checks"/"shecks", "chief"/"shief", "jefferson"/"yefferson")
  w = w
    .replace(/sch/g, 'sh')
    .replace(/ch/g, 'sh')
    .replace(/^y(?=[aeiou])/, 'j')
    .replace(/dg/g, 'j');

  // Velar/sibilant 'c' & 'q'
  w = w
    .replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's');

  // Labial shifts ('v' <-> 'b' in Spanish/Hindi/Arabic, 'd' intervocalic)
  w = w.replace(/v/g, 'b');

  // Liquid merger ('l' <-> 'r' in East Asian L2 accents)
  w = w.replace(/l/g, 'r');

  // Collapse doubled consonants
  w = w.replace(/([a-z])\1+/g, '$1');

  // Trailing silent 'e' and commonly dropped L2 final consonant cluster stops (-nt -> -n, -st -> -s, -nd -> -n)
  w = w
    .replace(/e$/, '')
    .replace(/s$/, '') // plural/singular tolerance
    .replace(/([nrs])t$/, '$1')
    .replace(/nd$/, 'n');

  // Keep leading vowel if word starts with vowel, neutralize interior unstressed vowels
  if (w.length >= 4) {
    w = w[0] + w.slice(1).replace(/[aeiouy]+/g, 'a');
  }

  return w;
}

/**
 * Targeted Whisper confusion pairs where an accented word gets mapped to an existing English near-homophone.
 */
const ACCENT_WORD_CONFUSIONS = {
  constitution: ['institution', 'constituent', 'prostitution', 'constitute', 'constitutional'],
  president: ['precedent', 'resident', 'presidency', 'presidents', 'bresident', 'fresident'],
  pacific: ['specific', 'facific', 'basific'],
  atlantic: ['atlanta'],
  congress: ['congrats', 'converse', 'progress'],
  senate: ['senator', 'synod', 'send it'],
  senators: ['senator', 'centers', 'centaurs'],
  governor: ['government', 'gubernor', 'gobernor', 'governors'],
  capital: ['capitol', 'capitals'],
  freedom: ['free dom', 'free them'],
  speech: ['peach', 'beach', 'pitch', 'speak'],
  religion: ['religious', 'region', 'legion'],
  assembly: ['assemble'],
  amendment: ['amendments', 'amending', 'abandonment'],
  amendments: ['amendment'],
  independence: ['independent'],
  republic: ['republican', 'public'],
  democracy: ['democratic'],
  capitalism: ['capitalist', 'capital'],
  vetoes: ['veto', 'beetles', 'videos'],
  veto: ['vetoes', 'video', 'beto'],
  vote: ['boat', 'voting', 'votes', 'bought', 'both'],
  taxes: ['tax', 'taxis', 'texas'],
  lincoln: ['linking', 'linkin'],
  washington: ['washing'],
  jefferson: ['geofferson'],
  eisenhower: ['isenhower', '아이젠하워'],
  roosevelt: ['rosavelt', 'rosevelt'],
  louisiana: ['luisiana'],
  allegiance: ['legions', 'religion'],
  terrorists: ['terrorist', 'tourists']
};

export function tokenSimilar(t1, t2) {
  if (!t1 || !t2) return false;
  if (t1 === t2) return true;

  if (
    ACCENT_WORD_CONFUSIONS[t1]?.includes(t2) ||
    ACCENT_WORD_CONFUSIONS[t2]?.includes(t1)
  ) {
    return true;
  }

  // Numeric tokens must match exactly
  if (/^\d+$/.test(t1) || /^\d+$/.test(t2)) {
    return t1 === t2;
  }

  if (t1.length >= 3 && t2.length >= 3) {
    const p1 = accentPhoneticKey(t1);
    const p2 = accentPhoneticKey(t2);
    if (p1 === p2 && p1.length >= 2) return true;

    if (Math.min(p1.length, p2.length) >= 4 && levenshtein(p1, p2) <= 1) {
      return true;
    }

    // Prefix/stem check ("amendment" vs "amendments", "vote" vs "voting")
    if (t1.length >= 4 && t2.length >= 4 && (t1.startsWith(t2) || t2.startsWith(t1))) {
      if (Math.abs(t1.length - t2.length) <= 3) return true;
    }

    const maxLen = Math.max(t1.length, t2.length);
    const maxDist = maxLen >= 8 ? 2 : maxLen >= 4 ? 1 : 0;
    if (maxDist > 0 && levenshtein(t1, t2) <= maxDist) return true;
  }
  return false;
}

function expandOfficialVariants(officialAnswer) {
  const variants = new Set();
  const raw = String(officialAnswer || '');

  variants.add(normalizeText(raw.replace(/[()]/g, ' ')));

  const withoutParens = raw.replace(/\([^)]*\)/g, ' ');
  const normNoParens = normalizeText(withoutParens);
  if (normNoParens) variants.add(normNoParens);

  const withoutMiddle = raw
    .replace(/[()]/g, ' ')
    .replace(/\b[A-Z]\.\s+/g, ' ')
    .replace(/,?\s*\bJr\.?\b/gi, '');
  const normNoMiddle = normalizeText(withoutMiddle);
  if (normNoMiddle) variants.add(normNoMiddle);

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

  if (raw.includes('/')) {
    for (const part of raw.split('/')) {
      const p = normalizeText(part.replace(/[()]/g, ' '));
      if (p) variants.add(p);
    }
  }

  for (const v of [...variants]) {
    if (/\bday$/.test(v)) {
      const trimmed = v.replace(/\s+day$/, '').trim();
      if (trimmed.length >= 4) variants.add(trimmed);
    }
  }

  variants.delete('');
  return [...variants];
}

function matchSingleAnswer(userNorm, officialAnswer) {
  if (!userNorm) return { matched: false, exact: false, score: 0 };

  const variants = expandOfficialVariants(officialAnswer);
  const userCore = getCoreTokens(userNorm);

  let best = { matched: false, exact: false, score: 0 };

  for (const variant of variants) {
    if (!variant) continue;

    if (userNorm === variant) {
      return { matched: true, exact: true, score: 1 };
    }

    const varCore = getCoreTokens(variant);

    if (userCore.join(' ') === varCore.join(' ') && varCore.length > 0) {
      return { matched: true, exact: true, score: 0.98 };
    }

    if (
      variant.length >= 4 &&
      new RegExp(`\\b${variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(userNorm)
    ) {
      if (0.94 > best.score) best = { matched: true, exact: true, score: 0.94 };
      continue;
    }

    // Whole-phrase phonetic skeleton comparison (catches multi-word accented phrases split differently by STT)
    if (variant.length >= 4 && !/^\d+$/.test(variant)) {
      const pUser = accentPhoneticKey(userCore.join(''));
      const pVar = accentPhoneticKey(varCore.join(''));
      if (pUser && pVar && pVar.length >= 3) {
        if (pUser === pVar) {
          if (0.91 > best.score) best = { matched: true, exact: false, score: 0.91 };
          continue;
        }
        const pRatio = 1 - levenshtein(pUser, pVar) / Math.max(pUser.length, pVar.length);
        if (pRatio >= 0.8) {
          if (pRatio > best.score) best = { matched: true, exact: false, score: pRatio };
          continue;
        }
      }
    }

    if (variant.length >= 4) {
      const dist = levenshtein(userNorm, variant);
      const ratio = 1 - dist / Math.max(userNorm.length, variant.length);
      if (ratio >= 0.78) {
        if (ratio > best.score) best = { matched: true, exact: false, score: ratio };
        continue;
      }
    }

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

      if (varCore.length <= 2) {
        if (recall === 1 && (precision >= 0.3 || userCore.length <= 6)) {
          const sc = 0.85 * recall + 0.15 * precision;
          if (sc > best.score) {
            best = { matched: true, exact: recall === 1 && precision === 1, score: sc };
          }
        }
      } else {
        if (recall >= 0.6 && precision >= 0.36) {
          const sc = (recall + precision) / 2;
          if (sc > best.score) {
            best = { matched: true, exact: recall >= 0.9, score: sc };
          }
        }
      }
    }
  }

  return best;
}

function splitMultiInput(input) {
  return String(input || '')
    .split(/[\n,;]+|\band\b|\balso\b/gi)
    .map((s) => s.trim())
    .filter(Boolean);
}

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
          : 'Correct! (Accented pronunciation / wording variation accepted per USCIS guidelines.)'
      };
    }

    return {
      isCorrect: false,
      status: 'incorrect',
      matchedAnswers: [],
      requiredCount: 1,
      message:
        'Not quite a match — compare with the official USCIS answers below (you can retry voice or override if your phrasing matched).'
    };
  }

  // Multi-answer question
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

  // Fallback: token & substring scan across full spoken transcript when user didn't say "and"
  if (matchedDisplay.length < required) {
    const fullNorm = normalizeText(rawInput);
    const fullTokens = getCoreTokens(fullNorm);
    for (const ans of accepted) {
      if (matchedSet.has(ans)) continue;
      const variants = expandOfficialVariants(ans);
      for (const v of variants) {
        if (v.length >= 3 && fullNorm.includes(v)) {
          matchedSet.add(ans);
          matchedDisplay.push(ans);
          break;
        }
        const vTokens = getCoreTokens(v);
        if (vTokens.length === 1 && fullTokens.some((ft) => tokenSimilar(ft, vTokens[0]))) {
          matchedSet.add(ans);
          matchedDisplay.push(ans);
          anyFuzzy = true;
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
