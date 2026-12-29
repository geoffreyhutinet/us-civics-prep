/**
 * Browser Web Speech API helpers (v2):
 *
 * 1. Natural Voice Ranking:
 *    - Ranks true Neural / Online (Natural) / Premium / Enhanced voices FIRST
 *    - Ranks Google US English / Google English next
 *    - Demotes robotic legacy Windows SAPI voices (Microsoft David / Zira / Mark) to last resort
 *    - Persists preferred voiceURI & rate globally so every tab uses the best voice
 *
 * 2. Rock-Solid SpeechRecognition State Machine:
 *    - Serializes stop -> start transitions (prevents Windows Chrome/Edge mic collision on click)
 *    - Waits briefly after speechSynthesis.cancel() so the OS audio session releases cleanly
 *    - Reports granular states: 'starting' -> 'listening' -> 'hearing' -> 'done'
 *    - Uses fast, reliable non-continuous recognition for single phrases/sentences, and chains
 *      cleanly for multi-answer questions without dropping words on Stop.
 */

let globalVoiceURI = '';
let globalRate = 0.96;

export function setGlobalVoicePrefs({ voiceURI, rate } = {}) {
  if (typeof voiceURI === 'string') globalVoiceURI = voiceURI;
  if (typeof rate === 'number' && !Number.isNaN(rate)) globalRate = rate;
}

export function isSpeechSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function isDictationSupported() {
  return (
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window)
  );
}

/**
 * Score an English voice by human-likeness (higher = more natural).
 */
function scoreVoice(v) {
  const name = v.name || '';
  const lang = (v.lang || '').toLowerCase();
  const isUS = /^en[-_]us/.test(lang);
  const isEn = /^en/.test(lang);
  if (!isEn) return -100;

  let score = isUS ? 20 : 10;

  // Tier 1: True Neural / Natural / Premium / Enhanced voices (Edge Online Natural, macOS Premium/Enhanced, Siri)
  if (/online\s*\(natural\)|natural|neural/i.test(name)) {
    score += 100;
    // Slight preference for the warmest conversational US neural voices
    if (/\b(ava|andrew|aria|emma|brian|jenny|guy|steffan|christopher)\b/i.test(name)) {
      score += 15;
    }
  } else if (/premium|enhanced|siri/i.test(name)) {
    score += 90;
  }
  // Tier 2: Google Cloud voices in Chrome (warm & clear)
  else if (/^google us english/i.test(name)) {
    score += 75;
  } else if (/^google uk english/i.test(name)) {
    score += 62;
  } else if (/google/i.test(name)) {
    score += 55;
  }
  // Tier 3: Decent macOS/iOS built-in voices
  else if (/\b(samantha|alex|allison|ava|karen|daniel|moira|tessa|serena)\b/i.test(name)) {
    score += 40;
  }
  // Tier 4: Legacy robotic Windows SAPI voices — rank dead last!
  else if (/microsoft\s+(david|zira|mark|george|hazel|susan|heera|ravi)/i.test(name)) {
    score -= 30;
  }

  // Prefer remote/cloud voices slightly when tied (they are usually neural)
  if (v.localService === false) score += 5;

  return score;
}

export function getVoiceQualityTag(v) {
  const name = v?.name || '';
  if (/online\s*\(natural\)|natural|neural/i.test(name)) return '★ Neural';
  if (/premium|enhanced|siri/i.test(name)) return '★ Enhanced';
  if (/google/i.test(name)) return '★ Clear';
  if (/microsoft\s+(david|zira|mark)/i.test(name)) return 'Basic';
  return 'Standard';
}

export function getEnglishVoices() {
  if (!isSpeechSupported()) return [];
  const voices = window.speechSynthesis.getVoices() || [];
  return voices
    .filter((v) => /^en/i.test(v.lang || ''))
    .sort((a, b) => scoreVoice(b) - scoreVoice(a));
}

export function hasHighQualityVoice() {
  const voices = getEnglishVoices();
  return voices.length > 0 && scoreVoice(voices[0]) >= 65;
}

export function pickBestVoice(preferredURI = '') {
  const voices = getEnglishVoices();
  if (voices.length === 0) return null;
  const targetURI = preferredURI || globalVoiceURI;
  if (targetURI) {
    const exact = voices.find((v) => v.voiceURI === targetURI);
    if (exact) return exact;
  }
  return voices[0];
}

let lastTtsStopAt = 0;

export function stopSpeaking() {
  if (isSpeechSupported()) {
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      lastTtsStopAt = Date.now();
    }
    window.speechSynthesis.cancel();
  }
}

export function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Speak text aloud using the highest-quality human voice available.
 */
