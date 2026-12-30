/**
 * USCIS English Reading & Writing Test Controller.
 *
 * Implements:
 * 1. Reading Tab:
 *    - Official 1-of-3 Exam Simulator + Practice All Sentences
 *    - Web Speech Recognition reading evaluation with word-by-word feedback
 *    - Example audio playback & self-check fallback
 *    - Click-to-pronounce Official USCIS Reading Vocabulary List
 *
 * 2. Writing Tab:
 *    - Official 1-of-3 Dictation Exam Simulator + Practice All Sentences
 *    - Spoken USCIS officer dictation (Natural & Slow speeds)
 *    - Authentic USCIS writing grader (accepts 50/fifty, 100/one hundred, minor punctuation/case)
 *      with word-by-word visual diff
 *    - Click-to-pronounce Official USCIS Writing Vocabulary List
 */

import {
  isDictationSupported,
  speakText,
  stopSpeaking,
  startDictation,
  stopDictation,
  releasePersistentMic
} from './speech.js?v=5';
import { accentPhoneticKey, tokenSimilar } from './answerMatcher.js?v=5';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const NUMBER_EQUIV = [
  [/\bone hundred\b/g, '100'],
  [/\bfifty\b/g, '50'],
  [/\bsecond\b/g, '2nd'],
  [/\bfirst\b/g, '1st'],
  [/\bu\.s\.\b/g, 'us'],
  [/\bu s\b/g, 'us'],
  [/\bd\.c\.\b/g, 'dc'],
  [/\bd c\b/g, 'dc']
];

