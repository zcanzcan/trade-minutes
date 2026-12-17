/**
 * Audio capture, file validation, 16kHz mono PCM decoding, and segment playback.
 */
(function (global) {
  'use strict';

  const TARGET_SAMPLE_RATE = 16000;
  const ALLOWED_EXTENSIONS = ['.mp3', '.wav', '.webm', '.ogg', '.m4a', '.aac', '.flac'];

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
    const total = Math.floor(seconds);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function formatTimestamp(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
    return formatDuration(seconds);
  }

  function isSupportedAudioFile(file) {
    if (!file) return false;
    const type = (file.type || '').toLowerCase();
    const name = (file.name || '').toLowerCase();
    if (type.startsWith('audio/')) return true;
    return ALLOWED_EXTENSIONS.some((ext) => name.endsWith(ext));
  }

  /**
   * Decode an audio Blob (WAV, MP3, WebM, etc.) into a 16kHz mono Float32Array for Whisper.
   */
  async function decodeToMono16k(blob) {
    if (!blob || blob.size === 0) {
      throw new Error('EMPTY_AUDIO');
    }
    const arrayBuffer = await blob.arrayBuffer();
    const AudioCtx = global.AudioContext || global.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('AUDIO_CONTEXT_UNSUPPORTED');
    }
    const ctx = new AudioCtx();
    let audioBuffer;
    try {
      audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch (err) {
      throw new Error('DECODE_FAILED');
    } finally {
      try {
        await ctx.close();
      } catch (_) {}
    }

    if (!audioBuffer || audioBuffer.duration < 0.1 || audioBuffer.length === 0) {
      throw new Error('EMPTY_AUDIO');
    }

    const targetLength = Math.max(1, Math.ceil(audioBuffer.duration * TARGET_SAMPLE_RATE));
    const offlineCtx = new OfflineAudioContext(1, targetLength, TARGET_SAMPLE_RATE);
    const source = offlineCtx.createBufferSource();

    // Mix down multi-channel input cleanly into mono before resampling
    if (audioBuffer.numberOfChannels > 1) {
      const monoBuf = offlineCtx.createBuffer(1, audioBuffer.length, audioBuffer.sampleRate);
      const outData = monoBuf.getChannelData(0);
      const channels = audioBuffer.numberOfChannels;
      for (let ch = 0; ch < channels; ch++) {
        const chData = audioBuffer.getChannelData(ch);
        for (let i = 0; i < chData.length; i++) {
          outData[i] += chData[i] / channels;
        }
      }
      source.buffer = monoBuf;
    } else {
      source.buffer = audioBuffer;
    }

    source.connect(offlineCtx.destination);
    source.start(0);
    const rendered = await offlineCtx.startRendering();
    const pcm = rendered.getChannelData(0);

    let peak = 0;
    for (let i = 0; i < pcm.length; i++) {
      const abs = Math.abs(pcm[i]);
      if (abs > peak) peak = abs;
    }
    if (peak < 0.003) {
      throw new Error('SILENT_AUDIO');
    }

    return {
      pcm,
      duration: audioBuffer.duration,
    };
  }

  function mapDecodeErrorToMessage(err) {
    const code = err && err.message ? err.message : '';
    if (code === 'EMPTY_AUDIO') {
      return '오디오 파일이 비어 있거나 재생 길이가 너무 짧습니다. 정상적인 녹음 파일(MP3, WAV)을 선택해 주세요.';
    }
    if (code === 'SILENT_AUDIO') {
      return '녹음된 소리가 없거나 너무 작아 음성을 인식할 수 없습니다. 마이크 입력이나 파일 볼륨을 확인한 뒤 다시 시도해 주세요.';
    }
    if (code === 'AUDIO_CONTEXT_UNSUPPORTED') {
      return '현재 브라우저에서 오디오 디코딩 기능을 지원하지 않습니다. 데스크톱 Chrome 최신 버전을 사용해 주세요.';
    }
    return '오디오 파일을 읽을 수 없습니다. 파일이 손상되었거나 지원하지 않는 형식입니다. MP3 또는 WAV 파일로 다시 시도해 주세요.';
  }

  function mapMicErrorToMessage(err) {
    const name = err && err.name ? err.name : '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      return '마이크 권한이 거부되었거나 차단되었습니다. 브라우저 주소창 왼쪽의 사이트 권한에서 마이크를 허용하거나, 아래 "파일 선택" 버튼으로 MP3·WAV 녹음 파일을 불러와 주세요.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return '연결된 마이크를 찾을 수 없습니다. 마이크를 연결하거나 "파일 선택"으로 MP3·WAV 녹음 파일을 불러와 주세요.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return '다른 프로그램이 마이크를 사용 중이어서 녹음을 시작할 수 없습니다. 다른 앱을 종료하거나 "파일 선택"으로 녹음 파일을 불러와 주세요.';
    }
    return '마이크 녹음을 시작할 수 없습니다. 권한 설정을 확인하거나 "파일 선택"으로 MP3·WAV 파일을 업로드해 주세요.';
  }

  /**
   * Create a microphone recorder controller.
   */
  function createRecorder({ onTick, onStop, onError }) {
    let mediaStream = null;
    let mediaRecorder = null;
    let chunks = [];
    let timerId = null;
    let startMs = 0;

    function cleanup() {
      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
      if (mediaStream) {
        mediaStream.getTracks().forEach((t) => t.stop());
        mediaStream = null;
      }
      mediaRecorder = null;
    }

    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
        const err = new Error('MIC_UNSUPPORTED');
        err.name = 'NotAllowedError';
        onError(mapMicErrorToMessage(err));
        return false;
      }

      try {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (err) {
        onError(mapMicErrorToMessage(err));
        return false;
      }

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      let mimeType = '';
      for (const t of preferredTypes) {
        if (MediaRecorder.isTypeSupported(t)) {
          mimeType = t;
          break;
        }
      }

      chunks = [];
      mediaRecorder = mimeType ? new MediaRecorder(mediaStream, { mimeType }) : new MediaRecorder(mediaStream);
      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      mediaRecorder.onerror = () => {
        cleanup();
        onError('녹음 중 오류가 발생했습니다. 다시 녹음하거나 "파일 선택"으로 녹음 파일을 불러와 주세요.');
      };
      mediaRecorder.onstop = () => {
        const finalType = mediaRecorder && mediaRecorder.mimeType ? mediaRecorder.mimeType : 'audio/webm';
        const blob = new Blob(chunks, { type: finalType });
        const elapsed = (Date.now() - startMs) / 1000;
        cleanup();
        onStop(blob, elapsed);
      };

      startMs = Date.now();
      onTick(0);
      timerId = setInterval(() => {
        onTick((Date.now() - startMs) / 1000);
      }, 250);

      mediaRecorder.start(250);
      return true;
    }

    function stop() {
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop();
      }
    }

    function cancel() {
      if (mediaRecorder) {
        mediaRecorder.onstop = null;
        if (mediaRecorder.state !== 'inactive') {
          try {
            mediaRecorder.stop();
          } catch (_) {}
        }
      }
      cleanup();
    }

    return { start, stop, cancel };
  }

  global.TradeAudio = {
    formatDuration,
    formatTimestamp,
    isSupportedAudioFile,
    decodeToMono16k,
    mapDecodeErrorToMessage,
    mapMicErrorToMessage,
    createRecorder,
  };
})(window);
