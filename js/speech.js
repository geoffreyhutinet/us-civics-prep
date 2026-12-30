/**
 * Unified Speech & Recognition Engine (v3):
 *
 * 1. Built-in Human Neural Voice Registry (DEFAULT: Officer Lessac via Piper Neural WASM,
 *    plus 12 more Piper Human Neural Voices & 11 Kokoro-82M Studio AI Voices!)
 *    - Works in EVERY modern browser (including Chromium/Electron webviews, Firefox, Chrome, Edge, Safari)
 *      without relying on robotic OS SAPI5 voices!
 *    - Uses HTML5 Audio with pitch-preserving playbackRate for slow/fast officer dictation
 *    - Automatically falls back to browser speechSynthesis only if user explicitly selects a
 *      `browser:...` voice or is offline without a cached neural model.
 *
 * 2. Rock-Solid SpeechRecognition State Machine:
 *    - Safe stop -> post-audio cooldown -> start serialization
 *    - Live state callbacks ('starting' -> 'listening' -> 'hearing' -> 'idle')
 */

import {
  DEFAULT_NEURAL_VOICE_ID,
  NEURAL_VOICE_REGISTRY,
  isNeuralVoiceId,
  synthesizeNeuralSpeech,
  preloadNeuralVoice,
  getCachedPiperVoiceIds,
  onNeuralVoiceStatus
} from './neuralVoices.js?v=3';

export {
  DEFAULT_NEURAL_VOICE_ID,
  NEURAL_VOICE_REGISTRY,
  isNeuralVoiceId,
  preloadNeuralVoice,
  getCachedPiperVoiceIds,
  onNeuralVoiceStatus
};

let globalVoiceURI = DEFAULT_NEURAL_VOICE_ID;
let globalRate = 0.96;

export function normalizeStoredVoiceURI(uri) {
  if (!uri) return DEFAULT_NEURAL_VOICE_ID;
  if (isNeuralVoiceId(uri) || uri.startsWith('browser:')) return uri;
  // Legacy raw browser voiceURI from older localStorage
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

// ==================== Unified Audio / TTS Playback ====================
let activeAudio = null;
let activeBlobUrl = null;
let activeSpeakId = 0;
let lastTtsStopAt = 0;

function cleanupActiveAudio() {
  if (activeAudio) {
    try {
      activeAudio.pause();
      activeAudio.removeAttribute('src');
    } catch {
      // ignore
    }
    activeAudio = null;
  }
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
  if (activeAudio) {
    lastTtsStopAt = Date.now();
    cleanupActiveAudio();
  }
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

/**
 * Fallback browser Web Speech API synthesis.
 */
function speakViaBrowserTts(text, rawBrowserURI, rate, myId, opts) {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      resolve(false);
      return;
    }
    window.speechSynthesis.cancel();

    setTimeout(() => {
      if (myId !== activeSpeakId) {
        resolve(false);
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

      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        lastTtsStopAt = Date.now();
        opts.onEnd?.(ok);
        resolve(ok);
      };

      const safety = setTimeout(
        () => finish(true),
        Math.max(4500, Math.min(28000, text.length * 120))
      );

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
    }, 50);
  });
}

/**
 * Play text aloud using the selected Human Neural Voice (or Browser Voice if chosen).
 * Resolves when playback completes or is stopped.
 */
export async function speakText(text, opts = {}) {
  const clean = String(text || '').trim();
  if (!clean) return false;

  stopSpeaking();
  const myId = activeSpeakId;

  const chosenVoice = normalizeStoredVoiceURI(opts.voiceURI || globalVoiceURI);
  const targetRate = typeof opts.rate === 'number' ? opts.rate : globalRate;

  // Explicit browser voice selected
  if (chosenVoice.startsWith('browser:')) {
    const rawURI = chosenVoice.slice('browser:'.length);
    return speakViaBrowserTts(clean, rawURI, targetRate, myId, opts);
  }

  // Neural Human Voice (Piper or Kokoro)!
  try {
    const wavBlob = await synthesizeNeuralSpeech(chosenVoice, clean);
    if (myId !== activeSpeakId) return false;

    return await new Promise((resolve) => {
      cleanupActiveAudio();
      const url = URL.createObjectURL(wavBlob);
      const audio = new Audio(url);
      activeAudio = audio;
      activeBlobUrl = url;

      // Natural neural cadence is ~1.0; map 0.96 -> 1.0, 0.72 -> 0.76, 0.85 -> 0.89, 1.1 -> 1.14
      const playbackSpeed = Math.max(0.65, Math.min(1.4, targetRate / 0.96));
      audio.playbackRate = playbackSpeed;
      if ('preservesPitch' in audio) audio.preservesPitch = true;
      if ('webkitPreservesPitch' in audio) audio.webkitPreservesPitch = true;

      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        lastTtsStopAt = Date.now();
        if (activeAudio === audio) {
          cleanupActiveAudio();
        }
        opts.onEnd?.(ok);
        resolve(ok);
      };

      audio.onplay = () => opts.onStart?.();
      audio.onended = () => finish(true);
      audio.onerror = () => finish(false);

      audio.play().catch(() => {
        finish(false);
      });
    });
  } catch (err) {
    console.warn('[CivicPath Neural TTS fallback]', err);
    if (myId !== activeSpeakId) return false;
    return speakViaBrowserTts(clean, '', targetRate, myId, opts);
  }
}

// ==================== SpeechRecognition State Machine ====================
let currentRec = null;
let recState = 'idle';
let sessionToken = 0;

export function isListeningNow() {
  return recState === 'starting' || recState === 'listening';
}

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

    const sinceTts = Date.now() - lastTtsStopAt;
    if (sinceTts < 260) {
      await waitMs(260 - sinceTts);
    }
    if (myToken !== sessionToken) return;

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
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

      if (event.error === 'no-speech' && accumulatedFinal.length === 0 && !latestInterim && retriesLeft > 0) {
        retriesLeft -= 1;
        handle.retrying = true;
        return;
      }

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

      if (handle.retrying) {
        currentRec = null;
        setTimeout(() => launchAttempt(), 180);
        return;
      }

      if (handle.deliverOnStop) {
        currentRec = null;
        recState = 'idle';
        if (getCombinedText()) deliverOnce();
        onStateChange?.('idle', '');
        onEnd?.();
        return;
      }

      const combined = getCombinedText();
      if (multiPart && combined && handle.gotResultThisTurn && accumulatedFinal.length < 3) {
        onStateChange?.('listening', 'Keep going if you have more answers, or pause to submit...');
        scheduleChainFinish();
        setTimeout(() => {
          if (myToken === sessionToken && !finalDelivered && !handle.cancelled) {
            launchAttempt();
          }
        }, 120);
        return;
      }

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

  setTimeout(() => launchAttempt(), 120);
  return true;
}
