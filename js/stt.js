/**
 * Offline Korean Speech-to-Text engine powered by Whisper in a Blob Web Worker.
 * Zero external network calls: all model weights, tokenizer, and ORT WASM are loaded
 * from packaged local JS scripts into memory and transferred to the worker.
 */
(function (global) {
  'use strict';

  const MODEL_ID = 'Xenova/whisper-small';

  const WORKER_SCRIPT_BODY = `
    let assetMap = null;
    let transcriber = null;

    self.onmessage = async (ev) => {
      const msg = ev.data;
      try {
        if (msg.type === 'init') {
          assetMap = msg.assets;
          const { pipeline, env } = self.HFTransformers;
          env.allowRemoteModels = false;
          env.allowLocalModels = true;
          env.localModelPath = 'models/';
          env.useBrowserCache = false;
          env.useWasmCache = false;

          const wasmBytes = assetMap['ort/ort-wasm-simd-threaded.wasm'];
          const mjsBytes = assetMap['ort/ort-wasm-simd-threaded.mjs'];
          if (!wasmBytes || !mjsBytes) {
            throw new Error('WASM_ASSETS_MISSING');
          }
          const mjsText = new TextDecoder().decode(mjsBytes);
          delete assetMap['ort/ort-wasm-simd-threaded.wasm'];
          delete assetMap['ort/ort-wasm-simd-threaded.mjs'];

          const mjsBlobUrl = URL.createObjectURL(new Blob([mjsText], { type: 'application/javascript' }));
          const wasmBlobUrl = URL.createObjectURL(new Blob([wasmBytes], { type: 'application/wasm' }));

          env.backends.onnx.wasm.numThreads = 1;
          env.backends.onnx.wasm.proxy = false;
          env.backends.onnx.wasm.wasmBinary = wasmBytes.buffer;
          env.backends.onnx.wasm.wasmPaths = { mjs: mjsBlobUrl, wasm: wasmBlobUrl };

          env.fetch = async (urlOrPath) => {
            const s = String(urlOrPath);
            const clean = s
              .replace(/^blob:[^/]*\\//, '')
              .replace(/^file:\\/\\/.*\\/(models\\/)/, '$1')
              .replace(/^\\//, '');
            for (const key of [s, clean]) {
              if (assetMap && key in assetMap) {
                const bytes = assetMap[key];
                const ct = key.endsWith('.json') ? 'application/json' : 'application/octet-stream';
                return new Response(bytes, {
                  status: 200,
                  headers: {
                    'Content-Type': ct,
                    'Content-Length': String(bytes.byteLength),
                  },
                });
              }
            }
            throw new Error('OFFLINE_ASSET_NOT_FOUND:' + s);
          };

          transcriber = await pipeline('automatic-speech-recognition', '${MODEL_ID}', {
            dtype: 'q8',
            device: 'wasm',
            local_files_only: true,
          });
          // Model weights are now inside ORT InferenceSession; free raw byte map
          assetMap = null;
          self.postMessage({ type: 'ready' });
        } else if (msg.type === 'transcribe') {
          if (!transcriber) {
            throw new Error('MODEL_NOT_INITIALIZED');
          }
          const result = await transcriber(msg.audio, {
            language: 'korean',
            task: 'transcribe',
            return_timestamps: true,
            chunk_length_s: 30,
            stride_length_s: 5,
          });
          self.postMessage({ type: 'result', id: msg.id, result });
        }
      } catch (err) {
        self.postMessage({
          type: 'error',
          id: msg && msg.id,
          error: err && err.message ? err.message : String(err),
        });
      }
    };
  `;

  function b64ToUint8(b64) {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      arr[i] = bin.charCodeAt(i);
    }
    return arr;
  }

  function cleanWhisperText(text) {
    return String(text || '')
      .replace(/\uFFFD+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Split chunks that contain multiple sentences into sentence-level segments
   * with proportionally interpolated timestamps for precise audio playback.
   */
  function normalizeSegments(rawResult, totalDuration) {
    const rawChunks = Array.isArray(rawResult && rawResult.chunks) ? rawResult.chunks : [];
    const fallbackText = cleanWhisperText(rawResult && rawResult.text);

    const baseChunks =
      rawChunks.length > 0
        ? rawChunks
        : fallbackText
          ? [{ timestamp: [0, totalDuration || 0], text: fallbackText }]
          : [];

    const segments = [];
    for (const chunk of baseChunks) {
      const cleaned = cleanWhisperText(chunk && chunk.text);
      if (!cleaned) continue;

      const ts = Array.isArray(chunk.timestamp) ? chunk.timestamp : [0, totalDuration || 0];
      const start = Number.isFinite(ts[0]) ? Math.max(0, ts[0]) : 0;
      const end = Number.isFinite(ts[1]) && ts[1] >= start ? ts[1] : Math.max(start, totalDuration || start);

      // Split on Korean/standard sentence endings followed by whitespace
      const parts = cleaned
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (parts.length <= 1) {
        segments.push({ start, end, text: cleaned });
        continue;
      }

      const totalChars = parts.reduce((acc, p) => acc + p.length, 0) || 1;
      const span = Math.max(0, end - start);
      let cursor = start;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const partDur = i === parts.length - 1 ? Math.max(0, end - cursor) : (span * part.length) / totalChars;
        const partEnd = Math.min(end, cursor + partDur);
        segments.push({
          start: Number(cursor.toFixed(2)),
          end: Number(partEnd.toFixed(2)),
          text: part,
        });
        cursor = partEnd;
      }
    }

    return segments;
  }

  let worker = null;
  let readyPromise = null;
  let jobSeq = 0;
  let activeJob = null;

  function collectOfflineAssets() {
    if (!global.__TRANSFORMERS_IIFE_SRC__) {
      throw new Error('TRANSFORMERS_BUNDLE_MISSING');
    }
    if (!global.__OFFLINE_ASSETS__ || !global.__OFFLINE_CHUNKS__) {
      throw new Error('MODEL_ASSETS_MISSING');
    }

    const assets = {};
    const transferables = [];
    const enc = new TextEncoder();

    for (const [key, val] of Object.entries(global.__OFFLINE_ASSETS__)) {
      let bytes;
      if (key.endsWith('.b64')) {
        const realKey = key.slice(0, -4);
        bytes = b64ToUint8(val);
        assets[realKey] = bytes;
      } else {
        bytes = enc.encode(val);
        assets[key] = bytes;
      }
      transferables.push(bytes.buffer);
      delete global.__OFFLINE_ASSETS__[key];
    }

    for (const [key, parts] of Object.entries(global.__OFFLINE_CHUNKS__)) {
      const joined = parts.join('');
      delete global.__OFFLINE_CHUNKS__[key];
      const bytes = b64ToUint8(joined);
      assets[key] = bytes;
      transferables.push(bytes.buffer);
    }

    return { assets, transferables };
  }

  function ensureWorkerReady() {
    if (readyPromise) return readyPromise;

    readyPromise = new Promise((resolve, reject) => {
      try {
        const { assets, transferables } = collectOfflineAssets();
        const workerBlob = new Blob([global.__TRANSFORMERS_IIFE_SRC__, '\n', WORKER_SCRIPT_BODY], {
          type: 'application/javascript',
        });
        delete global.__TRANSFORMERS_IIFE_SRC__;

        const workerUrl = URL.createObjectURL(workerBlob);
        worker = new Worker(workerUrl);
        URL.revokeObjectURL(workerUrl);

        worker.onmessage = (ev) => {
          const d = ev.data;
          if (!d) return;
          if (d.type === 'ready') {
            resolve();
          } else if (d.type === 'result' && activeJob && d.id === activeJob.id) {
            const job = activeJob;
            activeJob = null;
            job.resolve(d.result);
          } else if (d.type === 'error') {
            if (activeJob && (!d.id || d.id === activeJob.id)) {
              const job = activeJob;
              activeJob = null;
              job.reject(new Error(d.error || 'STT_FAILED'));
            } else {
              reject(new Error(d.error || 'STT_INIT_FAILED'));
            }
          }
        };

        worker.onerror = (ev) => {
          const err = new Error(ev && ev.message ? ev.message : 'WORKER_CRASHED');
          if (activeJob) {
            const job = activeJob;
            activeJob = null;
            job.reject(err);
          }
          reject(err);
          worker = null;
          readyPromise = null;
        };

        worker.postMessage({ type: 'init', assets }, transferables);
      } catch (err) {
        readyPromise = null;
        reject(err);
      }
    });

    return readyPromise;
  }

  function mapSttErrorToMessage(err) {
    const msg = err && err.message ? err.message : '';
    if (msg.includes('TRANSFORMERS_BUNDLE_MISSING') || msg.includes('MODEL_ASSETS_MISSING') || msg.includes('WASM_ASSETS_MISSING')) {
      return '오프라인 음성 인식 모델 파일이 누락되었습니다. 배포 폴더의 vendor/ 및 models/ 폴더가 index.html과 함께 있는지 확인해 주세요.';
    }
    if (msg === 'EMPTY_TRANSCRIPT') {
      return '음성에서 한국어 발화를 인식하지 못했습니다. 무음이거나 잡음이 큰 녹음인지 확인한 뒤 다른 녹음으로 다시 시도해 주세요.';
    }
    return '음성 인식 처리 중 오류가 발생했습니다. 브라우저를 새로고침하거나 다른 오디오 파일(MP3·WAV)로 다시 시도해 주세요.';
  }

  /**
   * Run offline Korean speech recognition on 16kHz mono Float32Array PCM.
   * Accepts an optional onStage callback: ('preparing' | 'transcribing') => void.
   */
  async function transcribe(pcmFloat32, totalDuration, onStage) {
    if (activeJob) {
      throw new Error('TRANSCRIPTION_IN_PROGRESS');
    }
    if (typeof onStage === 'function') onStage('preparing');
    await ensureWorkerReady();

    if (typeof onStage === 'function') onStage('transcribing');
    const id = ++jobSeq;
    // Copy PCM so caller's buffer isn't detached unexpectedly
    const audioCopy = new Float32Array(pcmFloat32);

    const rawResult = await new Promise((resolve, reject) => {
      activeJob = { id, resolve, reject };
      worker.postMessage({ type: 'transcribe', id, audio: audioCopy }, [audioCopy.buffer]);
    });

    const segments = normalizeSegments(rawResult, totalDuration);
    if (segments.length === 0) {
      throw new Error('EMPTY_TRANSCRIPT');
    }
    const fullText = segments.map((s) => s.text).join(' ');
    return { text: fullText, segments };
  }

  global.TradeSTT = {
    transcribe,
    mapSttErrorToMessage,
  };
})(window);
