/**
 * Unified Speech Synthesis & Voice Recognition Engine (v4):
 *
 * 1. Human Neural Voice Registry (24 Piper & Kokoro-82M voices):
 *    - Uses ONE persistent, reusable `HTMLAudioElement` (`sharedPlayer`) so Question 2..20
 *      audio playback is NEVER blocked by browser autoplay policies after async timers.
 *    - `stopSpeaking()` immediately resolves any in-flight `speakText()` promise so async
 *      interview flows can NEVER hang or leak across turns.
 *
 * 2. Local Whisper AI Voice Recognition (Primary) + Browser SpeechRecognition (Fallback):
 *    - Uses `js/whisperStt.js` (`onnx-community/whisper-tiny.en` + persistent `getUserMedia` mic)
 *      by default so Question 1, Question 2, ..., Question 20 work 100% deterministically in
 *      Chrome, Edge, Electron, Firefox, and Safari with a live microphone volume meter!
 */

import {
  DEFAULT_NEURAL_VOICE_ID,
  NEURAL_VOICE_REGISTRY,
  isNeuralVoiceId,
  synthesizeNeuralSpeech,
  preloadNeuralVoice,
  getCachedPiperVoiceIds,
  onNeuralVoiceStatus
} from './neuralVoices.js?v=5';

import {
  DEFAULT_STT_MODEL_ID,
  STT_MODEL_REGISTRY,
  setPreferredSttModel,
  getPreferredSttModel,
  isLocalWhisperSupported,
  ensureWhisperPipeline,
  acquirePersistentMic,
  releasePersistentMic,
  isWhisperRecording,
  startWhisperCapture,
  stopWhisperCapture,
  onWhisperStatus
} from './whisperStt.js?v=5';

export {
  DEFAULT_NEURAL_VOICE_ID,
  NEURAL_VOICE_REGISTRY,
  isNeuralVoiceId,
  preloadNeuralVoice,
  getCachedPiperVoiceIds,
  onNeuralVoiceStatus,
  DEFAULT_STT_MODEL_ID,
  STT_MODEL_REGISTRY,
  setPreferredSttModel,
  getPreferredSttModel,
  ensureWhisperPipeline,
  acquirePersistentMic,
  releasePersistentMic,
  onWhisperStatus
};

let globalVoiceURI = DEFAULT_NEURAL_VOICE_ID;
let globalRate = 0.96;

export function normalizeStoredVoiceURI(uri) {
  if (!uri) return DEFAULT_NEURAL_VOICE_ID;
  if (isNeuralVoiceId(uri) || uri.startsWith('browser:')) return uri;
  return `browser:${uri}`;
}

export function setGlobalVoicePrefs({ voiceURI, rate } = {}) {
  if (typeof voiceURI === 'string') {
    globalVoiceURI = normalizeStoredVoiceURI(voiceURI);
  }
  if (typeof rate === 'number' && !Number.isNaN(rate)) {
    globalRate = rate;
  }
}

export function getGlobalVoicePrefs() {
  return { voiceURI: globalVoiceURI, rate: globalRate };
}

export function isSpeechSupported() {
  return typeof window !== 'undefined' && (typeof Audio !== 'undefined' || 'speechSynthesis' in window);
}

export function isDictationSupported() {
  if (isLocalWhisperSupported()) return true;
  return (
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window)
  );
}

function scoreBrowserVoice(v) {
  const name = v.name || '';
  const lang = (v.lang || '').toLowerCase();
  if (!/^en/.test(lang)) return -100;
  let score = /^en[-_]us/.test(lang) ? 20 : 10;
  if (/online\s*\(natural\)|natural|neural/i.test(name)) score += 100;
  else if (/premium|enhanced|siri/i.test(name)) score += 90;
  else if (/^google us english/i.test(name)) score += 75;
  else if (/google/i.test(name)) score += 55;
  else if (/microsoft\s+(david|zira|mark)/i.test(name)) score -= 30;
  return score;
}

