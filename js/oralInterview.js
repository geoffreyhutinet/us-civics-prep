/**
 * Realistic Voice-Interactive USCIS Oral Civics Interview Simulator.
 *
 * Replicates the real naturalization interview:
 * - Official question counts & early-stop pass/fail thresholds
 *   (2025: up to 20 Qs, pass at 12, fail at 9 wrong; 2008 / 65-20: up to 10 Qs, pass at 6, fail at 5 wrong)
 * - Spoken USCIS officer reads greeting, questions, feedback, and final pass/fail outcome
 * - Hands-free auto-listen after officer finishes speaking (or push-to-talk)
 * - Voice command support: say "repeat" / "repeat the question" to hear the question again
 * - Checks all SpeechRecognition alternatives via our smart USCIS grader for high spoken accuracy
 * - Includes Listen-Only mode (hide question text) + typed fallback + self-check override
 */

import {
  isSpeechSupported,
  isDictationSupported,
  DEFAULT_NEURAL_VOICE_ID,
  NEURAL_VOICE_REGISTRY,
  DEFAULT_STT_MODEL_ID,
  STT_MODEL_REGISTRY,
  setPreferredSttModel,
  getCachedPiperVoiceIds,
  getBrowserEnglishVoices,
  normalizeStoredVoiceURI,
  setGlobalVoicePrefs,
  speakText,
  stopSpeaking,
  startDictation,
  stopDictation,
  acquirePersistentMic,
  releasePersistentMic,
  ensureWhisperPipeline,
  waitMs
} from './speech.js?v=5';
import { gradeTypedAnswer } from './answerMatcher.js?v=5';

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

const REPEAT_PHRASES = [
  'repeat',
  'repeat that',
  'repeat the question',
  'say that again',
  'can you repeat',
  'can you repeat that',
  'could you repeat that',
  'pardon',
  'what was the question'
];

function isRepeatCommand(text) {
  const norm = String(text || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, '')
    .trim();
  return REPEAT_PHRASES.some((p) => norm === p || norm.startsWith('please ' + p));
}

