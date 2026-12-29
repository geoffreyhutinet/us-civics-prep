/**
 * Browser Web Speech API helpers:
 * - getEnglishVoices(): returns available en-US / English voices
 * - speakText(text, opts): Promise-capable speech synthesis with rate, voiceURI, onStart/onEnd
 * - startDictation(opts): resilient speech recognition with continuous listening,
 *   silence auto-finish timer (prevents cutting off mid-sentence), manual finish,
 *   and automatic single retry on initial no-speech.
 */

export function isSpeechSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function isDictationSupported() {
  return (
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window)
  );
}

export function getEnglishVoices() {
  if (!isSpeechSupported()) return [];
  const voices = window.speechSynthesis.getVoices() || [];
  const enUs = voices.filter((v) => /^en[-_]US/i.test(v.lang));
  const otherEn = voices.filter((v) => /^en/i.test(v.lang) && !/^en[-_]US/i.test(v.lang));
  return [...enUs, ...otherEn];
}

export function stopSpeaking() {
  if (isSpeechSupported()) {
    window.speechSynthesis.cancel();
  }
}

/**
 * Speak text aloud. Returns a Promise that resolves when speech finishes (or is cancelled).
 */
export function speakText(text, opts = {}) {
  return new Promise((resolve) => {
    if (!isSpeechSupported() || !text) {
      resolve(false);
      return;
    }
    window.speechSynthesis.cancel();

    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    utter.rate = typeof opts.rate === 'number' ? opts.rate : 0.96;

    const voices = window.speechSynthesis.getVoices() || [];
    let chosen = null;
    if (opts.voiceURI) {
      chosen = voices.find((v) => v.voiceURI === opts.voiceURI);
    }
    if (!chosen) {
      chosen =
        voices.find((v) => /^en[-_]US/i.test(v.lang) && /natural|google|samantha|aria|david|guy|jenny/i.test(v.name)) ||
        voices.find((v) => /^en[-_]US/i.test(v.lang)) ||
        voices.find((v) => /^en/i.test(v.lang));
    }
    if (chosen) utter.voice = chosen;

    let done = false;
    const finish = (completed) => {
      if (done) return;
      done = true;
      opts.onEnd?.(completed);
      resolve(completed);
    };

    const estMs = Math.max(4000, Math.min(25000, text.length * 115));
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
  });
}

/**
 * Short cooldown helper to avoid speaker echo bleeding into the microphone right after TTS ends.
 */
export function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let activeSession = null;

export function isListeningNow() {
  return activeSession !== null;
}

/**
 * Stop listening. If deliverCaptured=true (e.g., user tapped "Done Speaking"),
 * delivers whatever transcript was captured so far instead of discarding it.
 */
export function stopDictation(deliverCaptured = false) {
  if (!activeSession) return;
  const sess = activeSession;
  sess.manualCancel = !deliverCaptured;
  sess.deliverOnStop = deliverCaptured;
  if (sess.silenceTimer) {
    clearTimeout(sess.silenceTimer);
    sess.silenceTimer = null;
  }
  activeSession = null;
  try {
    sess.rec.stop();
  } catch {
    // ignore
  }
}

/**
 * Start resilient microphone speech recognition.
 *
 * Options:
 * - silenceMs: wait this many ms after the last speech event before finalizing (default 1700ms)
 * - maxRetriesOnNoSpeech: auto-restart once if browser fires no-speech before user starts talking
 * - onTranscript(text, meta)
 * - onFinal(finalText, alternatives)
 * - onStart()
 * - onEnd()
 * - onError(friendlyMsg, rawCode)
 */
