/**
 * Human Neural Voice Registry for CivicPath (100% Client-Side, Zero API Keys).
 *
 * Combines TWO open-source neural TTS registries running locally in the browser via WASM/WebGPU:
 * 1. Piper Neural Human Voices (rhasspy/piper-voices on HuggingFace)
 *    - 13 natural human voices (~60 MB cached permanently per voice in browser OPFS)
 *    - Ultra-low latency (~120–250ms per sentence on any CPU, single-thread safe on GitHub Pages)
 * 2. Kokoro-82M Studio AI Voices (onnx-community/Kokoro-82M-v1.0-ONNX via kokoro-js)
 *    - 11 expressive studio Grade-A/B voices (~92 MB shared once across all 11 voices)
 */

const PIPER_HF_BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main';
const PIPER_PHONEMIZE_ESM =
  'https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/dist/piper-DeOu3H9E.js/+esm';
const ONNX_ESM = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/+esm';
const ONNX_WASM_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/1.18.0/';
const PIPER_WASM_BASE =
  'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize';
const KOKORO_ESM = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';
const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

export const DEFAULT_NEURAL_VOICE_ID = 'piper:en_US-lessac-medium';

export const NEURAL_VOICE_REGISTRY = [
  // ==================== Piper Neural Human Voices (Fast CPU WASM) ====================
  {
    id: 'piper:en_US-lessac-medium',
    engine: 'piper',
    modelKey: 'en_US-lessac-medium',
    hfPath: 'en/en_US/lessac/medium/en_US-lessac-medium.onnx',
    name: 'Officer Lessac',
    accent: 'U.S. Female',
    style: 'Crisp & Natural (Recommended)',
    sizeMB: 60
  },
  {
    id: 'piper:en_US-ryan-medium',
    engine: 'piper',
    modelKey: 'en_US-ryan-medium',
    hfPath: 'en/en_US/ryan/medium/en_US-ryan-medium.onnx',
    name: 'Officer Ryan',
    accent: 'U.S. Male',
    style: 'Steady Broadcast Tone',
    sizeMB: 60
  },
  {
    id: 'piper:en_US-amy-medium',
    engine: 'piper',
    modelKey: 'en_US-amy-medium',
    hfPath: 'en/en_US/amy/medium/en_US-amy-medium.onnx',
    name: 'Officer Amy',
    accent: 'U.S. Female',
    style: 'Warm Conversational',
    sizeMB: 60
  },
  {
    id: 'piper:en_US-kristin-medium',
    engine: 'piper',
    modelKey: 'en_US-kristin-medium',
    hfPath: 'en/en_US/kristin/medium/en_US-kristin-medium.onnx',
    name: 'Officer Kristin',
    accent: 'U.S. Female',
    style: 'Friendly & Clear',
    sizeMB: 61
  },
  {
    id: 'piper:en_US-bryce-medium',
    engine: 'piper',
    modelKey: 'en_US-bryce-medium',
    hfPath: 'en/en_US/bryce/medium/en_US-bryce-medium.onnx',
    name: 'Officer Bryce',
    accent: 'U.S. Male',
    style: 'Calm & Clear',
    sizeMB: 61
  },
  {
    id: 'piper:en_US-joe-medium',
    engine: 'piper',
    modelKey: 'en_US-joe-medium',
    hfPath: 'en/en_US/joe/medium/en_US-joe-medium.onnx',
    name: 'Officer Joe',
    accent: 'U.S. Male',
    style: 'Natural American',
    sizeMB: 60
  },
  {
    id: 'piper:en_US-john-medium',
    engine: 'piper',
    modelKey: 'en_US-john-medium',
    hfPath: 'en/en_US/john/medium/en_US-john-medium.onnx',
    name: 'Officer John',
    accent: 'U.S. Male',
    style: 'Deep & Authoritative',
    sizeMB: 61
  },
  {
    id: 'piper:en_US-norman-medium',
    engine: 'piper',
    modelKey: 'en_US-norman-medium',
    hfPath: 'en/en_US/norman/medium/en_US-norman-medium.onnx',
    name: 'Officer Norman',
    accent: 'U.S. Male',
    style: 'Warm Narrator',
    sizeMB: 61
  },
  {
    id: 'piper:en_US-hfc_female-medium',
    engine: 'piper',
    modelKey: 'en_US-hfc_female-medium',
    hfPath: 'en/en_US/hfc_female/medium/en_US-hfc_female-medium.onnx',
    name: 'Officer Hannah (HFC)',
    accent: 'U.S. Female',
    style: 'High-Fidelity Studio',
    sizeMB: 60
  },
  {
    id: 'piper:en_US-hfc_male-medium',
    engine: 'piper',
    modelKey: 'en_US-hfc_male-medium',
    hfPath: 'en/en_US/hfc_male/medium/en_US-hfc_male-medium.onnx',
    name: 'Officer Marcus (HFC)',
    accent: 'U.S. Male',
    style: 'High-Fidelity Studio',
    sizeMB: 60
  },
  {
    id: 'piper:en_US-libritts_r-medium',
    engine: 'piper',
    modelKey: 'en_US-libritts_r-medium',
    hfPath: 'en/en_US/libritts_r/medium/en_US-libritts_r-medium.onnx',
    name: 'Officer Libri',
    accent: 'U.S. Neutral',
    style: 'Natural Audiobook Cadence',
    sizeMB: 75
  },
  {
    id: 'piper:en_GB-cori-medium',
    engine: 'piper',
    modelKey: 'en_GB-cori-medium',
    hfPath: 'en/en_GB/cori/medium/en_GB-cori-medium.onnx',
    name: 'Cori',
    accent: 'U.K. Female',
    style: 'Warm British Neural',
    sizeMB: 60
  },
  {
    id: 'piper:en_GB-alan-medium',
    engine: 'piper',
    modelKey: 'en_GB-alan-medium',
    hfPath: 'en/en_GB/alan/medium/en_GB-alan-medium.onnx',
    name: 'Alan',
    accent: 'U.K. Male',
    style: 'Clear British Neural',
    sizeMB: 60
  },

  // ==================== Kokoro-82M Studio Voices (Shared 92MB Model) ====================
  {
    id: 'kokoro:af_heart',
    engine: 'kokoro',
    modelKey: 'af_heart',
    name: 'Heart ★',
    accent: 'U.S. Female',
    style: 'Studio Grade-A Lifelike',
    sizeMB: 92
  },
  {
    id: 'kokoro:af_bella',
    engine: 'kokoro',
    modelKey: 'af_bella',
    name: 'Bella ★',
    accent: 'U.S. Female',
    style: 'Warm & Expressive Studio',
    sizeMB: 92
  },
  {
    id: 'kokoro:am_michael',
    engine: 'kokoro',
    modelKey: 'am_michael',
    name: 'Michael ★',
    accent: 'U.S. Male',
    style: 'Lifelike Studio Officer',
    sizeMB: 92
  },
  {
    id: 'kokoro:af_nicole',
    engine: 'kokoro',
    modelKey: 'af_nicole',
    name: 'Nicole',
    accent: 'U.S. Female',
    style: 'Calm & Gentle Studio',
    sizeMB: 92
  },
  {
    id: 'kokoro:af_sarah',
    engine: 'kokoro',
    modelKey: 'af_sarah',
    name: 'Sarah',
    accent: 'U.S. Female',
    style: 'Polished Professional',
    sizeMB: 92
  },
  {
    id: 'kokoro:af_nova',
    engine: 'kokoro',
    modelKey: 'af_nova',
    name: 'Nova',
    accent: 'U.S. Female',
    style: 'Bright & Clear',
    sizeMB: 92
  },
  {
    id: 'kokoro:am_fenrir',
    engine: 'kokoro',
    modelKey: 'am_fenrir',
    name: 'Fenrir',
    accent: 'U.S. Male',
    style: 'Deep & Resonant',
    sizeMB: 92
  },
  {
    id: 'kokoro:am_puck',
    engine: 'kokoro',
    modelKey: 'am_puck',
    name: 'Puck',
    accent: 'U.S. Male',
    style: 'Upbeat & Conversational',
    sizeMB: 92
  },
  {
    id: 'kokoro:am_liam',
    engine: 'kokoro',
    modelKey: 'am_liam',
    name: 'Liam',
    accent: 'U.S. Male',
    style: 'Crisp & Steady',
    sizeMB: 92
  },
  {
    id: 'kokoro:bf_emma',
    engine: 'kokoro',
    modelKey: 'bf_emma',
    name: 'Emma ★',
    accent: 'U.K. Female',
    style: 'Studio Lifelike British',
    sizeMB: 92
  },
  {
    id: 'kokoro:bm_george',
    engine: 'kokoro',
    modelKey: 'bm_george',
    name: 'George',
    accent: 'U.K. Male',
    style: 'Studio British Narrator',
    sizeMB: 92
  }
];

