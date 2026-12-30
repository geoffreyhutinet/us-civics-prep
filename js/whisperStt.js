/**
 * Local In-Browser Whisper Speech Recognition — Accent-Enhanced Edition (v5).
 *
 * Specifically optimized for non-native / L2 English accents (USCIS naturalization applicants):
 * 1. Uses MULTILINGUAL `onnx-community/whisper-base` by default (trained on 99 global language
 *    accents, constrained strictly to `{ language: 'english', task: 'transcribe' }`), with
 *    selectable `onnx-community/whisper-small` (Maximum Accent Accuracy) and
 *    `distil-whisper/distil-small.en` (Distilled Large-v2).
 * 2. Audio Pre-Processing before Whisper inference:
 *    - Trims leading & trailing dead room silence (keeping 260ms natural padding) so Whisper
 *      doesn't hallucinate on background fan/room hum
 *    - Peak-normalizes speech amplitude to 0.90 so soft-spoken speakers and subtle accented
 *      consonants remain crisp in the log-mel spectrogram.
 * 3. Unhurried, L2-friendly Voice Activity Detection (1850ms single-answer pause, 2700ms
 *    multi-answer pause, 14s initial thinking window) + persistent `getUserMedia` mic stream.
 */

const TRANSFORMERS_ESM =
  'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js';

export const DEFAULT_STT_MODEL_ID = 'onnx-community/whisper-base';

export const STT_MODEL_REGISTRY = [
  {
    id: 'onnx-community/whisper-base',
    name: 'Multilingual Whisper Base',
    badge: 'Recommended · 77MB',
    description: 'Trained on 99 global accents, locked to English output — fast & accent-friendly',
    isMultilingual: true
  },
  {
    id: 'distil-whisper/distil-small.en',
    name: 'Distil-Whisper Small (Large-v2 Distilled)',
    badge: 'High Detail · 172MB',
    description: 'Distilled from Whisper Large-v2 for strong word recognition at fast speed',
    isMultilingual: false
  },
  {
    id: 'onnx-community/whisper-small',
    name: 'Multilingual Whisper Small (Max Accent)',
    badge: 'Max Accent Accuracy · 249MB',
    description: '3x larger multilingual encoder for thick accents (slower ~1.5–2.5s transcription)',
    isMultilingual: true
  }
];

let selectedSttModelId = DEFAULT_STT_MODEL_ID;

export function setPreferredSttModel(modelId) {
  if (STT_MODEL_REGISTRY.some((m) => m.id === modelId)) {
    selectedSttModelId = modelId;
  } else {
    selectedSttModelId = DEFAULT_STT_MODEL_ID;
  }
}

export function getPreferredSttModel() {
  return selectedSttModelId;
}

export function getSttModelMeta(modelId = selectedSttModelId) {
  return (
    STT_MODEL_REGISTRY.find((m) => m.id === modelId) ||
    STT_MODEL_REGISTRY[0]
  );
}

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

// ==================== Whisper Pipeline Manager ====================
let loadedModelId = null;
let loadedTranscriber = null;
let loadingPromise = null;
let loadingTargetId = null;

export function isWhisperLoaded() {
  return Boolean(loadedTranscriber && loadedModelId === selectedSttModelId);
}

