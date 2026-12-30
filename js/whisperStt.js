/**
 * Local In-Browser Whisper Speech Recognition + Persistent Microphone Manager.
 *
 * Solves Chromium/Electron's notorious `webkitSpeechRecognition` multi-question failures by:
 * 1. Keeping ONE authorized `getUserMedia` microphone stream open across Question 1..20
 *    (zero repeated permission/device switches, zero user-gesture timeouts on Question 2+,
 *    cleanly released as soon as the interview or tab exits).
 * 2. Measuring real microphone RMS audio levels via Web Audio `AnalyserNode` for:
 *    - Live visual volume meter (0..100%) so the user sees proof their mic is working
 *    - Smart Voice Activity Detection (waits until speech starts, then auto-stops after
 *      a natural silence pause — or immediately when the user clicks "Done Speaking").
 * 3. Transcribing 100% locally in the browser using `onnx-community/whisper-tiny.en` (q8 WASM,
 *    ~40 MB cached once in browser CacheStorage) — no Google cloud socket, works identically
 *    on Question 1, Question 2, ..., Question 20 across Chrome, Edge, Electron, Firefox, and Safari.
 */

const TRANSFORMERS_ESM =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js';
const WHISPER_MODEL_ID = 'onnx-community/whisper-tiny.en';

let statusCallback = null;
export function onWhisperStatus(fn) {
  statusCallback = fn;
}

function emitWhisperStatus(payload) {
  statusCallback?.(payload);
}

export function isLocalWhisperSupported() {
  return (
    typeof window !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined' &&
    (typeof AudioContext !== 'undefined' || typeof webkitAudioContext !== 'undefined')
  );
}

// ==================== Whisper Pipeline Singleton ====================
let whisperPipelinePromise = null;
let whisperReady = false;

export function isWhisperLoaded() {
  return whisperReady;
}

export async function ensureWhisperPipeline() {
  if (!whisperPipelinePromise) {
    whisperPipelinePromise = (async () => {
      emitWhisperStatus({
        state: 'downloading',
        percent: 5,
        message: 'Loading local Whisper speech recognition (cached once in browser)...'
      });

      const { pipeline, env } = await import(TRANSFORMERS_ESM);
      env.allowLocalModels = false;
      if (env.backends?.onnx?.wasm) {
        env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
          ? Math.min(4, navigator.hardwareConcurrency || 1)
          : 1;
      }

      const transcriber = await pipeline(
        'automatic-speech-recognition',
        WHISPER_MODEL_ID,
        {
          dtype: 'q8',
          device: 'wasm',
          progress_callback: (info) => {
            if (info?.status === 'progress' && typeof info.progress === 'number') {
              const pct = Math.min(99, Math.round(info.progress));
              emitWhisperStatus({
                state: 'downloading',
                percent: pct,
                message: `Downloading local Whisper speech recognition (${pct}%) — cached once...`
              });
            }
          }
        }
      );

      whisperReady = true;
      emitWhisperStatus({
        state: 'ready',
        percent: 100,
        message: '✓ Local Whisper voice recognition ready'
      });
      return transcriber;
    })().catch((err) => {
      whisperPipelinePromise = null;
      whisperReady = false;
      throw err;
    });
  }
  return whisperPipelinePromise;
}

// ==================== Persistent Microphone & AudioContext ====================
let sharedMicStream = null;
let sharedAudioCtx = null;
let sharedSourceNode = null;
let sharedAnalyser = null;

function isStreamActive(stream) {
  if (!stream) return false;
  const tracks = stream.getAudioTracks();
  return tracks.length > 0 && tracks.some((t) => t.readyState === 'live');
}

/**
 * Acquire (or reuse) the live microphone stream and Web Audio analyser.
 * Call during a user gesture (e.g., clicking "Begin Official Voice Interview" or "Tap to Speak")
 * so subsequent questions (Question 2..20) record instantaneously without gesture blocks!
 */