export function createOralInterviewController({
  getAppState,
  onSaveVoicePrefs,
  getBank,
  getAllResolvedQuestions,
  getSimFormat,
  onRecordAnswer,
  onFlagMissed,
  onFocusAddress
}) {
  const $ = (id) => document.getElementById(id);

  let session = null;
  let autoAdvanceTimer = null;
  let turnCounter = 0;

  function clearTimers() {
    if (autoAdvanceTimer) {
      clearTimeout(autoAdvanceTimer);
      autoAdvanceTimer = null;
    }
  }

  function setMicMeter(visible, pct = 0) {
    const wrap = $('oral-mic-meter');
    const fill = $('oral-mic-meter-fill');
    if (!wrap || !fill) return;
    wrap.classList.toggle('hidden', !visible);
    fill.style.width = `${pct}%`;
  }

  async function populateVoicePicker() {
    const sel = $('oral-voice-select');
    if (!sel) return;
    const state = getAppState();
    const savedURI = normalizeStoredVoiceURI(state?.voiceURI || sel.value || DEFAULT_NEURAL_VOICE_ID);
    const cachedPiper = await getCachedPiperVoiceIds();

    const piperVoices = NEURAL_VOICE_REGISTRY.filter((v) => v.engine === 'piper');
    const kokoroVoices = NEURAL_VOICE_REGISTRY.filter((v) => v.engine === 'kokoro');
    const browserVoices = getBrowserEnglishVoices();

    const piperGroup = `<optgroup label="⚡ Piper Human Neural Voices (Fast Local AI · Recommended)">
      ${piperVoices
        .map((v) => {
          const cachedTag = cachedPiper.has(v.id) ? '✓ Ready' : `${v.sizeMB}MB once`;
          return `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)} — ${escapeHtml(v.accent)} · ${escapeHtml(v.style)} [${cachedTag}]</option>`;
        })
        .join('')}
    </optgroup>`;

    const kokoroGroup = `<optgroup label="✨ Kokoro-82M Studio AI Voices (Ultra-Lifelike · 92MB Shared)">
      ${kokoroVoices
        .map(
          (v) =>
            `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)} — ${escapeHtml(v.accent)} · ${escapeHtml(v.style)}</option>`
        )
        .join('')}
    </optgroup>`;

    const browserGroup =
      browserVoices.length > 0
        ? `<optgroup label="🖥️ Browser / OS Built-in Voices (0MB Instant Fallback)">
            ${browserVoices
              .map(
                (v) =>
                  `<option value="${escapeHtml(`browser:${v.voiceURI}`)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`
              )
              .join('')}
          </optgroup>`
        : '';

    sel.innerHTML = piperGroup + kokoroGroup + browserGroup;

    if (savedURI && [...sel.options].some((o) => o.value === savedURI)) {
      sel.value = savedURI;
    } else {
      sel.value = DEFAULT_NEURAL_VOICE_ID;
    }

    if (state?.speechRate && $('oral-rate-select')) {
      const rateStr = String(state.speechRate);
      if ([...$('oral-rate-select').options].some((o) => o.value === rateStr)) {
        $('oral-rate-select').value = rateStr;
      }
    }

    setGlobalVoicePrefs({
      voiceURI: sel.value,
      rate: parseFloat($('oral-rate-select')?.value || '0.96')
    });

    const sttSel = $('oral-stt-select');
    if (sttSel) {
      const savedStt = state?.sttModelId || DEFAULT_STT_MODEL_ID;
      sttSel.innerHTML = STT_MODEL_REGISTRY.map(
        (m) =>
          `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} [${escapeHtml(m.badge)}]</option>`
      ).join('');
      if ([...sttSel.options].some((o) => o.value === savedStt)) {
        sttSel.value = savedStt;
      }
      setPreferredSttModel(sttSel.value);
    }
  }

  function getVoiceSettings() {
    return {
      voiceURI: $('oral-voice-select')?.value || '',
      rate: parseFloat($('oral-rate-select')?.value || '0.96'),
      handsFree: Boolean($('oral-handsfree-toggle')?.checked),
      blindMode: Boolean($('oral-blind-toggle')?.checked)
    };
  }

  function setAvatarState(state, statusText) {
    const avatar = $('oral-avatar');
    const statusEl = $('oral-status-text');
    if (!avatar || !statusEl) return;
    avatar.classList.remove('speaking', 'listening', 'passed', 'idle');
    avatar.classList.add(state);
    statusEl.textContent = statusText;
  }

  function renderSetup() {
    const state = getAppState();
    const bank = getBank();
    if (!bank) return;
    const fmt = getSimFormat();
    const hasLoc = Boolean(state.location?.stateCode);

    $('oral-address-banner').classList.toggle('hidden', hasLoc);
    $('oral-browser-note').classList.toggle('hidden', isDictationSupported());

    $('oral-rules-summary').innerHTML = `
      <strong>${escapeHtml(bank.title)}</strong>${state.only6520 ? ' · <strong>★ 65/20 Exemption</strong>' : ''}<br/>
      The USCIS officer will ask up to <strong>${fmt.totalQuestions} questions</strong> aloud.
      The interview ends immediately when you reach <strong>${fmt.passingScore} correct (PASS)</strong> or <strong>${fmt.maxWrong} incorrect</strong>.
    `;

    const startBtn = $('btn-start-oral');
    startBtn.textContent = hasLoc
      ? '🎙️ Begin Official Voice Interview'
      : '🔒 Enter Address to Unlock Voice Interview';
  }

  function stopSession(returnToSetup = true) {
    turnCounter += 1;
    clearTimers();
    stopSpeaking();
    stopDictation(false);
    releasePersistentMic();
    setMicMeter(false, 0);
    session = null;
    if (returnToSetup) {
      $('oral-active').classList.add('hidden');
      $('oral-summary').classList.add('hidden');
      $('oral-setup').classList.remove('hidden');
      renderSetup();
    }
  }

  async function startInterview() {
    const state = getAppState();
    if (!state.location?.stateCode) {
      onFocusAddress?.();
      return;
    }

    const fmt = getSimFormat();
    const pool = getAllResolvedQuestions().filter(
      (q) => (!state.only6520 || q.is6520) && !q.needsAddress
    );
    const chosen = shuffleArray(pool).slice(0, fmt.totalQuestions);
    const settings = getVoiceSettings();

    session = {
      fmt,
      settings,
      questions: chosen,
      index: 0,
      correct: 0,
      wrong: 0,
      answeredCurrent: false,
      results: [],
      aborted: false
    };

    const myTurn = ++turnCounter;

    // Pre-acquire persistent mic stream right on the user's click & pre-warm local Whisper AI
    // in parallel with the officer's spoken intro so Question 1..20 listen seamlessly!
    if (isDictationSupported()) {
      acquirePersistentMic().catch(() => {});
      ensureWhisperPipeline().catch(() => {});
    }

    $('oral-setup').classList.add('hidden');
    $('oral-summary').classList.add('hidden');
    $('oral-active').classList.remove('hidden');
    $('oral-blind-active-toggle').checked = settings.blindMode;
    setMicMeter(false, 0);

    updateScoreHeader();
    $('oral-feedback-box').classList.add('hidden');
    $('oral-transcript-text').textContent = 'Listen to the officer’s introduction...';
    $('oral-question-text').textContent = 'Starting your USCIS civics interview...';
    $('oral-qnum').textContent = 'USCIS Officer';

    const intro = `Welcome to your U.S. citizenship civics interview. I will ask you up to ${fmt.totalQuestions} questions. You need ${fmt.passingScore} correct answers to pass. Say "repeat" anytime if you need me to repeat a question. Let's begin.`;

    setAvatarState('speaking', 'Officer is introducing the interview...');
    await speakText(intro, {
      voiceURI: settings.voiceURI,
      rate: settings.rate
    });

    if (!session || session.aborted || myTurn !== turnCounter) return;
    presentCurrentQuestion();
  }

  function updateScoreHeader() {
    if (!session) return;
    const total = session.questions.length;
    $('oral-progress-text').textContent = `Question ${session.index + 1} of ${total} (Need ${session.fmt.passingScore} to pass)`;
    $('oral-correct-count').textContent = String(session.correct);
    $('oral-wrong-count').textContent = String(session.wrong);
    $('oral-progress-fill').style.width = `${Math.round((session.index / total) * 100)}%`;
  }

  function updateBlindVisibility() {
    if (!session) return;
    const q = session.questions[session.index];
    const hide = session.settings.blindMode && !session.answeredCurrent;
    $('oral-question-text').textContent = hide
      ? '🎧 Listen carefully to the USCIS officer (Listen-Only Mode)'
      : q.question;
    $('oral-question-text').classList.toggle('oral-blind-placeholder', hide);
  }

  async function presentCurrentQuestion() {
    if (!session || session.aborted) return;
    const myTurn = ++turnCounter;
    clearTimers();
    stopDictation(false);
    setMicMeter(false, 0);

    const q = session.questions[session.index];
    session.answeredCurrent = false;
    updateScoreHeader();

    $('oral-qnum').textContent = `Question ${session.index + 1}${q.is6520 ? ' · ★ 65/20' : ''}`;
    updateBlindVisibility();

    const req = q.requiredCount || 1;
    $('oral-req-note').textContent =
      req > 1
        ? `Officer expects ${req} answers — speak them clearly (e.g., "Answer one, and answer two").`
        : 'Speak one official answer clearly when the microphone activates.';

    $('oral-feedback-box').classList.add('hidden');
    $('btn-oral-override').classList.add('hidden');
    $('btn-oral-retry').classList.add('hidden');
    $('oral-transcript-text').textContent = 'Waiting for officer to finish speaking...';
    $('oral-fallback-input').value = '';
    $('oral-fallback-input').disabled = false;
    $('btn-oral-submit-text').disabled = false;
    $('btn-oral-skip').disabled = false;

    const spokenPrompt = `Question ${session.index + 1}. ${q.question}`;
    setAvatarState('speaking', 'Officer is asking the question...');
    $('btn-oral-mic').disabled = false;
    $('btn-oral-mic').classList.remove('recording');
    $('btn-oral-mic').textContent = '🎙️ Tap to Speak';

    await speakText(spokenPrompt, {
      voiceURI: session.settings.voiceURI,
      rate: session.settings.rate
    });

    if (!session || session.aborted || myTurn !== turnCounter || session.answeredCurrent) return;

    // Brief cooldown so laptop speaker echo dies down before recording
    await waitMs(380);

    if (!session || session.aborted || myTurn !== turnCounter || session.answeredCurrent) return;

    if (session.settings.handsFree && isDictationSupported()) {
      beginListening();
    } else {
      setAvatarState('idle', isDictationSupported() ? 'Your turn — tap the microphone or type below.' : 'Your turn — type your answer below.');
      $('oral-transcript-text').textContent = 'Ready for your answer.';
    }
  }

  function beginListening() {
    if (!session || session.answeredCurrent) return;
    stopSpeaking();

    const q = session.questions[session.index];
    const isMulti = (q?.requiredCount || 1) > 1;
    const micBtn = $('btn-oral-mic');
    const listenTurn = turnCounter;

    const started = startDictation({
      multiPart: isMulti,
      silenceMs: isMulti ? 2700 : 1850,
      onLevel: (pct) => {
        if (!session || listenTurn !== turnCounter) return;
        setMicMeter(true, pct);
      },
      onStateChange: (st, msg) => {
        if (!session || listenTurn !== turnCounter) return;
        if (st === 'starting') {
          micBtn.disabled = true;
          micBtn.classList.remove('recording');
          micBtn.textContent = '⏳ Starting Mic...';
          setMicMeter(true, 0);
          setAvatarState('idle', 'Opening microphone...');
          $('oral-transcript-text').textContent = 'Opening microphone...';
        } else if (st === 'listening') {
          micBtn.disabled = false;
          micBtn.classList.add('recording');
          micBtn.textContent = '✓ Done Speaking';
          setMicMeter(true, 0);
          setAvatarState('listening', msg || 'Listening — speak clearly now');
          $('oral-transcript-text').textContent = '🔴 Microphone live — speak your answer now!';
        } else if (st === 'hearing') {
          micBtn.disabled = false;
          micBtn.classList.add('recording');
          micBtn.textContent = '✓ Done Speaking';
          setAvatarState('listening', msg || 'Hearing your voice...');
          $('oral-transcript-text').textContent = '🔊 Hearing your voice... (pause or tap Done Speaking when finished)';
        } else if (st === 'transcribing') {
          micBtn.disabled = true;
          micBtn.classList.remove('recording');
          micBtn.textContent = '🧠 Transcribing...';
          setMicMeter(false, 0);
          setAvatarState('idle', msg || 'Transcribing your answer...');
        } else if (st === 'idle') {
          micBtn.disabled = false;
          micBtn.classList.remove('recording');
          micBtn.textContent = '🎙️ Tap to Speak';
          setMicMeter(false, 0);
          if (msg && session && !session.answeredCurrent) {
            setAvatarState('idle', msg);
            $('oral-transcript-text').textContent = msg;
          }
        }
      },
      onTranscript: (text) => {
        if (!session || listenTurn !== turnCounter) return;
        $('oral-transcript-text').textContent = text ? `“${text}”` : '🔴 Microphone live — speak now!';
        if (text && !text.startsWith('🧠') && !$('oral-fallback-input').disabled) {
          $('oral-fallback-input').value = text;
        }
      },
      onFinal: (finalText, alternatives) => {
        if (!session || listenTurn !== turnCounter || session.answeredCurrent) return;
        micBtn.disabled = false;
        micBtn.classList.remove('recording');
        micBtn.textContent = '🎙️ Tap to Speak';
        setMicMeter(false, 0);

        if (isRepeatCommand(finalText)) {
          repeatCurrentQuestion();
          return;
        }

        evaluateSpokenOrTypedAnswer(finalText, alternatives, false);
      },
      onError: (msg) => {
        if (!session || listenTurn !== turnCounter) return;
        micBtn.disabled = false;
        micBtn.classList.remove('recording');
        micBtn.textContent = '🎙️ Tap to Speak';
        setMicMeter(false, 0);
        setAvatarState('idle', msg);
        $('oral-transcript-text').textContent = msg;
      },
      onEnd: () => {
        if (!session || listenTurn !== turnCounter) return;
        micBtn.disabled = false;
        micBtn.classList.remove('recording');
        micBtn.textContent = '🎙️ Tap to Speak';
        setMicMeter(false, 0);
        if (!session.answeredCurrent) {
          setAvatarState('idle', 'Tap the microphone to speak, or type your answer below.');
        }
      }
    });

    if (!started) {
      setAvatarState('idle', 'Microphone unavailable — type your answer below.');
    }
  }

  async function repeatCurrentQuestion() {
    if (!session || session.aborted) return;
    const myTurn = ++turnCounter;
    stopDictation(false);
    setMicMeter(false, 0);
    const q = session.questions[session.index];
    setAvatarState('speaking', 'Repeating the question...');
    $('oral-transcript-text').textContent = 'Repeating question...';
    await speakText(q.question, {
      voiceURI: session.settings.voiceURI,
      rate: session.settings.rate
    });
    if (!session || session.aborted || myTurn !== turnCounter || session.answeredCurrent) return;
    await waitMs(380);
    if (!session || session.aborted || myTurn !== turnCounter || session.answeredCurrent) return;
    if (session.settings.handsFree && isDictationSupported()) {
      beginListening();
    } else {
      setAvatarState('idle', 'Your turn — tap the microphone to answer.');
    }
  }

  async function evaluateSpokenOrTypedAnswer(primaryText, alternatives = [], skipped = false) {
    if (!session || session.answeredCurrent) return;
    const myTurn = ++turnCounter;
    stopDictation(false);
    setMicMeter(false, 0);
    clearTimers();

    const q = session.questions[session.index];
    const cleanPrimary = (primaryText || '').trim();
    if (!skipped && !cleanPrimary) return;

    session.answeredCurrent = true;
    updateBlindVisibility(); // Reveal question text after answering
    $('oral-fallback-input').disabled = true;
    $('btn-oral-submit-text').disabled = true;
    $('btn-oral-skip').disabled = true;

    let bestGrade = {
      isCorrect: false,
      status: 'incorrect',
      message: 'Skipped — review the official USCIS answers below.'
    };
    let bestTranscript = skipped ? '(Skipped)' : cleanPrimary;

    if (!skipped) {
      const candidates = [cleanPrimary, ...alternatives].filter(Boolean);
      for (const cand of candidates) {
        const g = gradeTypedAnswer(cand, q);
        if (g.isCorrect) {
          bestGrade = g;
          bestTranscript = cand;
          break;
        }
        if (g.status === 'partial' && bestGrade.status !== 'partial') {
          bestGrade = g;
          bestTranscript = cand;
        } else if (bestGrade.message.startsWith('Skipped')) {
          bestGrade = g;
        }
      }
    }

    if (bestGrade.isCorrect) session.correct += 1;
    else session.wrong += 1;

    onRecordAnswer?.(bestGrade.isCorrect);

    session.results.push({
      q,
      userAnswer: bestTranscript,
      isCorrect: bestGrade.isCorrect
    });

    updateScoreHeader();

    $('oral-transcript-text').textContent = skipped
      ? 'Skipped question.'
      : `You said: “${bestTranscript}”`;

    const fb = $('oral-feedback-box');
    fb.classList.remove('hidden', 'is-correct', 'is-wrong');
    fb.classList.add(bestGrade.isCorrect ? 'is-correct' : 'is-wrong');

    $('oral-feedback-title').textContent = bestGrade.isCorrect
      ? '✓ Officer: Correct!'
      : bestGrade.status === 'partial'
        ? '◐ Officer: Partial Answer'
        : '✕ Officer: Incorrect';
    $('oral-feedback-msg').textContent = bestGrade.message;
    $('oral-official-list').innerHTML = q.displayAnswers
      .map((a) => `<li>${escapeHtml(a)}</li>`)
      .join('');

    $('btn-oral-override').classList.toggle('hidden', bestGrade.isCorrect || skipped);
    $('btn-oral-retry').classList.toggle('hidden', bestGrade.isCorrect || skipped || !isDictationSupported());

    const earlyPass = session.correct >= session.fmt.passingScore;
    const earlyFail = session.wrong >= session.fmt.maxWrong;
    const isLast = session.index === session.questions.length - 1;
    const isFinished = earlyPass || earlyFail || isLast;

    $('btn-oral-next').textContent = isFinished
      ? 'Hear Final Result →'
      : 'Next Question →';

    // Spoken officer response!
    setAvatarState(bestGrade.isCorrect ? 'passed' : 'speaking', bestGrade.isCorrect ? 'Officer: Correct!' : 'Officer is reviewing your answer...');
    const spokenResponse = bestGrade.isCorrect
      ? 'Correct.'
      : skipped
        ? `An accepted answer is ${q.displayAnswers[0].replace(/[()]/g, '')}.`
        : `That was not an accepted answer. One official answer is ${q.displayAnswers[0].replace(/[()]/g, '')}.`;

    await speakText(spokenResponse, {
      voiceURI: session.settings.voiceURI,
      rate: session.settings.rate
    });

    if (!session || session.aborted || myTurn !== turnCounter) return;

    // Auto-advance only on correct answers in hands-free mode (so user has time to review or override if misheard!)
    if (session.settings.handsFree && bestGrade.isCorrect) {
      setAvatarState('passed', isFinished ? 'Preparing your interview result...' : 'Moving to next question...');
      autoAdvanceTimer = setTimeout(() => {
        if (myTurn === turnCounter) advanceInterview();
      }, 900);
    } else {
      setAvatarState('idle', isFinished ? 'Click "Hear Final Result" to finish.' : 'Review the official answer, override if misheard, or continue.');
    }
  }

  function retryCurrentVoice() {
    if (!session || !session.answeredCurrent) return;
    stopSpeaking();
    clearTimers();
    const last = session.results[session.results.length - 1];
    if (last && !last.isCorrect) {
      session.results.pop();
      session.wrong = Math.max(0, session.wrong - 1);
    }
    session.answeredCurrent = false;
    updateScoreHeader();
    updateBlindVisibility();
    $('oral-feedback-box').classList.add('hidden');
    $('btn-oral-override').classList.add('hidden');
    $('btn-oral-retry').classList.add('hidden');
    $('oral-fallback-input').disabled = false;
    $('btn-oral-submit-text').disabled = false;
    $('btn-oral-skip').disabled = false;
    beginListening();
  }

  function overrideCurrentAsCorrect() {
    if (!session || !session.answeredCurrent) return;
    const last = session.results[session.results.length - 1];
    if (!last || last.isCorrect) return;

    last.isCorrect = true;
    session.wrong = Math.max(0, session.wrong - 1);
    session.correct += 1;
    onRecordAnswer?.(true, { adjustCorrection: true });
    updateScoreHeader();

    const fb = $('oral-feedback-box');
    fb.classList.remove('is-wrong');
    fb.classList.add('is-correct');
    $('oral-feedback-title').textContent = '✓ Counted as Correct (Voice Self-Check)';
    $('oral-feedback-msg').textContent = 'Updated — counted as correct.';
    $('btn-oral-override').classList.add('hidden');
    $('btn-oral-retry').classList.add('hidden');

    const earlyPass = session.correct >= session.fmt.passingScore;
    const isLast = session.index === session.questions.length - 1;
    $('btn-oral-next').textContent =
      earlyPass || isLast ? 'Hear Final Result →' : 'Next Question →';
  }

  async function advanceInterview() {
    if (!session || session.aborted) return;
    clearTimers();
    stopSpeaking();
    stopDictation();

    const earlyPass = session.correct >= session.fmt.passingScore;
    const earlyFail = session.wrong >= session.fmt.maxWrong;
    const isLast = session.index >= session.questions.length - 1;

    if (earlyPass || earlyFail || isLast) {
      await finishInterview();
      return;
    }

    session.index += 1;
    presentCurrentQuestion();
  }

  async function finishInterview() {
    if (!session) return;
    turnCounter += 1;
    releasePersistentMic();
    setMicMeter(false, 0);
    const snapshot = session;
    const totalAsked = snapshot.results.length;
    const passed = snapshot.correct >= snapshot.fmt.passingScore;
    const missedCount = snapshot.results.filter((r) => !r.isCorrect).length;

    $('oral-active').classList.add('hidden');
    const summaryEl = $('oral-summary');
    summaryEl.classList.remove('hidden');

    summaryEl.innerHTML = `
      <div class="summary-hero">
        <div class="summary-verdict ${passed ? 'verdict-pass' : 'verdict-fail'}">
          ${passed ? '✓ Passed USCIS Oral Civics Test' : 'Did Not Pass — Keep Practicing'}
        </div>
        <h3 class="summary-score">${snapshot.correct} / ${totalAsked} Correct</h3>
        <p style="color: var(--text-muted); margin: 8px 0 0;">
          ${
            passed
              ? `Congratulations! You reached ${snapshot.fmt.passingScore} correct answers in ${totalAsked} questions — the officer stopped the test early just like a real USCIS naturalization interview.`
              : `USCIS requires ${snapshot.fmt.passingScore} correct out of up to ${snapshot.fmt.totalQuestions} questions. Review your transcript below and try again.`
          }
        </p>
      </div>

      <h4 style="margin: 0 0 12px; font-family: var(--font-serif);">Full Interview Transcript</h4>
      <div class="summary-review-list">
        ${snapshot.results
          .map(
            (r, i) => `
          <div class="review-row ${r.isCorrect ? 'hit' : 'missed'}">
            <div style="font-weight:700;margin-bottom:4px">
              ${r.isCorrect ? '✓' : '✕'} Q${i + 1} (Official #${r.q.id}): ${escapeHtml(r.q.question)}
            </div>
            <div style="color:var(--text-muted)">
              Your response: <strong>${escapeHtml(r.userAnswer)}</strong>
            </div>
            ${
              !r.isCorrect
                ? `<div style="margin-top:4px">Official USCIS answer: <strong>${escapeHtml(r.q.displayAnswers.slice(0, 3).join(' / '))}</strong></div>`
                : ''
            }
          </div>`
          )
          .join('')}
      </div>

      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button type="button" class="btn btn-primary" id="btn-oral-again">🎙️ Start Another Oral Interview</button>
        ${
          missedCount > 0
            ? `<button type="button" class="btn btn-review" id="btn-oral-flag-missed">Flag ${missedCount} Missed for Review</button>`
            : ''
        }
      </div>
    `;

    $('btn-oral-again').addEventListener('click', () => {
      stopSession(true);
    });

    const flagBtn = $('btn-oral-flag-missed');
    if (flagBtn) {
      flagBtn.addEventListener('click', () => {
        const missedIds = snapshot.results.filter((r) => !r.isCorrect).map((r) => r.q.id);
        onFlagMissed?.(missedIds);
        flagBtn.textContent = '✓ Flagged for Review';
        flagBtn.disabled = true;
      });
    }

    const closingSpeech = passed
      ? `Congratulations! You answered ${snapshot.correct} questions correctly and passed the civics portion of your U.S. citizenship interview.`
      : `The interview has ended with ${snapshot.correct} correct answers out of ${totalAsked}. You need ${snapshot.fmt.passingScore} correct to pass. Review the missed questions and try again!`;

    speakText(closingSpeech, {
      voiceURI: snapshot.settings.voiceURI,
      rate: snapshot.settings.rate
    });
  }

  function bindEvents() {
    if (isSpeechSupported()) {
      populateVoicePicker();
      window.speechSynthesis.addEventListener?.('voiceschanged', populateVoicePicker);
      // Chrome/Edge sometimes populate voices shortly after initial script run
      setTimeout(populateVoicePicker, 500);
    }

    const syncVoicePrefs = () => {
      const voiceURI = $('oral-voice-select')?.value || '';
      const rate = parseFloat($('oral-rate-select')?.value || '0.96');
      const sttModelId = $('oral-stt-select')?.value || DEFAULT_STT_MODEL_ID;
      setGlobalVoicePrefs({ voiceURI, rate });
      setPreferredSttModel(sttModelId);
      onSaveVoicePrefs?.({ voiceURI, rate, sttModelId });
    };

    $('oral-voice-select')?.addEventListener('change', syncVoicePrefs);
    $('oral-rate-select')?.addEventListener('change', syncVoicePrefs);
    $('oral-stt-select')?.addEventListener('change', () => {
      syncVoicePrefs();
      ensureWhisperPipeline($('oral-stt-select').value).catch(() => {});
    });

    $('btn-preview-voice')?.addEventListener('click', () => {
      syncVoicePrefs();
      speakText(
        'Welcome to your U.S. citizenship interview. What is the supreme law of the land?',
        getVoiceSettings()
      );
    });

    $('btn-start-oral').addEventListener('click', startInterview);
    $('btn-quit-oral').addEventListener('click', () => stopSession(true));
    $('btn-oral-repeat').addEventListener('click', repeatCurrentQuestion);

    $('btn-oral-mic').addEventListener('click', () => {
      if (!session || session.answeredCurrent) return;
      if ($('btn-oral-mic').classList.contains('recording')) {
        // Submit whatever was heard so far instead of discarding it!
        stopDictation(true);
      } else {
        beginListening();
      }
    });

    $('btn-oral-retry').addEventListener('click', retryCurrentVoice);

    $('oral-blind-active-toggle').addEventListener('change', (e) => {
      if (!session) return;
      session.settings.blindMode = e.target.checked;
      updateBlindVisibility();
    });

    $('oral-fallback-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = $('oral-fallback-input').value.trim();
      if (val) evaluateSpokenOrTypedAnswer(val, [], false);
    });

    $('btn-oral-skip').addEventListener('click', () => {
      evaluateSpokenOrTypedAnswer('', [], true);
    });

    $('btn-oral-override').addEventListener('click', overrideCurrentAsCorrect);
    $('btn-oral-next').addEventListener('click', advanceInterview);
  }

    return {
      populateVoicePicker,
      bindEvents,
      renderSetup,
      stopSession
    };
}
