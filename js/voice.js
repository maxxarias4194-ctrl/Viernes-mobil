/* ============================================================
   VIERNES MOBIL — Motor de Voz: Gemini 3.8 Flash-Lite TTS Streaming
   - Streaming PCM en tiempo real (stream: true, audio/l16 24kHz)
   - Reproducción continua vía Web Audio API (arranque rápido ~0.5-1s)
   - Cola estrictamente secuencial (cero 429, nunca salta el inicio)
   - Sincronización labial real vía AnalyserNode
   - Micrófono Android (Web SpeechRecognition)
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  const GEMINI_STYLE_PROMPTS = {
    neutro: 'Elegant, warm, clear Latin American Spanish personal butler. Natural and concise.',
    argentino: 'Warm, clear, refined Argentine Rioplatense Spanish personal assistant. Natural and fluid.',
    espana: 'Sophisticated, crystal-clear Peninsular Spanish personal butler. Elegant and agile.'
  };

  let streamBuffer = '';
  let firstStreamChunkSent = false;
  let speakingPulseSeed = 0;
  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;
  let speechSessionId = 0;

  // Cola estrictamente secuencial de textos a sintetizar (máximo 1 petición TTS en vuelo)
  let textQueue = [];
  let queueWorkerRunning = false;
  const activeAbortControllers = new Set();

  // Web Audio API (streaming PCM continuo sin cortes + AnalyserNode real)
  let audioCtx = null;
  let analyser = null;
  let analyserData = null;
  let nextPlayTime = 0;
  const activeSources = new Set();
  const pcmMemoryCache = new Map(); // cache Float32Array para saludos / pruebas repetidas

  function ensureAudioContext() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) {
      audioCtx = new AC();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      analyserData = new Uint8Array(analyser.frequencyBinCount);
      analyser.connect(audioCtx.destination);
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function unlockAudio() {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      // Buffer silencioso de 1 sample para desbloquear audio en Chrome Android al primer toque
      const buf = ctx.createBuffer(1, 1, 24000);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    } catch (_) {}
  }

  function base64ToUint8Array(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function pcm16BytesToFloat32(bytes) {
    const sampleCount = Math.floor(bytes.byteLength / 2);
    const float32 = new Float32Array(sampleCount);
    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768;
    }
    return float32;
  }

  function scheduleFloat32Chunk(float32, sampleRate, mySessionId) {
    if (!float32 || !float32.length || mySessionId !== speechSessionId) return;
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const rate = state.voiceRate || 1.02;
    const audioBuf = ctx.createBuffer(1, float32.length, sampleRate);
    audioBuf.copyToChannel(float32, 0);

    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.playbackRate.value = rate;
    src.connect(analyser || ctx.destination);

    const now = ctx.currentTime;
    if (nextPlayTime < now + 0.025) {
      nextPlayTime = now + 0.035;
    }

    const startAt = nextPlayTime;
    nextPlayTime += audioBuf.duration / rate;

    activeSources.add(src);
    if (!state.isSpeaking) {
      state.isSpeaking = true;
      speakingPulseSeed = Math.random() * 10;
      notifyStatus();
    }

    src.onended = () => {
      activeSources.delete(src);
      if (mySessionId !== speechSessionId) return;
      if (activeSources.size === 0 && !queueWorkerRunning && textQueue.length === 0) {
        state.isSpeaking = false;
        notifyStatus();
      }
    };

    try {
      src.start(startAt);
    } catch (_) {
      activeSources.delete(src);
    }
  }

  function concatFloat32Arrays(arrays) {
    let total = 0;
    for (const a of arrays) total += a.length;
    const out = new Float32Array(total);
    let offset = 0;
    for (const a of arrays) {
      out.set(a, offset);
      offset += a.length;
    }
    return out;
  }

  async function playWavOrPcmFallback(b64, mimeType, mySessionId) {
    if (mySessionId !== speechSessionId) return;
    const bytes = base64ToUint8Array(b64);
    const isRiff = bytes.length > 44 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;

    if (isRiff) {
      const ctx = ensureAudioContext();
      if (!ctx) return;
      try {
        const decoded = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        if (mySessionId !== speechSessionId) return;
        const ch = decoded.getChannelData(0);
        scheduleFloat32Chunk(ch, decoded.sampleRate, mySessionId);
        return;
      } catch (_) {}
    }

    const rateMatch = String(mimeType || '').match(/rate=(\d+)/i);
    const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
    const pcmData = isRiff ? bytes.subarray(44) : bytes;
    scheduleFloat32Chunk(pcm16BytesToFloat32(pcmData), sampleRate, mySessionId);
  }

  async function streamSingleTtsRequest(text, mySessionId) {
    if (!state.apiKey || mySessionId !== speechSessionId) return;

    const voice = state.geminiVoice || 'Kore';
    const styleKey = state.geminiVoiceStyle || 'neutro';
    const stylePrompt = GEMINI_STYLE_PROMPTS[styleKey] || GEMINI_STYLE_PROMPTS.neutro;
    const cacheKey = `${voice}|${styleKey}|${text}`;

    // Reproducción instantánea si ya está en caché (ej. saludo o prueba)
    if (pcmMemoryCache.has(cacheKey)) {
      const cached = pcmMemoryCache.get(cacheKey);
      scheduleFloat32Chunk(cached.samples, cached.sampleRate, mySessionId);
      return;
    }

    const ctrl = new AbortController();
    activeAbortControllers.add(ctrl);

    const buildBody = (modelName, useStream) => JSON.stringify({
      model: modelName,
      input: [{
        type: 'user_input',
        content: [{
          type: 'text',
          text,
          annotations: [{
            type: 'speech_metadata',
            style: stylePrompt
          }]
        }]
      }],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [{ voice }]
      },
      ...(useStream ? { stream: true } : {})
    });

    const postInteractions = (modelName, useStream) =>
      fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': state.apiKey
        },
        body: buildBody(modelName, useStream),
        signal: ctrl.signal
      });

    try {
      let res = await postInteractions('gemini-3.8-flash-lite-tts', true);

      // Reintento breve si hay limitación transitoria (429/503) o fallback a flash-tts
      if (!res.ok && (res.status === 429 || res.status === 503)) {
        await new Promise((r) => setTimeout(r, 450));
        if (mySessionId !== speechSessionId) return;
        res = await postInteractions('gemini-3.8-flash-lite-tts', true);
      }
      if (!res.ok && (res.status === 404 || res.status === 503 || res.status === 429)) {
        res = await postInteractions('gemini-3.8-flash-tts', true);
      }
      if (!res.ok) {
        throw new Error(`Gemini TTS HTTP ${res.status}`);
      }

      const contentType = res.headers.get('content-type') || '';

      // Si el servidor devolvió JSON unario en vez de SSE, reproducirlo completo
      if (contentType.includes('application/json')) {
        const json = await res.json();
        const items = [];
        if (Array.isArray(json?.steps)) {
          for (const s of json.steps) if (Array.isArray(s?.content)) items.push(...s.content);
        }
        if (Array.isArray(json?.outputs)) items.push(...json.outputs);
        const audio = items.reverse().find((c) => c && c.type === 'audio' && c.data);
        if (audio) {
          await playWavOrPcmFallback(audio.data, audio.mime_type || audio.mimeType, mySessionId);
        }
        return;
      }

      // Lectura SSE en tiempo real: reproduce cada chunk PCM conforme llega!
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let sseBuffer = '';
      let leftoverByte = null;
      let sampleRate = 24000;
      const recordedChunks = [];

      const handleAudioBase64 = (b64, mime) => {
        if (mySessionId !== speechSessionId || !b64) return;
        if (mime) {
          const rm = String(mime).match(/rate=(\d+)/i);
          if (rm) sampleRate = parseInt(rm[1], 10);
        }

        let raw = base64ToUint8Array(b64);
        // Si el primer chunk viniera con cabecera RIFF WAV, saltar los 44 bytes
        if (recordedChunks.length === 0 && raw.length > 44 && raw[0] === 0x52 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x46) {
          raw = raw.subarray(44);
        }

        // Unir byte impar sobrante del paquete anterior (evita chasquidos PCM 16-bit)
        let bytes = raw;
        if (leftoverByte !== null) {
          const merged = new Uint8Array(raw.length + 1);
          merged[0] = leftoverByte;
          merged.set(raw, 1);
          bytes = merged;
          leftoverByte = null;
        }
        if (bytes.length % 2 === 1) {
          leftoverByte = bytes[bytes.length - 1];
          bytes = bytes.subarray(0, bytes.length - 1);
        }
        if (bytes.length < 2) return;

        const float32 = pcm16BytesToFloat32(bytes);
        recordedChunks.push(float32);
        scheduleFloat32Chunk(float32, sampleRate, mySessionId);
      };

      while (true) {
        const { done, value } = await reader.read();
        if (done || mySessionId !== speechSessionId) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split('\n');
        sseBuffer = lines.pop();

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          try {
            const ev = JSON.parse(payload);
            // 1. Primer paquete de audio puede llegar dentro de step.start (step.content[])
            if (ev?.event_type === 'step.start' && Array.isArray(ev?.step?.content)) {
              for (const item of ev.step.content) {
                if (item && item.type === 'audio' && item.data) {
                  handleAudioBase64(item.data, item.mime_type || item.mimeType);
                }
              }
            } else if (ev?.delta?.type === 'audio' && ev.delta.data) {
              // 2. Paquetes sucesivos llegan en step.delta / content.delta
              handleAudioBase64(ev.delta.data, ev.delta.mime_type || ev.delta.mimeType);
            } else if (ev?.event_type === 'step.stop' && recordedChunks.length === 0 && Array.isArray(ev?.step?.content)) {
              // 3. Respaldo si solo envió el audio completo al cierre
              for (const item of ev.step.content) {
                if (item && item.type === 'audio' && item.data) {
                  handleAudioBase64(item.data, item.mime_type || item.mimeType);
                }
              }
            }
          } catch (_) {}
        }
      }

      // Guardar en caché solo textos cortos (ej. saludos/frases) para ahorro de RAM
      if (mySessionId === speechSessionId && recordedChunks.length > 0 && text.length <= 160) {
        if (pcmMemoryCache.size > 16) {
          const firstKey = pcmMemoryCache.keys().next().value;
          pcmMemoryCache.delete(firstKey);
        }
        pcmMemoryCache.set(cacheKey, { samples: concatFloat32Arrays(recordedChunks), sampleRate });
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn('Error Gemini TTS streaming:', err.message);
      }
    } finally {
      activeAbortControllers.delete(ctrl);
    }
  }

  async function runSequentialQueue(mySessionId) {
    if (queueWorkerRunning || mySessionId !== speechSessionId) return;
    queueWorkerRunning = true;

    try {
      while (textQueue.length > 0 && mySessionId === speechSessionId) {
        const nextText = textQueue.shift();
        if (!nextText) continue;
        await streamSingleTtsRequest(nextText, mySessionId);
      }
    } finally {
      queueWorkerRunning = false;
      if (mySessionId === speechSessionId) {
        if (textQueue.length > 0) {
          runSequentialQueue(mySessionId);
        } else if (activeSources.size === 0) {
          state.isSpeaking = false;
          notifyStatus();
        }
      }
    }
  }

  function cleanTextForSpeech(raw) {
    return String(raw || '')
      .replace(/```[\s\S]*?```/g, ' bloque de código. ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/https?:\/\/\S+/g, ' enlace ')
      .replace(/[•▪►◆]/g, ' ')
      .replace(/[#_~>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function notifyStatus() {
    if (typeof onStatusChangeCallback === 'function') {
      onStatusChangeCallback();
    }
  }

  function enqueueSpeechText(text) {
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned || !state.apiKey) return;
    const mySession = speechSessionId;
    textQueue.push(cleaned);
    runSequentialQueue(mySession);
  }

  function speakText(text, interrupt = true) {
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey) return;
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;

    if (interrupt) {
      stopSpeaking();
    }
    enqueueSpeechText(cleaned);
  }

  // Durante el streaming de texto de Gemini:
  // Envía SOLO la primera oración completa en cuanto llega para arrancar a hablar en ~1s,
  // y acumula el resto para enviarlo en UNA única llamada streaming continua al terminar.
  // Resultado: arranque rápido, cero concurrencia/429 y NUNCA salta el comienzo.
  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey) return;
    streamBuffer += chunk;

    if (firstStreamChunkSent) return;

    const match = streamBuffer.match(/^([\s\S]{28,}?(?<!\b\d)[.!?…])(?:\s+|\n+|$)/);
    if (match) {
      const firstSentence = match[1].trim();
      streamBuffer = streamBuffer.slice(match[0].length);
      firstStreamChunkSent = true;
      enqueueSpeechText(firstSentence);
    } else if (streamBuffer.length >= 160) {
      const cutAt = streamBuffer.lastIndexOf(' ', 140);
      const idx = cutAt > 50 ? cutAt : 140;
      const firstPart = streamBuffer.slice(0, idx).trim();
      streamBuffer = streamBuffer.slice(idx).trimStart();
      firstStreamChunkSent = true;
      enqueueSpeechText(firstPart);
    }
  }

  function flushStreamingSpeech() {
    const rem = streamBuffer.trim();
    streamBuffer = '';
    firstStreamChunkSent = false;
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey || !rem) return;
    enqueueSpeechText(rem);
  }

  function stopSpeaking() {
    speechSessionId++;
    streamBuffer = '';
    firstStreamChunkSent = false;
    textQueue = [];

    activeAbortControllers.forEach((c) => {
      try { c.abort(); } catch (_) {}
    });
    activeAbortControllers.clear();

    activeSources.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
      } catch (_) {}
    });
    activeSources.clear();
    nextPlayTime = 0;

    state.isSpeaking = false;
    notifyStatus();
  }

  function getLiveVoiceEnergy(tSec) {
    if (!state.isSpeaking || state.isSuspended) return 0;

    if (analyser && analyserData && activeSources.size > 0) {
      analyser.getByteTimeDomainData(analyserData);
      let sum = 0;
      for (let i = 0; i < analyserData.length; i++) {
        const v = (analyserData[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / analyserData.length);
      return Math.min(1, rms * 3.8);
    }

    const t = tSec + speakingPulseSeed;
    const syl = Math.abs(Math.sin(t * 9.5)) * 0.55 + Math.abs(Math.sin(t * 15.2 + 1.3)) * 0.35;
    const pause = Math.sin(t * 2.1) > -0.65 ? 1 : 0.15;
    return Math.min(1, Math.max(0.08, syl * pause));
  }

  /* ------------------------------------------------------------
     RECONOCIMIENTO DE VOZ (MICRÓFONO ANDROID)
     ------------------------------------------------------------ */
  function startListening(onResult, onInterim) {
    if (!SpeechRec) {
      V.showToast('El micrófono por voz requiere Chrome en Android (HTTPS).');
      return false;
    }
    unlockAudio();
    stopSpeaking();
    if (state.isListening) {
      stopListening();
      return false;
    }

    try {
      recognition = new SpeechRec();
      recognition.lang = 'es-AR';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      onTranscriptCallback = onResult;

      recognition.onstart = () => {
        state.isListening = true;
        notifyStatus();
      };

      recognition.onresult = (event) => {
        let interim = '';
        let finalTxt = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          if (res.isFinal) finalTxt += res[0].transcript;
          else interim += res[0].transcript;
        }
        if (interim && typeof onInterim === 'function') onInterim(interim.trim());
        if (finalTxt.trim() && typeof onTranscriptCallback === 'function') {
          const cb = onTranscriptCallback;
          onTranscriptCallback = null;
          cb(finalTxt.trim());
        }
      };

      recognition.onerror = (ev) => {
        state.isListening = false;
        notifyStatus();
        if (ev.error === 'not-allowed') {
          V.showToast('Permiso de micrófono denegado. Habilítelo en Chrome.');
        } else if (ev.error !== 'no-speech' && ev.error !== 'aborted') {
          V.showToast(`Micrófono: ${ev.error}`);
        }
      };

      recognition.onend = () => {
        state.isListening = false;
        notifyStatus();
      };

      recognition.start();
      return true;
    } catch (_) {
      state.isListening = false;
      notifyStatus();
      V.showToast('No se pudo activar el micrófono.');
      return false;
    }
  }

  function stopListening() {
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
      recognition = null;
    }
    state.isListening = false;
    notifyStatus();
  }

  // Limpiar caché antigua de Piper si quedó en OPFS
  (async function cleanupOldPiperCache() {
    try {
      localStorage.removeItem('viernes_mobile_tts_engine');
      localStorage.removeItem('viernes_mobile_piper_voice');
      localStorage.removeItem('viernes_mobile_voice_name');
      if (navigator.storage && navigator.storage.getDirectory) {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry('piper', { recursive: true }).catch(() => {});
      }
    } catch (_) {}
  })();

  window.Viernes.voice = {
    unlockAudio,
    speakText,
    feedStreamingChunk,
    flushStreamingSpeech,
    stopSpeaking,
    getLiveVoiceEnergy,
    startListening,
    stopListening,
    setStatusListener(fn) { onStatusChangeCallback = fn; }
  };
})();