export function getNeuralVoiceMeta(voiceId) {
  return NEURAL_VOICE_REGISTRY.find((v) => v.id === voiceId) || null;
}

export function isNeuralVoiceId(voiceId) {
  return typeof voiceId === 'string' && (voiceId.startsWith('piper:') || voiceId.startsWith('kokoro:'));
}

// ==================== Global Status Notification Hook ====================
let statusListener = null;

export function onNeuralVoiceStatus(fn) {
  statusListener = fn;
}

function emitStatus(payload) {
  statusListener?.(payload);
}

// ==================== LRU Audio Clip Cache ====================
const MAX_AUDIO_CACHE = 45;
const audioClipCache = new Map(); // key: `${voiceId}::${text}` -> Blob

function cacheAudioBlob(key, blob) {
  if (audioClipCache.has(key)) {
    audioClipCache.delete(key);
  } else if (audioClipCache.size >= MAX_AUDIO_CACHE) {
    const oldest = audioClipCache.keys().next().value;
    audioClipCache.delete(oldest);
  }
  audioClipCache.set(key, blob);
}

// ==================== OPFS Persistent Model Cache (Piper) ====================
async function readOpfsFile(filename) {
  if (!navigator.storage?.getDirectory) return null;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('civicpath-piper', { create: true });
    const handle = await dir.getFileHandle(filename);
    const file = await handle.getFile();
    return file.size > 0 ? file : null;
  } catch {
    return null;
  }
}

