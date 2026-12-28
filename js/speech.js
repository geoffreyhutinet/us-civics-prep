/**
 * Browser Web Speech API helpers:
 * - getEnglishVoices(): returns available en-US / English voices
 * - speakText(text, opts): Promise-capable speech synthesis with rate, voiceURI, onStart/onEnd
 * - startDictation(opts): speech recognition with interim & final transcript handling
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

    utter.onstart = () => opts.onStart?.();
    utter.onend = () => finish(true);
    utter.onerror = () => finish(false);

    // Safety fallback in case a browser fails to fire onend
    const estMs = Math.max(4000, Math.min(25000, text.length * 110));
    const safety = setTimeout(() => finish(true), estMs);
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

let activeRecognition = null;

export function isListeningNow() {
  return activeRecognition !== null;
}

export function stopDictation() {
  if (activeRecognition) {
    const rec = activeRecognition;
    activeRecognition = null;
    try {
      rec.stop();
    } catch {
      // ignore
    }
  }
}

export function startDictation({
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

  stopDictation();
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const rec = new SpeechRec();
  rec.lang = 'en-US';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 3;
  activeRecognition = rec;

  let finalText = '';
  let latestTranscript = '';
  let ended = false;

  rec.onstart = () => onStart?.();

  rec.onresult = (event) => {
    let interim = '';
    let assembledFinal = '';
    const alternatives = [];

    for (let i = 0; i < event.results.length; i++) {
      const res = event.results[i];
      if (res.isFinal) {
        assembledFinal += res[0].transcript + ' ';
        for (let a = 0; a < res.length; a++) {
          alternatives.push(res[a].transcript.trim());
        }
      } else {
        interim += res[0].transcript;
      }
    }

    finalText = assembledFinal.trim();
    latestTranscript = `${finalText} ${interim}`.trim();
    onTranscript?.(latestTranscript, { isFinal: Boolean(finalText && !interim) });

    if (finalText && !interim) {
      rec.__finalDelivered = true;
      onFinal?.(finalText, alternatives);
    }
  };

  rec.onerror = (event) => {
    if (event.error === 'aborted') return;
    const friendly =
      event.error === 'not-allowed'
        ? 'Microphone access was blocked. Allow microphone permission in your browser bar, or type your answer below.'
        : event.error === 'no-speech'
          ? 'No speech was detected. Tap the microphone to try again.'
          : `Voice input error (${event.error}). You can try again or type your answer.`;
    onError?.(friendly, event.error);
  };

  rec.onend = () => {
    if (ended) return;
    ended = true;
    const wasActive = activeRecognition === rec;
    if (wasActive) activeRecognition = null;
    // If browser ended without flagging isFinal, deliver whatever transcript we captured
    if (!rec.__finalDelivered && latestTranscript) {
      rec.__finalDelivered = true;
      onFinal?.(latestTranscript, [latestTranscript]);
    }
    onEnd?.();
  };

  try {
    rec.start();
    return true;
  } catch {
    activeRecognition = null;
    onError?.('Could not start the microphone. Please check browser permissions.');
    return false;
  }
}
