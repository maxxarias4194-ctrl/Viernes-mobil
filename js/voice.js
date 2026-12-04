/* ============================================================
   VIERNES MOBIL — Motor de Voz: Gemini 3.8 Flash-Lite TTS (v10)
   - Reproducción WAV nativa por <audio> (inmune a suspensión de AudioContext)
   - Cola secuencial rápida (1.ª oración al instante + resto en 1 llamada)
   - Diagnóstico visible en tiempo real (modelo, latencia ms o error HTTP exacto)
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

  // Cola secuencial de textos -> WAV -> <audio>
  let textQueue = [];
  let audioQueue = [];
  let synthWorkerRunning = false;
  let playWorkerRunning = false;
  let currentAudioUrl = null;
  const wavMemoryCache = new Map();
  const activeAbortControllers = new Set();

  // Único elemento <audio> desbloqueado para Chrome Android
  const audioEl = new Audio();
  audioEl.preload = 'auto';
  audioEl.playsInline = true;

  let audioCtx = null;
  let analyser = null;
  let analyserData = null;
  let audioUnlocked = false;
  let lastDiagnostic = '';

  function setDiagnostic(msg, isError = false) {
    lastDiagnostic = msg;
    const diagEl = document.getElementById('voiceDiagText');
    if (diagEl) {
      diagEl.textContent = msg;
      diagEl.style.color = isError ? '#fda4af' : 'var(--theme-soft)';
    }
  }

  function unlockAudio() {
    if (!audioUnlocked) {
      audioUnlocked = true;
      try {
        const silentWav = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        audioEl.src = silentWav;
        const p = audioEl.play();
        if (p && p.catch) p.catch(() => {});
      } catch (_) {}
    }

    // AnalyserNode opcional (solo si AudioContext arranca bien; nunca bloquea <audio>)
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && !audioCtx) {
        audioCtx = new AC();
        const srcNode = audioCtx.createMediaElementSource(audioEl);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;
        analyserData = new Uint8Array(analyser.frequencyBinCount);
        srcNode.connect(analyser);
        analyser.connect(audioCtx.destination);
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
    } catch (_) {
      analyser = null;
    }
  }

  function base64ToUint8Array(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function wrapPcm16ToWav(pcmBytes, sampleRate = 24000, numChannels = 1) {
    const header = new ArrayBuffer(44);
    const view = new DataView(header);
    const writeStr = (off, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + pcmBytes.byteLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * 2, true);
    view.setUint16(32, numChannels * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, pcmBytes.byteLength, true);
    return new Blob([header, pcmBytes], { type: 'audio/wav' });
  }

  function audioBase64ToBlob(b64, mimeType = 'audio/wav') {
    const bytes = base64ToUint8Array(b64);
    const isRiff = bytes.length > 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    if (isRiff) return new Blob([bytes], { type: 'audio/wav' });
    if (/mpeg|mp3|ogg|webm|mp4/i.test(mimeType)) return new Blob([bytes], { type: mimeType });
    const rateMatch = String(mimeType).match(/rate=(\d+)/i);
    const rate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
    return wrapPcm16ToWav(bytes, rate, 1);
  }

  function extractAudioFromInteraction(json) {
    const items = [];
    if (Array.isArray(json?.steps)) {
      for (const step of json.steps) {
        if (Array.isArray(step?.content)) items.push(...step.content);
      }
    }
    if (Array.isArray(json?.outputs)) {
      items.push(...json.outputs);
    }
    const audioItems = items.filter((c) => c && c.type === 'audio' && c.data);
    if (audioItems.length > 0) {
      const last = audioItems[audioItems.length - 1];
      return { data: last.data, mimeType: last.mime_type || last.mimeType || 'audio/wav' };
    }
    const part = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (part) {
      return { data: part.inlineData.data, mimeType: part.inlineData.mimeType || 'audio/L16;rate=24000' };
    }
    return null;
  }

  async function synthesizeGeminiWav(text, mySessionId) {
    if (!state.apiKey || mySessionId !== speechSessionId) return null;

    const voice = state.geminiVoice || 'Kore';
    const styleKey = state.geminiVoiceStyle || 'neutro';
    const stylePrompt = GEMINI_STYLE_PROMPTS[styleKey] || GEMINI_STYLE_PROMPTS.neutro;
    const cacheKey = `${voice}|${styleKey}|${text}`;

    if (wavMemoryCache.has(cacheKey)) {
      setDiagnostic(`✓ Caché instantánea (${voice})`);
      return wavMemoryCache.get(cacheKey);
    }

    const ctrl = new AbortController();
    activeAbortControllers.add(ctrl);
    const t0 = performance.now();

    const callModel = async (modelName) => {
      return await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': state.apiKey
        },
        body: JSON.stringify({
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
          }
        }),
        signal: ctrl.signal
      });
    };

    const modelsToTry = ['gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview', 'gemini-3.8-flash-tts'];
    let lastErrText = '';

    try {
      let okRes = null;
      let usedModel = modelsToTry[0];

      for (const m of modelsToTry) {
        if (mySessionId !== speechSessionId) return null;
        setDiagnostic(`⏳ Generando voz con ${m}...`);
        const res = await callModel(m);
        if (res.ok) {
          okRes = res;
          usedModel = m;
          break;
        }
        let detail = res.statusText || '';
        try {
          const errJson = await res.json();
          detail = errJson?.error?.message || detail;
        } catch (_) {}
        lastErrText = `${m} → HTTP ${res.status}: ${detail.slice(0, 120)}`;
        // Si es error de llave/permiso (401/403), no reintentar otros modelos
        if (res.status === 401 || res.status === 403) break;
      }

      if (!okRes) {
        throw new Error(lastErrText || 'No se pudo sintetizar audio');
      }

      const json = await okRes.json();
      if (mySessionId !== speechSessionId) return null;

      const audioObj = extractAudioFromInteraction(json);
      if (!audioObj) {
        throw new Error(`Respuesta sin audio de ${usedModel}`);
      }

      const blob = audioBase64ToBlob(audioObj.data, audioObj.mimeType);
      const ms = Math.round(performance.now() - t0);
      setDiagnostic(`✓ ${usedModel} (${voice}) • ${(ms / 1000).toFixed(1)}s`);

      if (wavMemoryCache.size > 20) {
        const firstKey = wavMemoryCache.keys().next().value;
        wavMemoryCache.delete(firstKey);
      }
      wavMemoryCache.set(cacheKey, blob);
      return blob;
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Error Gemini TTS:', err);
        setDiagnostic(`✗ ${err.message}`, true);
        V.showToast(`Voz TTS: ${err.message.slice(0, 85)}`, 4500);
      }
      return null;
    } finally {
      activeAbortControllers.delete(ctrl);
    }
  }

  async function runSynthWorker(mySessionId) {
    if (synthWorkerRunning || mySessionId !== speechSessionId) return;
    synthWorkerRunning = true;

    try {
      while (textQueue.length > 0 && mySessionId === speechSessionId) {
        const nextText = textQueue.shift();
        if (!nextText) continue;
        const blob = await synthesizeGeminiWav(nextText, mySessionId);
        if (mySessionId !== speechSessionId) break;
        if (blob) {
          audioQueue.push(blob);
          runPlayWorker(mySessionId);
        }
      }
    } finally {
      synthWorkerRunning = false;
      if (mySessionId === speechSessionId) {
        if (textQueue.length > 0) {
          runSynthWorker(mySessionId);
        } else if (!playWorkerRunning && audioQueue.length === 0) {
          state.isSpeaking = false;
          notifyStatus();
        }
      }
    }
  }

  function runPlayWorker(mySessionId) {
    if (playWorkerRunning || mySessionId !== speechSessionId) return;
    if (audioQueue.length === 0) {
      if (!synthWorkerRunning && textQueue.length === 0) {
        state.isSpeaking = false;
        notifyStatus();
      }
      return;
    }

    const blob = audioQueue.shift();
    if (!blob) {
      runPlayWorker(mySessionId);
      return;
    }

    playWorkerRunning = true;
    state.isSpeaking = true;
    speakingPulseSeed = Math.random() * 10;
    notifyStatus();

    if (currentAudioUrl) {
      URL.revokeObjectURL(currentAudioUrl);
      currentAudioUrl = null;
    }

    currentAudioUrl = URL.createObjectURL(blob);
    audioEl.src = currentAudioUrl;
    audioEl.playbackRate = state.voiceRate || 1.02;

    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }

    const onDone = () => {
      audioEl.onended = null;
      audioEl.onerror = null;
      playWorkerRunning = false;
      if (currentAudioUrl) {
        URL.revokeObjectURL(currentAudioUrl);
        currentAudioUrl = null;
      }
      if (mySessionId !== speechSessionId) return;
      if (audioQueue.length > 0) {
        runPlayWorker(mySessionId);
      } else if (!synthWorkerRunning && textQueue.length === 0) {
        state.isSpeaking = false;
        notifyStatus();
      }
    };

    audioEl.onended = onDone;
    audioEl.onerror = onDone;

    const p = audioEl.play();
    if (p && p.catch) {
      p.catch((err) => {
        setDiagnostic(`✗ Audio bloqueado por navegador: ${err.message}`, true);
        onDone();
      });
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
    runSynthWorker(mySession);
  }

  function speakText(text, interrupt = true) {
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey) return;
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;
    if (interrupt) stopSpeaking();
    enqueueSpeechText(cleaned);
  }

  // Envía la primera oración completa en cuanto llega para iniciar rápido,
  // y el resto como un solo bloque secuencial al terminar el streaming.
  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey) return;
    streamBuffer += chunk;
    if (firstStreamChunkSent) return;

    const match = streamBuffer.match(/^([\s\S]{24,}?(?<!\b\d)[.!?…])(?:\s+|\n+|$)/);
    if (match) {
      const firstSentence = match[1].trim();
      streamBuffer = streamBuffer.slice(match[0].length);
      firstStreamChunkSent = true;
      enqueueSpeechText(firstSentence);
    } else if (streamBuffer.length >= 140) {
      const cutAt = streamBuffer.lastIndexOf(' ', 125);
      const idx = cutAt > 45 ? cutAt : 125;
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
    audioQueue = [];
    playWorkerRunning = false;

    activeAbortControllers.forEach((c) => {
      try { c.abort(); } catch (_) {}
    });
    activeAbortControllers.clear();

    try {
      audioEl.pause();
      audioEl.currentTime = 0;
      audioEl.onended = null;
      audioEl.onerror = null;
    } catch (_) {}
    if (currentAudioUrl) {
      URL.revokeObjectURL(currentAudioUrl);
      currentAudioUrl = null;
    }

    state.isSpeaking = false;
    notifyStatus();
  }

  function getLiveVoiceEnergy(tSec) {
    if (!state.isSpeaking || state.isSuspended) return 0;

    if (playWorkerRunning && analyser && analyserData && !audioEl.paused) {
      analyser.getByteTimeDomainData(analyserData);
      let sum = 0;
      for (let i = 0; i < analyserData.length; i++) {
        const v = (analyserData[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / analyserData.length);
      if (rms > 0.005) return Math.min(1, rms * 3.8);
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

  window.Viernes.voice = {
    unlockAudio,
    speakText,
    feedStreamingChunk,
    flushStreamingSpeech,
    stopSpeaking,
    getLiveVoiceEnergy,
    startListening,
    stopListening,
    get lastDiagnostic() { return lastDiagnostic; },
    setStatusListener(fn) { onStatusChangeCallback = fn; }
  };
})();