function normalizeForComparison(str) {
  let s = String(str || '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^a-z0-9'\s.]/g, ' ');

  for (const [rx, rep] of NUMBER_EQUIV) {
    s = s.replace(rx, rep);
  }

  return s
    .replace(/\./g, '')
    .replace(/'/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWords(sentence) {
  return String(sentence || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function normalizeWord(w) {
  return normalizeForComparison(w).replace(/\s+/g, '');
}

const READING_HOMOPHONES = {
  right: ['write', 'wright', 'rights', 'ride', 'light'],
  one: ['won', '1', 'want'],
  for: ['four', '4'],
  to: ['too', 'two', '2'],
  here: ['hear', 'her', 'hair'],
  there: ['their', 'theyre', 'dare'],
  the: ['de', 'da', 'ze', 'a'],
  father: ['fader', 'fazer', 'farther'],
  three: ['tree', 'free', '3'],
  south: ['sout', 'souse'],
  north: ['nort', 'norse'],
  vote: ['boat', 'bote', 'boating', 'votes', 'bought'],
  capital: ['capitol', 'capitals'],
  states: ['state', 'estates', 'estate'],
  state: ['states', 'estate', 'estates'],
  lives: ['live', 'leaves', 'leafs'],
  lived: ['live', 'leave'],
  elects: ['elect'],
  meets: ['meet', 'meats'],
  pay: ['bay', 'paid'],
  taxes: ['tax', 'texas', 'taxis'],
  senators: ['senator', 'centers'],
  citizens: ['citizen'],
  citizen: ['citizens'],
  presidents: ['president', 'precedents'],
  president: ['presidents', 'precedent', 'resident'],
  pacific: ['specific', 'facific'],
  colors: ['color', 'callers'],
  us: ['united'],
  our: ['are', 'hour'],
  do: ['due', 'dew'],
  who: ['how'],
  be: ['bee']
};

function simpleEditDist(a, b) {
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

function readingWordMatches(spokenWord, targetWord) {
  if (!spokenWord || !targetWord) return false;
  if (spokenWord === targetWord) return true;
  if (READING_HOMOPHONES[targetWord]?.includes(spokenWord)) return true;

  // L2 non-native accent phonetic check (per USCIS Policy Manual: accents are never penalized!)
  if (targetWord.length >= 3 && spokenWord.length >= 3) {
    if (tokenSimilar(spokenWord, targetWord)) return true;
    const pSpoken = accentPhoneticKey(spokenWord);
    const pTarget = accentPhoneticKey(targetWord);
    if (pSpoken && pTarget && pSpoken === pTarget) return true;
  }

  if (spokenWord.length >= 5 && targetWord.length >= 5) {
    if (simpleEditDist(spokenWord, targetWord) <= 1) return true;
  }
  return false;
}

/**
 * Evaluate spoken reading transcript against target USCIS sentence.
 * Per USCIS reading guidelines: clear meaning without skipping content words passes.
 * Accounts for common Web Speech homophones ("write" for "right", "won" for "one", etc.).
 */
function gradeReadingTranscript(transcript, targetSentence) {
  const targetTokens = tokenizeWords(targetSentence);
  const spokenNorm = normalizeForComparison(transcript);
  const spokenWords = spokenNorm.split(' ').filter(Boolean);

  // Align spoken words sequentially against target tokens
  const wordStates = [];
  let spokenIdx = 0;
  let matchedCount = 0;

  for (const rawWord of targetTokens) {
    const cleanTarget = normalizeWord(rawWord);
    // Look ahead slightly in spokenWords for a match
    let foundAt = -1;
    for (let j = spokenIdx; j < Math.min(spokenWords.length, spokenIdx + 4); j++) {
      if (readingWordMatches(spokenWords[j], cleanTarget)) {
        foundAt = j;
        break;
      }
    }
    if (foundAt >= 0) {
      wordStates.push({ word: rawWord, matched: true });
      matchedCount += 1;
      spokenIdx = foundAt + 1;
    } else if (spokenWords.some((sw) => readingWordMatches(sw, cleanTarget))) {
      wordStates.push({ word: rawWord, matched: true });
      matchedCount += 1;
    } else {
      wordStates.push({ word: rawWord, matched: false });
    }
  }

  const ratio = targetTokens.length > 0 ? matchedCount / targetTokens.length : 0;
  // Pass if >= 75% of words matched (tolerant of browser mic drops on short articles)
  const passed = ratio >= 0.75;

  return {
    passed,
    ratio,
    matchedCount,
    totalWords: targetTokens.length,
    wordStates
  };
}

/**
 * Evaluate typed writing attempt against target USCIS dictated sentence.
 * Follows USCIS writing rules:
 * - Accepts 50 <-> fifty, 100 <-> one hundred, U.S. <-> US, D.C. <-> DC
 * - Accepts minor capitalization or punctuation differences (with a friendly tip)
 * - Flags misspelled, missing, or extra content words
 */
function gradeWritingAttempt(userInput, targetSentence) {
  const rawInput = (userInput || '').trim();
  if (!rawInput) {
    return {
      passed: false,
      exact: false,
      message: 'Please write the sentence before checking.',
      diffHtml: ''
    };
  }

  const normUser = normalizeForComparison(rawInput);
  const normTarget = normalizeForComparison(targetSentence);

  const targetTokens = tokenizeWords(targetSentence);
  const userTokens = tokenizeWords(rawInput);

  // Build normalized token streams for visual diff
  const normTargetTokens = normTarget.split(' ').filter(Boolean);
  const normUserTokens = normUser.split(' ').filter(Boolean);

  const isMeaningExact = normUser === normTarget;

  // Build word-by-word diff HTML against target words
  const diffParts = [];
  let uIdx = 0;
  for (let i = 0; i < normTargetTokens.length; i++) {
    const tWord = normTargetTokens[i];
    const displayTarget = targetTokens[i] || tWord;
    if (uIdx < normUserTokens.length && normUserTokens[uIdx] === tWord) {
      diffParts.push(`<span class="diff-ok">${escapeHtml(displayTarget)}</span>`);
      uIdx += 1;
    } else if (uIdx + 1 < normUserTokens.length && normUserTokens[uIdx + 1] === tWord) {
      diffParts.push(`<span class="diff-extra" title="Extra word">${escapeHtml(userTokens[uIdx] || normUserTokens[uIdx])}</span>`);
      diffParts.push(`<span class="diff-ok">${escapeHtml(displayTarget)}</span>`);
      uIdx += 2;
    } else if (uIdx < normUserTokens.length) {
      diffParts.push(
        `<span class="diff-miss"><del>${escapeHtml(userTokens[uIdx] || normUserTokens[uIdx])}</del> → <strong>${escapeHtml(displayTarget)}</strong></span>`
      );
      uIdx += 1;
    } else {
      diffParts.push(`<span class="diff-miss"><strong>${escapeHtml(displayTarget)}</strong> (missing)</span>`);
    }
  }
  while (uIdx < normUserTokens.length) {
    diffParts.push(`<span class="diff-extra" title="Extra word">${escapeHtml(userTokens[uIdx] || normUserTokens[uIdx])}</span>`);
    uIdx += 1;
  }

  if (isMeaningExact) {
    const exactCasePunct = rawInput === targetSentence;
    return {
      passed: true,
      exact: exactCasePunct,
      message: exactCasePunct
        ? 'Perfect! Exact spelling, capitalization, and punctuation.'
        : 'Passed! All words are spelled accurately (USCIS accepts minor capitalization or punctuation differences).',
      diffHtml: diffParts.join(' ')
    };
  }

  return {
    passed: false,
    exact: false,
    message: 'Check the highlighted spelling or word differences below and try again.',
    diffHtml: diffParts.join(' ')
  };
}

export function createEnglishTestController({ onRecordStat }) {
  const $ = (id) => document.getElementById(id);

  let data = null;

  // Reading state
  let readSession = null;
  // Writing state
  let writeSession = null;

  function setData(englishData) {
    data = englishData;
    renderVocabGrid('reading-vocab-grid', data.reading.vocabulary);
    renderVocabGrid('writing-vocab-grid', data.writing.vocabulary);
  }

  function renderVocabGrid(containerId, vocabObj) {
    const el = $(containerId);
    if (!el || !vocabObj) return;

    el.innerHTML = Object.entries(vocabObj)
      .map(
        ([group, words]) => `
      <div class="vocab-group">
        <h4 class="vocab-group-title">${escapeHtml(group)}</h4>
        <div class="vocab-chips">
          ${words
            .map(
              (w) =>
                `<button type="button" class="vocab-chip js-speak-word" data-word="${escapeHtml(w.replace(/\s*\([^)]+\)/g, ''))}" title="Click to hear pronunciation">🔊 ${escapeHtml(w)}</button>`
            )
            .join('')}
        </div>
      </div>`
      )
      .join('');
  }

  // ==================== READING MODE ====================
  function startReading(isExam) {
    if (!data) return;
    stopSpeaking();
    stopDictation();

    const pool = shuffleArray(data.reading.sentences);
    const sentences = isExam ? pool.slice(0, 3) : pool;

    readSession = {
      isExam,
      sentences,
      index: 0,
      passedCount: 0,
      attempts: [],
      doneCurrent: false
    };

    $('reading-setup').classList.add('hidden');
    $('reading-summary').classList.add('hidden');
    $('reading-active').classList.remove('hidden');

    $('reading-browser-note').classList.toggle('hidden', isDictationSupported());
    renderReadingSentence();
  }

  function renderReadingSentence() {
    if (!readSession) return;
    stopDictation();

    const sentence = readSession.sentences[readSession.index];
    readSession.doneCurrent = false;

    const total = readSession.sentences.length;
    $('reading-mode-badge').textContent = readSession.isExam
      ? 'Official Reading Exam (1 of 3 to Pass)'
      : 'Reading Practice';
    $('reading-progress-text').textContent = `Sentence ${readSession.index + 1} of ${total}`;
    $('reading-progress-fill').style.width = `${Math.round((readSession.index / total) * 100)}%`;

    $('reading-tablet-sentence').innerHTML = tokenizeWords(sentence)
      .map((w) => `<span class="read-word">${escapeHtml(w)}</span>`)
      .join(' ');

    $('reading-transcript-box').textContent = isDictationSupported()
      ? 'Click “Read Aloud” and read the sentence on the tablet clearly.'
      : 'Read the sentence aloud, then click “I Read It Clearly” or hear the example audio.';

    $('reading-feedback-box').classList.add('hidden');
    $('btn-read-mic').classList.remove('recording');
    $('btn-read-mic').textContent = '🎙️ Read Aloud';
    $('btn-read-mic').disabled = !isDictationSupported();
  }

  function beginReadingMic() {
    if (!readSession || readSession.doneCurrent) return;
    stopSpeaking();

    const sentence = readSession.sentences[readSession.index];

    const micBtn = $('btn-read-mic');
    const setReadMeter = (vis, pct = 0) => {
      const w = $('reading-mic-meter');
      const f = $('reading-mic-meter-fill');
      if (!w || !f) return;
      w.classList.toggle('hidden', !vis);
      f.style.width = `${pct}%`;
    };

    startDictation({
      multiPart: false,
      silenceMs: 1900,
      onLevel: (pct) => setReadMeter(true, pct),
      onStateChange: (st, msg) => {
        if (st === 'starting') {
          micBtn.disabled = true;
          micBtn.classList.remove('recording');
          micBtn.textContent = '⏳ Starting Mic...';
          setReadMeter(true, 0);
          $('reading-transcript-box').textContent = 'Opening microphone...';
        } else if (st === 'listening') {
          micBtn.disabled = false;
          micBtn.classList.add('recording');
          micBtn.textContent = '✓ Done Reading';
          setReadMeter(true, 0);
          $('reading-transcript-box').textContent = '🔴 Microphone live — read the sentence on the tablet now!';
        } else if (st === 'hearing') {
          $('reading-transcript-box').textContent = '🔊 Hearing your voice... (pause or tap Done Reading when finished)';
        } else if (st === 'transcribing') {
          micBtn.disabled = true;
          micBtn.classList.remove('recording');
          micBtn.textContent = '🧠 Transcribing...';
          setReadMeter(false, 0);
        } else if (st === 'idle') {
          micBtn.disabled = false;
          micBtn.classList.remove('recording');
          micBtn.textContent = '🎙️ Read Aloud';
          setReadMeter(false, 0);
          if (msg && readSession && !readSession.doneCurrent) {
            $('reading-transcript-box').textContent = msg;
          }
        }
      },
      onTranscript: (text) => {
        $('reading-transcript-box').textContent = text ? `Heard: “${text}”` : '🔴 Microphone live — read now!';
      },
      onFinal: (finalText, alternatives) => {
        micBtn.disabled = false;
        micBtn.classList.remove('recording');
        micBtn.textContent = '🎙️ Read Aloud';

        if (!readSession || readSession.doneCurrent) return;

        // Check all speech recognition alternatives for fairest evaluation
        const candidates = [finalText, ...alternatives].filter(Boolean);
        let best = gradeReadingTranscript(finalText, sentence);
        let bestText = finalText;

        for (const cand of candidates) {
          const res = gradeReadingTranscript(cand, sentence);
          if (res.ratio > best.ratio) {
            best = res;
            bestText = cand;
          }
        }

        // Highlight matched vs missed words directly on the tablet!
        $('reading-tablet-sentence').innerHTML = best.wordStates
          .map(
            (ws) =>
              `<span class="read-word ${ws.matched ? 'word-ok' : 'word-warn'}">${escapeHtml(ws.word)}</span>`
          )
          .join(' ');

        $('reading-transcript-box').textContent = `Heard: “${bestText}”`;
        finishReadingAttempt(best.passed, bestText, best);
      },
      onError: (msg) => {
        micBtn.disabled = false;
        micBtn.classList.remove('recording');
        micBtn.textContent = '🎙️ Read Aloud';
        $('reading-transcript-box').textContent = msg;
      },
      onEnd: () => {
        micBtn.disabled = false;
        micBtn.classList.remove('recording');
        micBtn.textContent = '🎙️ Read Aloud';
      }
    });
  }

  function finishReadingAttempt(passed, heardText, gradeDetails = null) {
    if (!readSession || readSession.doneCurrent) return;
    readSession.doneCurrent = true;

    const sentence = readSession.sentences[readSession.index];
    if (passed) readSession.passedCount += 1;

    readSession.attempts.push({ sentence, heard: heardText, passed });
    onRecordStat?.(passed);

    const fb = $('reading-feedback-box');
    fb.classList.remove('hidden', 'is-correct', 'is-wrong');
    fb.classList.add(passed ? 'is-correct' : 'is-wrong');

    $('reading-feedback-title').textContent = passed
      ? '✓ Clear Reading — Sentence Passed!'
      : '◐ Try Again or Review Highlighted Words';

    $('reading-feedback-msg').textContent = passed
      ? readSession.isExam
        ? 'You read 1 sentence correctly — under official USCIS rules, you passed the Reading Test!'
        : `Great pronunciation! (${gradeDetails ? `${gradeDetails.matchedCount}/${gradeDetails.totalWords} words matched` : 'Self-verified'})`
      : `Matched ${gradeDetails ? `${gradeDetails.matchedCount} of ${gradeDetails.totalWords}` : 'some'} words. You can listen to the example, retry, or self-verify if the mic misheard you.`;

    $('btn-reading-override').classList.toggle('hidden', passed);
    $('btn-reading-retry').classList.toggle('hidden', passed || !isDictationSupported());

    const examEnded =
      readSession.isExam &&
      (readSession.passedCount >= 1 || readSession.index >= readSession.sentences.length - 1);
    const isLast = readSession.index >= readSession.sentences.length - 1;
    $('btn-reading-next').textContent =
      examEnded || isLast ? 'View Reading Result →' : 'Next Sentence →';
  }

  function advanceReading() {
    if (!readSession) return;
    const examEnded =
      readSession.isExam &&
      (readSession.passedCount >= 1 || readSession.index >= readSession.sentences.length - 1);
    const isLast = readSession.index >= readSession.sentences.length - 1;

    if (examEnded || isLast) {
      renderReadingSummary();
      return;
    }
    readSession.index += 1;
    renderReadingSentence();
  }

  function renderReadingSummary() {
    const snap = readSession;
    $('reading-active').classList.add('hidden');
    const sum = $('reading-summary');
    sum.classList.remove('hidden');

    const passed = snap.isExam ? snap.passedCount >= 1 : snap.passedCount > 0;
    sum.innerHTML = `
      <div class="summary-hero">
        <div class="summary-verdict ${passed ? 'verdict-pass' : 'verdict-fail'}">
          ${snap.isExam ? (passed ? '✓ Passed USCIS Reading Test' : 'Did Not Pass — Try Again') : 'Reading Practice Complete'}
        </div>
        <h3 class="summary-score">${snap.passedCount} / ${snap.attempts.length} Clear</h3>
        <p style="color:var(--text-muted);margin:8px 0 0">
          ${
            snap.isExam
              ? 'On the real USCIS exam, you must correctly read 1 out of up to 3 sentences.'
              : 'Great job practicing official USCIS reading vocabulary!'
          }
        </p>
      </div>
      <div class="summary-review-list">
        ${snap.attempts
          .map(
            (a) => `
          <div class="review-row ${a.passed ? 'hit' : 'missed'}">
            <div style="font-weight:700">${a.passed ? '✓' : '✕'} ${escapeHtml(a.sentence)}</div>
            <div style="color:var(--text-muted)">Heard: ${escapeHtml(a.heard)}</div>
          </div>`
          )
          .join('')}
      </div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button type="button" class="btn btn-primary" id="btn-reading-restart">Try Another Reading Test</button>
      </div>
    `;
    $('btn-reading-restart').addEventListener('click', () => stopReading(true));
  }

  function stopReading(returnToSetup = true) {
    stopSpeaking();
    stopDictation(false);
    releasePersistentMic();
    $('reading-mic-meter')?.classList.add('hidden');
    readSession = null;
    if (returnToSetup) {
      $('reading-active').classList.add('hidden');
      $('reading-summary').classList.add('hidden');
      $('reading-setup').classList.remove('hidden');
    }
  }

  // ==================== WRITING MODE ====================
  function startWriting(isExam) {
    if (!data) return;
    stopSpeaking();
    stopDictation();

    const pool = shuffleArray(data.writing.sentences);
    const sentences = isExam ? pool.slice(0, 3) : pool;

    writeSession = {
      isExam,
      sentences,
      index: 0,
      passedCount: 0,
      attempts: [],
      doneCurrent: false
    };

    $('writing-setup').classList.add('hidden');
    $('writing-summary').classList.add('hidden');
    $('writing-active').classList.remove('hidden');
    renderWritingSentence();
  }

  function renderWritingSentence() {
    if (!writeSession) return;
    const sentence = writeSession.sentences[writeSession.index];
    writeSession.doneCurrent = false;

    const total = writeSession.sentences.length;
    $('writing-mode-badge').textContent = writeSession.isExam
      ? 'Official Writing Exam (1 of 3 to Pass)'
      : 'Writing Dictation Practice';
    $('writing-progress-text').textContent = `Sentence ${writeSession.index + 1} of ${total}`;
    $('writing-progress-fill').style.width = `${Math.round((writeSession.index / total) * 100)}%`;

    $('writing-feedback-box').classList.add('hidden');
    const input = $('writing-input');
    input.value = '';
    input.disabled = false;
    $('btn-writing-check').disabled = false;
    $('btn-writing-reveal').disabled = false;
    input.focus();

    // Speak the sentence automatically like the USCIS officer dictating!
    speakText(sentence, { rate: 0.92 });
  }

  function checkWriting(skipped = false) {
    if (!writeSession || writeSession.doneCurrent) return;
    const sentence = writeSession.sentences[writeSession.index];
    const raw = $('writing-input').value.trim();

    if (!skipped && !raw) {
      $('writing-input').focus();
      return;
    }

    writeSession.doneCurrent = true;
    $('writing-input').disabled = true;
    $('btn-writing-check').disabled = true;
    $('btn-writing-reveal').disabled = true;

    const graded = skipped
      ? {
          passed: false,
          message: 'Sentence revealed — review the spelling below.',
          diffHtml: `<span class="diff-ok">${escapeHtml(sentence)}</span>`
        }
      : gradeWritingAttempt(raw, sentence);

    if (graded.passed) writeSession.passedCount += 1;
    writeSession.attempts.push({
      sentence,
      typed: skipped ? '(Revealed / Skipped)' : raw,
      passed: graded.passed
    });
    onRecordStat?.(graded.passed);

    const fb = $('writing-feedback-box');
    fb.classList.remove('hidden', 'is-correct', 'is-wrong');
    fb.classList.add(graded.passed ? 'is-correct' : 'is-wrong');

    $('writing-feedback-title').textContent = graded.passed
      ? '✓ Sentence Passed!'
      : '✕ Review Spelling & Words';
    $('writing-feedback-msg').textContent = graded.message;
    $('writing-diff-display').innerHTML = graded.diffHtml;
    $('writing-official-sentence').textContent = sentence;

    const examEnded =
      writeSession.isExam &&
      (writeSession.passedCount >= 1 || writeSession.index >= writeSession.sentences.length - 1);
    const isLast = writeSession.index >= writeSession.sentences.length - 1;
    $('btn-writing-next').textContent =
      examEnded || isLast ? 'View Writing Result →' : 'Next Sentence →';
  }

  function advanceWriting() {
    if (!writeSession) return;
    const examEnded =
      writeSession.isExam &&
      (writeSession.passedCount >= 1 || writeSession.index >= writeSession.sentences.length - 1);
    const isLast = writeSession.index >= writeSession.sentences.length - 1;

    if (examEnded || isLast) {
      renderWritingSummary();
      return;
    }
    writeSession.index += 1;
    renderWritingSentence();
  }

  function renderWritingSummary() {
    const snap = writeSession;
    $('writing-active').classList.add('hidden');
    const sum = $('writing-summary');
    sum.classList.remove('hidden');

    const passed = snap.isExam ? snap.passedCount >= 1 : snap.passedCount > 0;
    sum.innerHTML = `
      <div class="summary-hero">
        <div class="summary-verdict ${passed ? 'verdict-pass' : 'verdict-fail'}">
          ${snap.isExam ? (passed ? '✓ Passed USCIS Writing Test' : 'Did Not Pass — Keep Practicing') : 'Writing Practice Complete'}
        </div>
        <h3 class="summary-score">${snap.passedCount} / ${snap.attempts.length} Passed</h3>
        <p style="color:var(--text-muted);margin:8px 0 0">
          ${
            snap.isExam
              ? 'On the real USCIS exam, you must correctly write 1 out of up to 3 dictated sentences.'
              : 'Great spelling practice with official USCIS writing vocabulary!'
          }
        </p>
      </div>
      <div class="summary-review-list">
        ${snap.attempts
          .map(
            (a) => `
          <div class="review-row ${a.passed ? 'hit' : 'missed'}">
            <div style="font-weight:700">${a.passed ? '✓' : '✕'} Dictated: ${escapeHtml(a.sentence)}</div>
            <div style="color:var(--text-muted)">You wrote: <strong>${escapeHtml(a.typed)}</strong></div>
          </div>`
          )
          .join('')}
      </div>
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button type="button" class="btn btn-primary" id="btn-writing-restart">Try Another Writing Test</button>
      </div>
    `;
    $('btn-writing-restart').addEventListener('click', () => stopWriting(true));
  }

  function stopWriting(returnToSetup = true) {
    stopSpeaking();
    writeSession = null;
    if (returnToSetup) {
      $('writing-active').classList.add('hidden');
      $('writing-summary').classList.add('hidden');
      $('writing-setup').classList.remove('hidden');
    }
  }

  function bindEvents() {
    // Reading controls
    $('btn-start-reading-exam').addEventListener('click', () => startReading(true));
    $('btn-start-reading-practice').addEventListener('click', () => startReading(false));
    $('btn-quit-reading').addEventListener('click', () => stopReading(true));

    $('btn-read-mic').addEventListener('click', () => {
      if (!readSession || readSession.doneCurrent) return;
      if ($('btn-read-mic').classList.contains('recording')) {
        stopDictation(true);
      } else {
        beginReadingMic();
      }
    });

    $('btn-reading-retry').addEventListener('click', () => {
      if (!readSession || !readSession.doneCurrent) return;
      const last = readSession.attempts[readSession.attempts.length - 1];
      if (last && !last.passed) {
        readSession.attempts.pop();
      }
      readSession.doneCurrent = false;
      renderReadingSentence();
      beginReadingMic();
    });

    $('btn-read-listen-example').addEventListener('click', () => {
      if (!readSession) return;
      speakText(readSession.sentences[readSession.index], { rate: 0.9 });
    });

    $('btn-read-self-pass').addEventListener('click', () => {
      finishReadingAttempt(true, '(Self-verified reading aloud)');
    });

    $('btn-reading-override').addEventListener('click', () => {
      if (!readSession || !readSession.doneCurrent) return;
      const last = readSession.attempts[readSession.attempts.length - 1];
      if (!last || last.passed) return;
      last.passed = true;
      readSession.passedCount += 1;
      onRecordStat?.(true, { adjustCorrection: true });
      const fb = $('reading-feedback-box');
      fb.classList.remove('is-wrong');
      fb.classList.add('is-correct');
      $('reading-feedback-title').textContent = '✓ Marked Passed (Self-Check)';
      $('btn-reading-override').classList.add('hidden');
      if (readSession.isExam) {
        $('btn-reading-next').textContent = 'View Reading Result →';
      }
    });

    $('btn-reading-next').addEventListener('click', advanceReading);

    // Writing controls
    $('btn-start-writing-exam').addEventListener('click', () => startWriting(true));
    $('btn-start-writing-practice').addEventListener('click', () => startWriting(false));
    $('btn-quit-writing').addEventListener('click', () => stopWriting(true));

    $('btn-writing-play').addEventListener('click', () => {
      if (!writeSession) return;
      speakText(writeSession.sentences[writeSession.index], { rate: 0.92 });
    });

    $('btn-writing-play-slow').addEventListener('click', () => {
      if (!writeSession) return;
      speakText(writeSession.sentences[writeSession.index], { rate: 0.72 });
    });

    $('writing-form').addEventListener('submit', (e) => {
      e.preventDefault();
      checkWriting(false);
    });

    $('btn-writing-reveal').addEventListener('click', () => checkWriting(true));
    $('btn-writing-next').addEventListener('click', advanceWriting);

    // Click-to-hear vocabulary chips across both Reading & Writing
    document.addEventListener('click', (e) => {
      const chip = e.target.closest('.js-speak-word');
      if (chip) {
        speakText(chip.dataset.word, { rate: 0.9 });
      }
    });
  }

  return {
    setData,
    bindEvents,
    stopAll: () => {
      stopReading(true);
      stopWriting(true);
    }
  };
}