export async function acquirePersistentMic() {
  if (isStreamActive(sharedMicStream) && sharedAudioCtx && sharedAnalyser) {
    if (sharedAudioCtx.state === 'suspended') {
      try {
        await sharedAudioCtx.resume();
      } catch {
        // ignore
      }
    }
    return {
      stream: sharedMicStream,
      audioCtx: sharedAudioCtx,
      analyser: sharedAnalyser
    };
  }

  releasePersistentMic();

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    }
  });

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    try {
      await audioCtx.resume();
    } catch {
      // ignore
    }
  }

  const source = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.35;
  source.connect(analyser);

  sharedMicStream = stream;
  sharedAudioCtx = audioCtx;
  sharedSourceNode = source;
  sharedAnalyser = analyser;

  return { stream, audioCtx, analyser };
}

/**
 * Release microphone hardware tracks cleanly (turns off browser mic indicator when exiting).
 */
export function releasePersistentMic() {
  if (sharedSourceNode) {
    try {
      sharedSourceNode.disconnect();
    } catch {
      // ignore
    }
    sharedSourceNode = null;
  }
  sharedAnalyser = null;

  if (sharedMicStream) {
    try {
      sharedMicStream.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    sharedMicStream = null;
  }

  if (sharedAudioCtx) {
    try {
      sharedAudioCtx.close();
    } catch {
      // ignore
    }
    sharedAudioCtx = null;
  }
}

// ==================== Audio Blob -> 16 kHz Mono Float32Array ====================
async function decodeBlobTo16kMono(blob) {
  const arrayBuf = await blob.arrayBuffer();
  if (!arrayBuf || arrayBuf.byteLength < 64) {
    throw new Error('Empty audio recording');
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const decodeCtx =
    sharedAudioCtx && sharedAudioCtx.state !== 'closed'
      ? sharedAudioCtx
      : new AudioCtx();
  const closeAfter = decodeCtx !== sharedAudioCtx;

  try {
    const decoded = await decodeCtx.decodeAudioData(arrayBuf.slice(0));
    const targetRate = 16000;
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));

    if (typeof OfflineAudioContext !== 'undefined') {
      const offline = new OfflineAudioContext(1, frameCount, targetRate);
      const src = offline.createBufferSource();
      src.buffer = decoded;
      src.connect(offline.destination);
      src.start(0);
      const rendered = await offline.startRendering();
      return rendered.getChannelData(0);
    }

    // Simple linear resample fallback
    const ch0 = decoded.getChannelData(0);
    const ratio = decoded.sampleRate / targetRate;
    const out = new Float32Array(frameCount);
    for (let i = 0; i < frameCount; i++) {
      const idx = Math.min(ch0.length - 1, Math.floor(i * ratio));
      out[i] = ch0[idx];
    }
    return out;
  } finally {
    if (closeAfter) {
      try {
        await decodeCtx.close();
      } catch {
        // ignore
      }
    }
  }
}

function cleanWhisperTranscript(raw) {
  return String(raw || '')
    .replace(/\[[^\]]*\]/g, ' ') // strip [BLANK_AUDIO], [inaudible], [MUSIC]
    .replace(/\([^)]*\)/g, ' ') // strip (silence), (sighs)
    .replace(/\s+/g, ' ')
    .trim();
}