export function speakText(text, opts = {}) {
  return new Promise((resolve) => {
    if (!isSpeechSupported() || !text) {
      resolve(false);
      return;
    }

    window.speechSynthesis.cancel();

    // Small pause after cancel() prevents Chrome from silently swallowing the new utterance
    setTimeout(() => {
      const utter = new SpeechSynthesisUtterance(text);
      const chosen = pickBestVoice(opts.voiceURI);
      if (chosen) {
        utter.voice = chosen;
        utter.lang = chosen.lang || 'en-US';
      } else {
        utter.lang = 'en-US';
      }
      utter.rate = typeof opts.rate === 'number' ? opts.rate : globalRate;
      utter.pitch = 1.0;

      let done = false;
      const finish = (completed) => {
        if (done) return;
        done = true;
        lastTtsStopAt = Date.now();
        opts.onEnd?.(completed);
        resolve(completed);
      };

      const estMs = Math.max(4500, Math.min(28000, text.length * 120));
      const safety = setTimeout(() => finish(true), estMs);

      utter.onstart = () => opts.onStart?.();
      utter.onend = () => {
        clearTimeout(safety);
        finish(true);
      };
      utter.onerror = () => {
        clearTimeout(safety);
        finish(false);
      };

      window.speechSynthesis.speak(utter);
    }, 60);
  });
}

// ==================== SpeechRecognition State Machine ====================
let currentRec = null;
let recState = 'idle'; // 'idle' | 'starting' | 'listening' | 'stopping'
let sessionToken = 0;

export function isListeningNow() {
  return recState === 'starting' || recState === 'listening';
}

/**
 * Stop active dictation.
 * - deliverCaptured=false: abort cleanly without firing onFinal
 * - deliverCaptured=true: stop gracefully so whatever was captured is delivered via onFinal
 */
export function stopDictation(deliverCaptured = false) {
  if (!currentRec) {
    recState = 'idle';
    return;
  }
  const handle = currentRec;
  handle.deliverOnStop = deliverCaptured;
  handle.cancelled = !deliverCaptured;

  if (handle.silenceTimer) {
    clearTimeout(handle.silenceTimer);
    handle.silenceTimer = null;
  }

  recState = 'stopping';

  try {
    if (deliverCaptured) {
      handle.rec.stop();
    } else {
      handle.rec.abort();
    }
  } catch {
    currentRec = null;
    recState = 'idle';
  }
}

/**
 * Start reliable microphone dictation.
 *
 * Key reliability improvements:
 * - Waits for any previous recognition teardown AND post-TTS audio release before calling rec.start()
 * - Immediately fires onStateChange('starting') so the UI disables double-clicks
 * - Fires onStateChange('listening') when mic opens, and onStateChange('hearing') when voice is detected
 * - Uses single-turn recognition (`continuous = false`) by default (fast, accurate on Windows Chrome/Edge/Safari),
 *   and for multi-part answers (`multiPart = true`) chains cleanly across brief pauses!
 */