export function startDictation({
  silenceMs = 1700,
  maxRetriesOnNoSpeech = 1,
  onTranscript,
  onFinal,
  onStart,
  onEnd,
  onError
}) {
  if (!isDictationSupported()) {
    onError?.('Voice recognition is not supported in this browser. Try Chrome, Edge, or Safari, or type your response below.');
    return false;
  }

  stopDictation(false);
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  let retriesLeft = maxRetriesOnNoSpeech;

  function launchRecognition() {
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 5;

    const sess = {
      rec,
      silenceTimer: null,
      manualCancel: false,
      deliverOnStop: false,
      finalDelivered: false,
      latestTranscript: '',
      latestAlternatives: [],
      heardAnySpeech: false
    };
    activeSession = sess;

    const deliverFinal = () => {
      if (sess.finalDelivered) return;
      if (sess.silenceTimer) {
        clearTimeout(sess.silenceTimer);
        sess.silenceTimer = null;
      }
      const text = sess.latestTranscript.trim();
      if (!text) return;
      sess.finalDelivered = true;
      const alts = [...new Set([text, ...sess.latestAlternatives].filter(Boolean))];
      if (activeSession === sess) activeSession = null;
      try {
        rec.stop();
      } catch {
        // ignore
      }
      onFinal?.(text, alts);
    };

    const scheduleSilenceFinish = (delay) => {
      if (sess.silenceTimer) clearTimeout(sess.silenceTimer);
      sess.silenceTimer = setTimeout(() => {
        if (sess.latestTranscript.trim()) {
          deliverFinal();
        }
      }, delay);
    };

    rec.onstart = () => onStart?.();

    rec.onresult = (event) => {
      sess.heardAnySpeech = true;
      let finalPieces = [];
      let interimPieces = [];
      const altCombinations = new Set();

      for (let i = 0; i < event.results.length; i++) {
        const res = event.results[i];
        const top = (res[0]?.transcript || '').trim();
        if (res.isFinal) {
          if (top) finalPieces.push(top);
          for (let a = 0; a < res.length; a++) {
            const alt = (res[a]?.transcript || '').trim();
            if (alt) altCombinations.add(alt);
          }
        } else if (top) {
          interimPieces.push(top);
        }
      }

      const combinedFinal = finalPieces.join(' ').trim();
      const combinedInterim = interimPieces.join(' ').trim();
      const fullText = `${combinedFinal} ${combinedInterim}`.trim();

      sess.latestTranscript = fullText;
      if (combinedFinal) {
        altCombinations.add(combinedFinal);
      }
      // If multi-segment speech happened, keep full combined text first, plus individual segment alts
      sess.latestAlternatives = [fullText, combinedFinal, ...altCombinations].filter(Boolean);

      onTranscript?.(fullText, { isFinal: Boolean(combinedFinal && !combinedInterim) });

      // When user finishes a clause (isFinal with no trailing interim), give a comfortable pause
      // so multi-part answers ("New York, ... Virginia") aren't cut off prematurely.
      if (combinedFinal && !combinedInterim) {
        scheduleSilenceFinish(silenceMs);
      } else if (fullText) {
        // Still speaking interim words — wait a bit longer before auto-finishing
        scheduleSilenceFinish(silenceMs + 900);
      }
    };

    rec.onerror = (event) => {
      if (event.error === 'aborted' || sess.manualCancel) return;

      // Auto-retry once silently if browser timed out before user started talking
      if (event.error === 'no-speech' && !sess.heardAnySpeech && retriesLeft > 0) {
        retriesLeft -= 1;
        sess.retrying = true;
        return;
      }

      // If we already heard speech and then got a trailing no-speech/network hiccup, deliver what we heard!
      if (sess.latestTranscript.trim()) {
        deliverFinal();
        return;
      }

      const friendly =
        event.error === 'not-allowed' || event.error === 'service-not-allowed'
          ? 'Microphone access was blocked. Allow microphone permission in your browser address bar, or type your answer below.'
          : event.error === 'no-speech'
            ? 'No speech was detected. Move closer to your mic and tap Speak to try again.'
            : event.error === 'audio-capture'
              ? 'No microphone was found. Check your system audio input or type your answer below.'
              : `Voice input error (${event.error}). Tap Speak to retry or type your answer below.`;
      onError?.(friendly, event.error);
    };

    rec.onend = () => {
      if (sess.silenceTimer) {
        clearTimeout(sess.silenceTimer);
        sess.silenceTimer = null;
      }

      if (sess.retrying && !sess.manualCancel) {
        if (activeSession === sess) activeSession = null;
        setTimeout(() => launchRecognition(), 150);
        return;
      }

      if (activeSession === sess) activeSession = null;

      if (!sess.finalDelivered && !sess.manualCancel && sess.latestTranscript.trim()) {
        sess.finalDelivered = true;
        const text = sess.latestTranscript.trim();
        const alts = [...new Set([text, ...sess.latestAlternatives].filter(Boolean))];
        onFinal?.(text, alts);
      }

      onEnd?.();
    };

    try {
      rec.start();
      return true;
    } catch {
      if (activeSession === sess) activeSession = null;
      onError?.('Could not start the microphone. Please check browser permissions.');
      return false;
    }
  }

  return launchRecognition();
}