async function writeOpfsFile(filename, blob) {
  if (!navigator.storage?.getDirectory) return;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('civicpath-piper', { create: true });
    const handle = await dir.getFileHandle(filename, { create: true });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
  } catch {
    // Ignore quota errors in private browsing
  }
}

export async function getCachedPiperVoiceIds() {
  const cached = new Set();
  if (!navigator.storage?.getDirectory) return cached;
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('civicpath-piper', { create: true });
    for await (const name of dir.keys()) {
      if (name.endsWith('.onnx')) {
        const key = name.replace(/\.onnx$/, '');
        cached.add(`piper:${key}`);
      }
    }
  } catch {
    // ignore
  }
  return cached;
}

async function fetchWithProgress(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Voice model download failed (HTTP ${res.status})`);
  }
  const total = Number(res.headers.get('Content-Length') || 0);
  const reader = res.body?.getReader();
  if (!reader) {
    return await res.blob();
  }
  const chunks = [];
  let loaded = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress?.({ loaded, total });
  }
  return new Blob(chunks, {
    type: res.headers.get('Content-Type') || 'application/octet-stream'
  });
}

async function getOrDownloadPiperAsset(url, filename, label, showProgress = false) {
  const cached = await readOpfsFile(filename);
  if (cached) return cached;

  if (showProgress) {
    emitStatus({
      state: 'downloading',
      percent: 0,
      message: `Downloading ${label} human voice (0%) — saved locally for instant reuse...`
    });
  }

  const blob = await fetchWithProgress(url, ({ loaded, total }) => {
    if (!showProgress) return;
    const pct = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : null;
    const mb = (loaded / (1024 * 1024)).toFixed(1);
    emitStatus({
      state: 'downloading',
      percent: pct ?? 50,
      message:
        pct !== null
          ? `Downloading ${label} human voice (${pct}%) — cached once in your browser...`
          : `Downloading ${label} human voice (${mb} MB)...`
    });
  });

  await writeOpfsFile(filename, blob);
  return blob;
}

// ==================== PCM -> WAV Encoder ====================
function pcmFloat32ToWavBlob(pcm, sampleRate) {
  const numSamples = pcm.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  // "RIFF"
  view.setUint32(0, 1179011410, true);
  view.setUint32(4, 36 + numSamples * 2, true);
  // "WAVE"
  view.setUint32(8, 1163280727, true);
  // "fmt "
  view.setUint32(12, 544501094, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  // "data"
  view.setUint32(36, 1635017060, true);
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = pcm[i];
    const clamped = s >= 1 ? 32767 : s <= -1 ? -32768 : (s * 32768) | 0;
    view.setInt16(offset, clamped, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

function splitSentences(text, maxLen = 360) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxLen) return [cleaned];

  const parts = cleaned.match(/[^.!?…]+[.!?…]*\s*/g) || [cleaned];
  const chunks = [];
  let cur = '';
  for (const part of parts) {
    if ((cur + part).length > maxLen && cur.trim()) {
      chunks.push(cur.trim());
      cur = part;
    } else {
      cur += part;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

// ==================== Engine 1: Piper Neural WASM Runtime ====================
let piperDepsPromise = null;
let loadedPiperVoiceId = null;
let loadedPiperConfig = null;
let loadedPiperSession = null;
let piperInitLock = Promise.resolve();

async function loadPiperDeps() {
  if (!piperDepsPromise) {
    piperDepsPromise = Promise.all([
      import(PIPER_PHONEMIZE_ESM),
      import(ONNX_ESM)
    ]).then(([phonemizeMod, ortMod]) => {
      const ort = ortMod.default || ortMod;
      if (ort.env) {
        ort.env.allowLocalModels = false;
        if (ort.env.wasm) {
          // GitHub Pages is not crossOriginIsolated (no SharedArrayBuffer), so use 1 SIMD thread cleanly
          ort.env.wasm.numThreads = self.crossOriginIsolated
            ? Math.min(4, navigator.hardwareConcurrency || 1)
            : 1;
          ort.env.wasm.wasmPaths = ONNX_WASM_BASE;
        }
      }
      return {
        createPiperPhonemize: phonemizeMod.createPiperPhonemize,
        ort
      };
    });
  }
  return piperDepsPromise;
}

async function ensurePiperVoiceSession(meta) {
  if (loadedPiperVoiceId === meta.id && loadedPiperSession && loadedPiperConfig) {
    return { session: loadedPiperSession, config: loadedPiperConfig };
  }

  // Serialize model initialization so concurrent clicks don't double-download
  const next = piperInitLock.then(async () => {
    if (loadedPiperVoiceId === meta.id && loadedPiperSession && loadedPiperConfig) {
      return { session: loadedPiperSession, config: loadedPiperConfig };
    }

    const { ort } = await loadPiperDeps();
    const jsonName = `${meta.modelKey}.onnx.json`;
    const onnxName = `${meta.modelKey}.onnx`;

    const configBlob = await getOrDownloadPiperAsset(
      `${PIPER_HF_BASE}/${meta.hfPath}.json`,
      jsonName,
      meta.name,
      false
    );
    const config = JSON.parse(await configBlob.text());

    const modelBlob = await getOrDownloadPiperAsset(
      `${PIPER_HF_BASE}/${meta.hfPath}`,
      onnxName,
      meta.name,
      true
    );

    emitStatus({
      state: 'initializing',
      percent: 100,
      message: `Activating ${meta.name} neural voice engine...`
    });

    const buffer = await modelBlob.arrayBuffer();
    const session = await ort.InferenceSession.create(buffer, {
      executionProviders: ['wasm']
    });

    loadedPiperVoiceId = meta.id;
    loadedPiperConfig = config;
    loadedPiperSession = session;

    emitStatus({
      state: 'ready',
      voiceId: meta.id,
      message: `✓ ${meta.name} neural voice ready`
    });

    return { session, config };
  });

  piperInitLock = next.catch(() => {});
  return next;
}

async function phonemizePiperChunk(text, espeakVoice) {
  const { createPiperPhonemize } = await loadPiperDeps();
  const input = JSON.stringify([{ text: text.trim() }]);

  return new Promise(async (resolve, reject) => {
    try {
      const module = await createPiperPhonemize({
        print: (data) => {
          try {
            resolve(JSON.parse(data).phoneme_ids);
          } catch (e) {
            reject(e);
          }
        },
        printErr: (msg) => {
          // espeak occasionally logs non-fatal warnings; only reject if no output arrives
          console.warn('[Piper phonemizer]', msg);
        },
        locateFile: (url) => {
          if (url.endsWith('.wasm')) return `${PIPER_WASM_BASE}.wasm`;
          if (url.endsWith('.data')) return `${PIPER_WASM_BASE}.data`;
          return url;
        }
      });
      module.callMain([
        '-l',
        espeakVoice,
        '--input',
        input,
        '--espeak_data',
        '/espeak-ng-data'
      ]);
    } catch (err) {
      reject(err);
    }
  });
}

async function synthesizePiperBlob(meta, text) {
  const { session, config } = await ensurePiperVoiceSession(meta);
  const { ort } = await loadPiperDeps();

  const chunks = splitSentences(text);
  if (chunks.length === 0) throw new Error('Empty text');

  const sampleRate = config.audio.sample_rate;
  const noiseScale = config.inference.noise_scale;
  const lengthScale = config.inference.length_scale;
  const noiseW = config.inference.noise_w;
  const hasMultiSpeaker =
    config.speaker_id_map && Object.keys(config.speaker_id_map).length > 0;

  const pcms = [];
  for (const chunk of chunks) {
    const phonemeIds = await phonemizePiperChunk(chunk, config.espeak.voice);
    const feeds = {
      input: new ort.Tensor('int64', phonemeIds, [1, phonemeIds.length]),
      input_lengths: new ort.Tensor('int64', [phonemeIds.length]),
      scales: new ort.Tensor('float32', [noiseScale, lengthScale, noiseW])
    };
    if (hasMultiSpeaker) {
      feeds.sid = new ort.Tensor('int64', [0]);
    }
    const results = await session.run(feeds);
    pcms.push(results.output.data);
  }

  const totalLen = pcms.reduce((acc, arr) => acc + arr.length, 0);
  const merged = new Float32Array(totalLen);
  let offset = 0;
  for (const arr of pcms) {
    merged.set(arr, offset);
    offset += arr.length;
  }

  return pcmFloat32ToWavBlob(merged, sampleRate);
}

// ==================== Engine 2: Kokoro-82M Studio Runtime ====================
let kokoroInstancePromise = null;

async function ensureKokoroEngine(voiceLabel) {
  if (!kokoroInstancePromise) {
    kokoroInstancePromise = (async () => {
      emitStatus({
        state: 'downloading',
        percent: 5,
        message: `Loading Kokoro Studio AI Engine (${voiceLabel}) — cached once across all 11 studio voices...`
      });

      const { KokoroTTS } = await import(KOKORO_ESM);

      const tts = await KokoroTTS.from_pretrained(KOKORO_MODEL_ID, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (info) => {
          if (info?.status === 'progress' && typeof info.progress === 'number') {
            const pct = Math.min(99, Math.round(info.progress));
            emitStatus({
              state: 'downloading',
              percent: pct,
              message: `Downloading Kokoro Studio Voices (${pct}%) — cached for instant reuse...`
            });
          }
        }
      });

      emitStatus({
        state: 'ready',
        message: `✓ Kokoro Studio human voices ready`
      });

      return tts;
    })().catch((err) => {
      kokoroInstancePromise = null;
      throw err;
    });
  }
  return kokoroInstancePromise;
}

async function synthesizeKokoroBlob(meta, text) {
  const tts = await ensureKokoroEngine(meta.name);
  const chunks = splitSentences(text, 280);
  if (chunks.length === 1) {
    const rawAudio = await tts.generate(chunks[0], {
      voice: meta.modelKey,
      speed: 1.0
    });
    return rawAudio.toBlob();
  }

  // Merge multi-sentence audio seamlessly at 24 kHz
  const arrays = [];
  let rate = 24000;
  for (const chunk of chunks) {
    const rawAudio = await tts.generate(chunk, {
      voice: meta.modelKey,
      speed: 1.0
    });
    rate = rawAudio.sampling_rate || 24000;
    arrays.push(rawAudio.audio);
  }
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const merged = new Float32Array(total);
  let off = 0;
  for (const a of arrays) {
    merged.set(a, off);
    off += a.length;
  }
  return pcmFloat32ToWavBlob(merged, rate);
}

// ==================== Public Synthesis Entry Point ====================
export async function synthesizeNeuralSpeech(voiceId, text) {
  const meta = getNeuralVoiceMeta(voiceId) || getNeuralVoiceMeta(DEFAULT_NEURAL_VOICE_ID);
  if (!meta) throw new Error(`Unknown neural voice: ${voiceId}`);

  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error('Empty speech text');

  const cacheKey = `${meta.id}::${cleanText}`;
  if (audioClipCache.has(cacheKey)) {
    return audioClipCache.get(cacheKey);
  }

  const blob =
    meta.engine === 'kokoro'
      ? await synthesizeKokoroBlob(meta, cleanText)
      : await synthesizePiperBlob(meta, cleanText);

  cacheAudioBlob(cacheKey, blob);
  return blob;
}

/**
 * Pre-warm / pre-download a neural voice without playing audio.
 */
export async function preloadNeuralVoice(voiceId) {
  const meta = getNeuralVoiceMeta(voiceId);
  if (!meta) return false;
  if (meta.engine === 'kokoro') {
    await ensureKokoroEngine(meta.name);
  } else {
    await ensurePiperVoiceSession(meta);
  }
  return true;
}