export async function ensureWhisperPipeline(targetId = selectedSttModelId) {
  const meta = getSttModelMeta(targetId);

  if (loadedTranscriber && loadedModelId === meta.id) {
    return { transcriber: loadedTranscriber, meta };
  }

  if (loadingPromise && loadingTargetId === meta.id) {
    return loadingPromise;
  }

  loadingTargetId = meta.id;
  loadingPromise = (async () => {
    emitWhisperStatus({
      state: 'downloading',
      percent: 5,
      message: `Loading ${meta.name} accent recognizer (cached once in browser)...`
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
      meta.id,
      {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (info) => {
          if (info?.status === 'progress' && typeof info.progress === 'number') {
            const pct = Math.min(99, Math.round(info.progress));
            emitWhisperStatus({
              state: 'downloading',
              percent: pct,
              message: `Downloading ${meta.name} (${pct}%) — saved locally for foreign-accent recognition...`
            });
          }
        }
      }
    );

    loadedModelId = meta.id;
    loadedTranscriber = transcriber;
    loadingPromise = null;

    emitWhisperStatus({
      state: 'ready',
      percent: 100,
      message: `✓ ${meta.name} ready`
    });

    return { transcriber, meta };
  })().catch((err) => {
    loadingPromise = null;
    loadingTargetId = null;
    throw err;
  });

  return loadingPromise;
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

// ==================== Signal Conditioning: Trim Silence & Normalize Gain ====================
/**
 * Trim dead leading/trailing room noise (preserving 260ms natural margin) and peak-normalize
 * speech amplitude to 0.90 so soft-spoken or accented consonants are crystal clear to Whisper.
 */
function conditionSpeechPcm(pcm, sampleRate = 16000) {
  if (!pcm || pcm.length === 0) return pcm;

  const winSize = Math.floor(sampleRate * 0.02); // 20ms frame
  const energyFloor = 0.008;
  let firstActive = 0;
  let lastActive = pcm.length - 1;

  // Find start of speech energy
  for (let i = 0; i < pcm.length - winSize; i += winSize) {
    let sum = 0;
    for (let j = 0; j < winSize; j++) {
      const v = pcm[i + j];
      sum += v * v;
    }
    if (Math.sqrt(sum / winSize) >= energyFloor) {
      firstActive = i;
      break;
    }
  }

  // Find end of speech energy
  for (let i = pcm.length - winSize; i >= firstActive; i -= winSize) {
    let sum = 0;
    for (let j = 0; j < winSize; j++) {
      const v = pcm[i + j];
      sum += v * v;
    }
    if (Math.sqrt(sum / winSize) >= energyFloor) {
      lastActive = i + winSize;
      break;
    }
  }

  const padBefore = Math.floor(sampleRate * 0.26);
  const padAfter = Math.floor(sampleRate * 0.32);
  const startIdx = Math.max(0, firstActive - padBefore);
  const endIdx = Math.min(pcm.length, lastActive + padAfter);
  const sliced = pcm.subarray(startIdx, endIdx);

  // Compute peak amplitude & normalize gently (cap max gain at 8x so room noise isn't over-amplified)
  let peak = 0;
  for (let i = 0; i < sliced.length; i++) {
    const abs = Math.abs(sliced[i]);
    if (abs > peak) peak = abs;
  }

  if (peak < 0.003) return sliced;
  const gain = Math.min(8.0, 0.9 / peak);
  if (Math.abs(gain - 1.0) < 0.05) return new Float32Array(sliced);

  const normalized = new Float32Array(sliced.length);
  for (let i = 0; i < sliced.length; i++) {
    const v = sliced[i] * gain;
    normalized[i] = v > 1 ? 1 : v < -1 ? -1 : v;
  }
  return normalized;
}

// ==================== Audio Blob -> Conditioned 16 kHz Mono Float32Array ====================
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

    let rawPcm;
    if (typeof OfflineAudioContext !== 'undefined') {
      const offline = new OfflineAudioContext(1, frameCount, targetRate);
      const src = offline.createBufferSource();
      src.buffer = decoded;
      src.connect(offline.destination);
      src.start(0);
      const rendered = await offline.startRendering();
      rawPcm = rendered.getChannelData(0);
    } else {
      const ch0 = decoded.getChannelData(0);
      const ratio = decoded.sampleRate / targetRate;
      rawPcm = new Float32Array(frameCount);
      for (let i = 0; i < frameCount; i++) {
        const idx = Math.min(ch0.length - 1, Math.floor(i * ratio));
        rawPcm[i] = ch0[idx];
      }
    }

    return conditionSpeechPcm(rawPcm, targetRate);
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
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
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

export async function startWhisperCapture({
  silenceMs = 1850,
  maxDurationMs = 22000,
  initialWaitMs = 14000,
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

  const pipelinePromise = ensureWhisperPipeline(selectedSttModelId);
  pipelinePromise.catch(() => {});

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

    if (!heardVoice && !cap.deliverOnStop && peakRms < 0.01) {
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

    onStateChange?.(
      'transcribing',
      isWhisperLoaded()
        ? 'Transcribing your answer...'
        : 'Finishing one-time accent model setup & transcribing...'
    );
    onTranscript?.('🧠 Understanding your speech...', { isFinal: false });

    try {
      const [pcm16k, { transcriber, meta }] = await Promise.all([
        decodeBlobTo16kMono(recBlob),
        pipelinePromise
      ]);

      if (myId !== captureIdCounter || cap.cancelled) {
        onStateChange?.('idle', '');
        onEnd?.();
        return;
      }

      const genOptions = {
        chunk_length_s: 20,
        stride_length_s: 3,
        return_timestamps: false
      };

      // Constrain multilingual Whisper strictly to English transcription while leveraging
      // its 99-language accent-trained acoustic encoder!
      if (meta.isMultilingual) {
        genOptions.language = 'english';
        genOptions.task = 'transcribe';
      }

      const result = await transcriber(pcm16k, genOptions);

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

  onStateChange?.('listening', 'Listening — take your time and speak clearly');

  // Sensitive thresholds so soft-spoken speakers trigger reliably
  const SPEECH_RMS_THRESHOLD = 0.018;
  const CONTINUE_RMS_THRESHOLD = 0.012;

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

    const visualPct = Math.min(100, Math.round(Math.pow(Math.min(1, rms * 8.5), 0.7) * 100));
    onLevel?.(visualPct);

    const now = Date.now();
    if (!heardVoice && rms >= SPEECH_RMS_THRESHOLD) {
      heardVoice = true;
      lastVoiceAt = now;
      onStateChange?.('hearing', 'Hearing your voice... (take your time; pause or tap Done when finished)');
    } else if (heardVoice && rms >= CONTINUE_RMS_THRESHOLD) {
      lastVoiceAt = now;
    }

    if (heardVoice && now - lastVoiceAt >= silenceMs && now - startedAt >= 800) {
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