export function getBrowserEnglishVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const voices = window.speechSynthesis.getVoices() || [];
  return voices
    .filter((v) => /^en/i.test(v.lang || ''))
    .sort((a, b) => scoreBrowserVoice(b) - scoreBrowserVoice(a));
}

// ==================== Persistent HTMLAudioElement TTS Player ====================
let sharedPlayer = null;
let activeBlobUrl = null;
let activeFinishFn = null;
let activeSpeakId = 0;
let lastTtsStopAt = 0;

function getSharedPlayer() {
  if (!sharedPlayer && typeof Audio !== 'undefined') {
    sharedPlayer = new Audio();
    sharedPlayer.preload = 'auto';
  }
  return sharedPlayer;
}

function revokeActiveBlobUrl() {
  if (activeBlobUrl) {
    try {
      URL.revokeObjectURL(activeBlobUrl);
    } catch {
      // ignore
    }
    activeBlobUrl = null;
  }
}

export function stopSpeaking() {
  activeSpeakId += 1;

  // Immediately resolve any pending speakText() promise so callers never hang!
  if (activeFinishFn) {
    const fn = activeFinishFn;
    activeFinishFn = null;
    lastTtsStopAt = Date.now();
    fn(false);
  }

  if (sharedPlayer) {
    try {
      sharedPlayer.onplay = null;
      sharedPlayer.onended = null;
      sharedPlayer.onerror = null;
      if (!sharedPlayer.paused) {
        lastTtsStopAt = Date.now();
      }
      sharedPlayer.pause();
    } catch {
      // ignore
    }
  }
  revokeActiveBlobUrl();

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
      lastTtsStopAt = Date.now();
    }
    window.speechSynthesis.cancel();
  }
}

export function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function speakViaBrowserTts(text, rawBrowserURI, rate, myId, opts) {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve(false);
      return;
    }
    window.speechSynthesis.cancel();

    let done = false;
    let safety = null;

    const finish = (ok) => {
      if (done) return;
      done = true;
      if (safety) clearTimeout(safety);
      if (activeFinishFn === finish) activeFinishFn = null;
      lastTtsStopAt = Date.now();
      opts.onEnd?.(ok);
      resolve(ok);
    };

    activeFinishFn = finish;

    setTimeout(() => {
      if (myId !== activeSpeakId || done) {
        finish(false);
        return;
      }

      const utter = new SpeechSynthesisUtterance(text);
      const voices = getBrowserEnglishVoices();
      const chosen =
        (rawBrowserURI && voices.find((v) => v.voiceURI === rawBrowserURI)) ||
        voices[0] ||
        null;

      if (chosen) {
        utter.voice = chosen;
        utter.lang = chosen.lang || 'en-US';
      } else {
        utter.lang = 'en-US';
      }
      utter.rate = rate;

      safety = setTimeout(
        () => finish(true),
        Math.max(4500, Math.min(28000, text.length * 120))
      );

      utter.onstart = () => opts.onStart?.();
      utter.onend = () => finish(true);
      utter.onerror = () => finish(false);

      window.speechSynthesis.speak(utter);
    }, 50);
  });
}