function pickSupportedMimeType() {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4'
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

// ==================== Active Recording Session ====================
let activeCapture = null;
let captureIdCounter = 0;

export function isWhisperRecording() {
  return activeCapture !== null;
}

export function stopWhisperCapture(deliverCaptured = false) {
  if (!activeCapture) return;
  const cap = activeCapture;
  cap.deliverOnStop = deliverCaptured;
  cap.cancelled = !deliverCaptured;
  cap.cleanupTimers();
  activeCapture = null;
  try {
    if (cap.recorder && cap.recorder.state !== 'inactive') {
      cap.recorder.stop();
    } else {
      cap.onAborted?.();
    }
  } catch {
    cap.onAborted?.();
  }
}

/**
 * Record user speech with real-time RMS level metering + smart silence auto-stop,
 * then transcribe locally with Whisper Tiny.en.
 */
export async function startWhisperCapture({
  silenceMs = 1450,
  maxDurationMs = 18000,
  initialWaitMs = 11000,
  onStateChange,
  onLevel,
  onTranscript,
  onFinal,
  onEnd,
  onError
}) {
  const myId = ++captureIdCounter;

  if (activeCapture) {
    stopWhisperCapture(false);
  }

  onStateChange?.('starting', 'Opening microphone...');

  // Start warming Whisper in parallel with mic recording so model download overlaps with speaking!
  const pipelinePromise = ensureWhisperPipeline();
  pipelinePromise.catch(() => {}); // handled on await below

  let mic;
  try {
    mic = await acquirePersistentMic();
  } catch (err) {
    if (myId !== captureIdCounter) return false;
    const msg =
      err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
        ? 'Microphone permission was blocked. Allow microphone access in your browser address bar, or type your answer below.'
        : 'Could not access your microphone. Check your audio input device or type your answer below.';
    onStateChange?.('idle', msg);
    onError?.(msg, err?.name || 'mic-error');
    return false;
  }

  if (myId !== captureIdCounter) return false;

  const mimeType = pickSupportedMimeType();
  let recorder;
  try {
    recorder = mimeType
      ? new MediaRecorder(mic.stream, { mimeType })
      : new MediaRecorder(mic.stream);
  } catch {
    recorder = new MediaRecorder(mic.stream);
  }

  const chunks = [];
  const timeDomainBuf = new Uint8Array(mic.analyser.fftSize);
  const startedAt = Date.now();
  let heardVoice = false;
  let lastVoiceAt = Date.now();
  let peakRms = 0;
  let meterInterval = null;
  let maxTimer = null;

  const cleanupTimers = () => {
    if (meterInterval) {
      clearInterval(meterInterval);
      meterInterval = null;
    }
    if (maxTimer) {
      clearTimeout(maxTimer);
      maxTimer = null;
    }
    onLevel?.(0);
  };

  const cap = {
    id: myId,
    recorder,
    cancelled: false,
    deliverOnStop: false,
    cleanupTimers,
    onAborted: () => {
      onStateChange?.('idle', '');
      onEnd?.();
    }
  };
  activeCapture = cap;

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) {
      chunks.push(e.data);
    }
  };

  recorder.onerror = () => {
    cleanupTimers();
    if (activeCapture === cap) activeCapture = null;
    if (myId !== captureIdCounter || cap.cancelled) return;
    const msg = 'Microphone recording encountered an error. Tap Speak to try again.';
    onStateChange?.('idle', msg);
    onError?.(msg, 'recorder-error');
  };

  recorder.onstop = async () => {
    cleanupTimers();
    if (activeCapture === cap) activeCapture = null;

    if (myId !== captureIdCounter || cap.cancelled) {
      onStateChange?.('idle', '');
      onEnd?.();
      return;
    }

    // If user never spoke above noise floor and didn't force-submit
    if (!heardVoice && !cap.deliverOnStop && peakRms < 0.012) {
      const msg = 'No speech detected — speak a bit louder or closer to your mic, or tap Speak again.';
      onStateChange?.('idle', msg);
      onError?.(msg, 'no-speech');
      onEnd?.();
      return;
    }

    const recBlob = new Blob(chunks, {
      type: recorder.mimeType || mimeType || 'audio/webm'
    });

    if (recBlob.size < 200) {
      const msg = 'Recording was too brief. Tap Speak and say your answer clearly.';
      onStateChange?.('idle', msg);
      onError?.(msg, 'no-speech');
      onEnd?.();
      return;
    }

    onStateChange?.('transcribing', isWhisperLoaded() ? 'Transcribing your answer...' : 'Finishing one-time AI speech setup & transcribing...');
    onTranscript?.('🧠 Transcribing your voice...', { isFinal: false });

    try {
      const [pcm16k, transcriber] = await Promise.all([
        decodeBlobTo16kMono(recBlob),
        pipelinePromise
      ]);

      if (myId !== captureIdCounter || cap.cancelled) {
        onStateChange?.('idle', '');
        onEnd?.();
        return;
      }

      const result = await transcriber(pcm16k, {
        chunk_length_s: 20,
        stride_length_s: 3,
        return_timestamps: false
      });

      if (myId !== captureIdCounter || cap.cancelled) {
        onStateChange?.('idle', '');
        onEnd?.();
        return;
      }

      const text = cleanWhisperTranscript(result?.text || '');
      if (!text) {
        const msg = 'Didn’t catch clear words — tap Speak to try again, or type below.';
        onStateChange?.('idle', msg);
        onError?.(msg, 'no-speech');
        onEnd?.();
        return;
      }

      onTranscript?.(text, { isFinal: true });
      onStateChange?.('idle', '');
      onFinal?.(text, [text]);
      onEnd?.();
    } catch (err) {
      console.warn('[CivicPath Whisper STT error]', err);
      if (myId !== captureIdCounter) return;
      const msg = 'Could not transcribe audio. Tap Speak to retry or type your answer below.';
      onStateChange?.('idle', msg);
      onError?.(msg, 'transcribe-error');
      onEnd?.();
    }
  };

  try {
    recorder.start(150);
  } catch {
    cleanupTimers();
    if (activeCapture === cap) activeCapture = null;
    const msg = 'Could not start audio recording. Tap Speak to try again.';
    onStateChange?.('idle', msg);
    onError?.(msg, 'start-error');
    return false;
  }

  onStateChange?.('listening', 'Listening — speak clearly now');

  // Poll RMS audio level every 60ms for live volume bar & Voice Activity Detection
  const SPEECH_RMS_THRESHOLD = 0.022;
  const CONTINUE_RMS_THRESHOLD = 0.015;

  meterInterval = setInterval(() => {
    if (myId !== captureIdCounter || cap.cancelled || !mic.analyser) {
      cleanupTimers();
      return;
    }

    mic.analyser.getByteTimeDomainData(timeDomainBuf);
    let sumSq = 0;
    for (let i = 0; i < timeDomainBuf.length; i++) {
      const norm = (timeDomainBuf[i] - 128) / 128;
      sumSq += norm * norm;
    }
    const rms = Math.sqrt(sumSq / timeDomainBuf.length);
    if (rms > peakRms) peakRms = rms;

    // Smooth 0..100 visual meter level
    const visualPct = Math.min(100, Math.round(Math.pow(Math.min(1, rms * 8), 0.7) * 100));
    onLevel?.(visualPct);

    const now = Date.now();
    if (!heardVoice && rms >= SPEECH_RMS_THRESHOLD) {
      heardVoice = true;
      lastVoiceAt = now;
      onStateChange?.('hearing', 'Hearing your voice... (pause or tap Done when finished)');
    } else if (heardVoice && rms >= CONTINUE_RMS_THRESHOLD) {
      lastVoiceAt = now;
    }

    // Auto-stop once user has spoken and then paused for `silenceMs`
    if (heardVoice && now - lastVoiceAt >= silenceMs && now - startedAt >= 650) {
      cap.deliverOnStop = true;
      cleanupTimers();
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
      return;
    }

    // Timeout if user hasn't started speaking after initialWaitMs (11s)
    if (!heardVoice && now - startedAt >= initialWaitMs) {
      cleanupTimers();
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      }
    }
  }, 60);

  // Hard cap on single recording length
  maxTimer = setTimeout(() => {
    if (myId === captureIdCounter && !cap.cancelled && recorder.state !== 'inactive') {
      cap.deliverOnStop = true;
      cleanupTimers();
      try {
        recorder.stop();
      } catch {
        // ignore
      }
    }
  }, maxDurationMs);

  return true;
}
