/**
 * Browser Web Speech API helpers:
 * - speakText(text): reads official civics questions aloud for oral interview practice
 * - startDictation(onResult, onError): optional microphone dictation for Type Your Answer mode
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

export function stopSpeaking() {
  if (isSpeechSupported()) {
    window.speechSynthesis.cancel();
  }
}

export function speakText(text) {
  if (!isSpeechSupported() || !text) return;
  window.speechSynthesis.cancel();
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = 'en-US';
  utter.rate = 0.96;
  const voices = window.speechSynthesis.getVoices();
  const preferred =
    voices.find((v) => v.lang === 'en-US' && /natural|google|samantha|aria|david/i.test(v.name)) ||
    voices.find((v) => v.lang === 'en-US');
  if (preferred) utter.voice = preferred;
  window.speechSynthesis.speak(utter);
}

let activeRecognition = null;

export function stopDictation() {
  if (activeRecognition) {
    try {
      activeRecognition.stop();
    } catch {
      // ignore
    }
    activeRecognition = null;
  }
}

export function startDictation({ onTranscript, onStart, onEnd, onError }) {
  if (!isDictationSupported()) {
    onError?.('Voice dictation is not supported in this browser.');
    return;
  }
  stopDictation();
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  const rec = new SpeechRec();
  rec.lang = 'en-US';
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  activeRecognition = rec;

  rec.onstart = () => onStart?.();
  rec.onresult = (event) => {
    let transcript = '';
    for (let i = 0; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
    }
    onTranscript?.(transcript.trim());
  };
  rec.onerror = (event) => {
    onError?.(event.error || 'Voice input failed.');
  };
  rec.onend = () => {
    activeRecognition = null;
    onEnd?.();
  };

  try {
    rec.start();
  } catch {
    activeRecognition = null;
    onError?.('Could not start microphone.');
  }
}