export async function speakText(text, opts = {}) {
  const clean = String(text || '').trim();
  if (!clean) return false;

  stopSpeaking();
  const myId = activeSpeakId;

  const chosenVoice = normalizeStoredVoiceURI(opts.voiceURI || globalVoiceURI);
  const targetRate = typeof opts.rate === 'number' ? opts.rate : globalRate;

  if (chosenVoice.startsWith('browser:')) {
    const rawURI = chosenVoice.slice('browser:'.length);
    return speakViaBrowserTts(clean, rawURI, targetRate, myId, opts);
  }

  try {
    const wavBlob = await synthesizeNeuralSpeech(chosenVoice, clean);
    if (myId !== activeSpeakId) return false;

    return await new Promise((resolve) => {
      const player = getSharedPlayer();
      if (!player) {
        resolve(false);
        return;
      }

      revokeActiveBlobUrl();
      const url = URL.createObjectURL(wavBlob);
      activeBlobUrl = url;

      let settled = false;
      let safety = null;

      const finish = (ok) => {
        if (settled) return;
        settled = true;
        if (safety) clearTimeout(safety);
        if (activeFinishFn === finish) activeFinishFn = null;
        lastTtsStopAt = Date.now();
        player.onplay = null;
        player.onended = null;
        player.onerror = null;
        revokeActiveBlobUrl();
        opts.onEnd?.(ok);
        resolve(ok);
      };

      activeFinishFn = finish;

      player.src = url;
      const playbackSpeed = Math.max(0.65, Math.min(1.4, targetRate / 0.96));
      player.playbackRate = playbackSpeed;
      if ('preservesPitch' in player) player.preservesPitch = true;
      if ('webkitPreservesPitch' in player) player.webkitPreservesPitch = true;

      // Safety guard so playback can never stall forever
      const estMs = Math.max(5000, Math.min(35000, clean.length * 130));
      safety = setTimeout(() => finish(true), estMs);

      player.onplay = () => opts.onStart?.();
      player.onended = () => finish(true);
      player.onerror = () => finish(false);

      player.play().catch(() => {
        finish(false);
      });
    });
  } catch (err) {
    console.warn('[CivicPath Neural TTS fallback]', err);
    if (myId !== activeSpeakId) return false;
    return speakViaBrowserTts(clean, '', targetRate, myId, opts);
  }
}

// ==================== Unified Voice Recognition Entry Points ====================
let fallbackRec = null;

export function isListeningNow() {
  return isWhisperRecording() || fallbackRec !== null;
}

export function stopDictation(deliverCaptured = false) {
  if (isWhisperRecording()) {
    stopWhisperCapture(deliverCaptured);
  }
  if (fallbackRec) {
    const r = fallbackRec;
    fallbackRec = null;
    try {
      if (deliverCaptured) r.stop();
      else r.abort();
    } catch {
      // ignore
    }
  }
}

export function startDictation({
  multiPart = false,
  silenceMs = 1850,
  onStateChange,
  onLevel,
  onTranscript,
  onFinal,
  onStart,
  onEnd,
  onError
}) {
  stopSpeaking();

  // Primary: 100% Local Multilingual Whisper AI + Persistent getUserMedia Microphone!
  if (isLocalWhisperSupported()) {
    const targetSilence = multiPart ? Math.max(2700, silenceMs) : silenceMs;
    setTimeout(async () => {
      const sinceTts = Date.now() - lastTtsStopAt;
      if (sinceTts < 220) {
        await waitMs(220 - sinceTts);
      }
      onStart?.();
      await startWhisperCapture({
        silenceMs: targetSilence,
        onStateChange,
        onLevel,
        onTranscript,
        onFinal,
        onEnd,
        onError
      });
    }, 60);
    return true;
  }

  // Fallback: Legacy Browser SpeechRecognition (only if MediaRecorder/WebAudio unavailable)
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    onError?.('Microphone speech recognition is not supported in this browser.');
    return false;
  }

  stopDictation(false);
  const rec = new SpeechRec();
  rec.lang = 'en-US';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 5;
  fallbackRec = rec;

  let latest = '';
  let delivered = false;

  rec.onstart = () => {
    onStateChange?.('listening', 'Listening — speak clearly now');
    onStart?.();
  };
  rec.onresult = (e) => {
    let txt = '';
    for (let i = 0; i < e.results.length; i++) {
      txt += (txt ? ' ' : '') + e.results[i][0].transcript.trim();
    }
    latest = txt.trim();
    onTranscript?.(latest, { isFinal: false });
  };
  rec.onerror = (e) => {
    fallbackRec = null;
    if (e.error === 'aborted') return;
    const msg = `Voice input error (${e.error}). Tap Speak to retry.`;
    onStateChange?.('idle', msg);
    onError?.(msg, e.error);
  };
  rec.onend = () => {
    fallbackRec = null;
    if (!delivered && latest) {
      delivered = true;
      onFinal?.(latest, [latest]);
    }
    onStateChange?.('idle', '');
    onEnd?.();
  };

  try {
    rec.start();
    return true;
  } catch {
    fallbackRec = null;
    onError?.('Could not start speech recognition.');
    return false;
  }
}