export function startDictation({
  multiPart = false,
  silenceMs = 1500,
  maxRetriesOnNoSpeech = 1,
  onStateChange,
  onTranscript,
  onFinal,
  onStart,
  onEnd,
  onError
}) {
  if (!isDictationSupported()) {
    onError?.(
      'Voice recognition is not supported in this browser. Open CivicPath in Chrome, Edge, or Safari, or type your response below.'
    );
    return false;
  }

  const myToken = ++sessionToken;

  // Abort any in-flight recognition cleanly first
  if (currentRec) {
    stopDictation(false);
  }
  stopSpeaking();

  recState = 'starting';
  onStateChange?.('starting', 'Opening microphone...');

  const accumulatedFinal = [];
  const accumulatedAlts = new Set();
  let latestInterim = '';
  let finalDelivered = false;
  let retriesLeft = maxRetriesOnNoSpeech;

  const getCombinedText = () =>
    [...accumulatedFinal, latestInterim].filter(Boolean).join(' ').trim();

  const deliverOnce = () => {
    if (finalDelivered || myToken !== sessionToken) return;
    const text = getCombinedText();
    if (!text) return;
    finalDelivered = true;
    const alts = [...new Set([text, ...accumulatedAlts].filter(Boolean))];
    onFinal?.(text, alts);
  };

  async function launchAttempt() {
    if (myToken !== sessionToken) return;

    // Ensure OS audio output from TTS has released (prevents dropped first syllables on Windows)
    const sinceTts = Date.now() - lastTtsStopAt;
    if (sinceTts < 240) {
      await waitMs(240 - sinceTts);
    }
    if (myToken !== sessionToken) return;

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false; // Much faster & more reliable across Windows Chrome/Edge & Safari!
    rec.maxAlternatives = 5;

    const handle = {
      rec,
      token: myToken,
      cancelled: false,
      deliverOnStop: false,
      silenceTimer: null,
      gotResultThisTurn: false,
      retrying: false
    };
    currentRec = handle;

    const scheduleChainFinish = () => {
      if (handle.silenceTimer) clearTimeout(handle.silenceTimer);
      handle.silenceTimer = setTimeout(() => {
        if (myToken !== sessionToken || handle.cancelled) return;
        deliverOnce();
        if (currentRec === handle) {
          currentRec = null;
          recState = 'idle';
        }
        onStateChange?.('idle', '');
        onEnd?.();
      }, silenceMs);
    };

    rec.onstart = () => {
      if (myToken !== sessionToken) return;
      recState = 'listening';
      onStateChange?.('listening', 'Listening — speak clearly now');
      onStart?.();
    };

    rec.onspeechstart = () => {
      if (myToken !== sessionToken) return;
      onStateChange?.('hearing', 'Hearing your voice...');
    };

    rec.onresult = (event) => {
      if (myToken !== sessionToken || handle.cancelled) return;
      handle.gotResultThisTurn = true;

      let turnFinal = '';
      let turnInterim = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const top = (res[0]?.transcript || '').trim();
        if (res.isFinal) {
          if (top) turnFinal += (turnFinal ? ' ' : '') + top;
          for (let a = 0; a < res.length; a++) {
            const alt = (res[a]?.transcript || '').trim();
            if (alt) {
              const prefix = accumulatedFinal.join(' ').trim();
              accumulatedAlts.add(prefix ? `${prefix} ${alt}` : alt);
            }
          }
        } else if (top) {
          turnInterim += (turnInterim ? ' ' : '') + top;
        }
      }

      if (turnFinal) {
        accumulatedFinal.push(turnFinal);
        latestInterim = '';
      } else {
        latestInterim = turnInterim;
      }

      const full = getCombinedText();
      onTranscript?.(full, { isFinal: Boolean(turnFinal && !turnInterim) });
    };

    rec.onerror = (event) => {
      if (myToken !== sessionToken || handle.cancelled) return;
      if (event.error === 'aborted') return;

      // Silent retry once if browser fired no-speech before user started talking
      if (event.error === 'no-speech' && accumulatedFinal.length === 0 && !latestInterim && retriesLeft > 0) {
        retriesLeft -= 1;
        handle.retrying = true;
        return;
      }

      // If we already captured words before a trailing no-speech, deliver them!
      if (getCombinedText()) {
        deliverOnce();
        return;
      }

      const friendly =
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'Microphone permission was blocked. Click the lock/mic icon in your browser bar to allow access.'
          : event.error === 'no-speech'
            ? 'Didn’t catch any speech. Check your microphone and tap Speak to try again.'
            : event.error === 'audio-capture'
              ? 'No active microphone detected. Check your Windows/system mic input.'
              : event.error === 'network'
                ? 'Browser speech service had a brief network hiccup. Tap Speak to retry.'
                : `Microphone hiccup (${event.error}). Tap Speak to retry.`;

      onStateChange?.('idle', friendly);
      onError?.(friendly, event.error);
    };

    rec.onend = () => {
      if (handle.silenceTimer) {
        clearTimeout(handle.silenceTimer);
        handle.silenceTimer = null;
      }

      if (myToken !== sessionToken) {
        if (currentRec === handle) {
          currentRec = null;
          recState = 'idle';
        }
        return;
      }

      if (handle.cancelled) {
        if (currentRec === handle) {
          currentRec = null;
          recState = 'idle';
        }
        onStateChange?.('idle', '');
        onEnd?.();
        return;
      }

      // Auto-retry once on initial no-speech
      if (handle.retrying) {
        currentRec = null;
        setTimeout(() => launchAttempt(), 180);
        return;
      }

      // If user clicked "Done Speaking", deliver immediately!
      if (handle.deliverOnStop) {
        currentRec = null;
        recState = 'idle';
        if (getCombinedText()) deliverOnce();
        onStateChange?.('idle', '');
        onEnd?.();
        return;
      }

      // For multi-part answers ("Name two / three / five..."), keep listening briefly
      // if we only got 1 short chunk and haven't timed out yet!
      const combined = getCombinedText();
      if (multiPart && combined && handle.gotResultThisTurn && accumulatedFinal.length < 3) {
        onStateChange?.('listening', 'Keep going if you have more answers, or pause to submit...');
        scheduleChainFinish();
        // Start a follow-up listen turn in case user pauses between items
        setTimeout(() => {
          if (myToken === sessionToken && !finalDelivered && !handle.cancelled) {
            launchAttempt();
          }
        }, 120);
        return;
      }

      // Standard single-utterance completion: deliver immediately!
      currentRec = null;
      recState = 'idle';
      if (combined) {
        deliverOnce();
      }
      onStateChange?.('idle', '');
      onEnd?.();
    };

    try {
      rec.start();
    } catch {
      if (currentRec === handle) {
        currentRec = null;
        recState = 'idle';
      }
      onStateChange?.('idle', 'Could not start the microphone. Tap Speak to try again.');
      onError?.('Could not start the microphone. Please check browser permissions and try again.');
    }
  }

  // Wait 120ms if we just aborted an older recognition so the browser releases the mic cleanly
  setTimeout(() => launchAttempt(), 120);
  return true;
}
