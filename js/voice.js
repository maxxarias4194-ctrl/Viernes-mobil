/* ============================================================
   VIERNES MOBIL — Motor de Voz Coordinado v11
   - Principal: Gemini 3.8 Flash-Lite TTS (MP3 ligero + cola ordenada
     disparada desde las primeras palabras del streaming)
   - Contingencia automática transparente (como en v6): si Gemini TTS
     tarda > 2.6s, alcanza cuota (429) o falla red, conmuta al instante
     a voz local fluida del sistema (anti-GC) sin dejar nunca en silencio.
   - Micrófono Android (Web SpeechRecognition)
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const synth = window.speechSynthesis || null;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  const GEMINI_STYLE_PROMPTS = {
    neutro: 'Elegant, warm, clear Latin American Spanish personal butler. Natural and concise.',
    argentino: 'Warm, clear, refined Argentine Rioplatense Spanish personal assistant. Natural and fluid.',
    espana: 'Sophisticated, crystal-clear Peninsular Spanish personal butler. Elegant and agile.'
  };

  let streamBuffer = '';
  let streamedBlocksCount = 0;
  let speakingPulseSeed = 0;
  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;
  let speechSessionId = 0;

  // Memoria de rendimiento de Gemini TTS (evita repetir timeouts o modelos caídos)
  let preferredTtsModel = 'gemini-3.8-flash-lite-tts';
  let preferMp3Format = true;
  let geminiCooldownUntil = 0; // timestamp ms si Gemini TTS devolvió 429/403/timeout repetido
  let lastDiagnostic = '';

  // Cola ordenada de promesas de audio (máximo 2 en vuelo -> 0 pausas entre frases, 0 429)
  let audioPromiseQueue = [];
  let playWorkerRunning = false;
  let currentAudioUrl = null;
  const audioMemoryCache = new Map();
  const activeAbortControllers = new Set();

  // Único elemento <audio> desbloqueado para Chrome Android
  const audioEl = new Audio();
  audioEl.preload = 'auto';
  audioEl.playsInline = true;

  let audioCtx = null;
  let analyser = null;
  let analyserData = null;
  let audioUnlocked = false;

  // Respaldo instantáneo del sistema (Web Speech anti-GC, solo voces locales fluidas)
  let systemVoices = [];
  const activeUtterances = new Set();
  let systemWatchdog = null;

  function setDiagnostic(msg, isWarn = false) {
    lastDiagnostic = msg;
    const diagEl = document.getElementById('voiceDiagText');
    if (diagEl) {
      diagEl.textContent = msg;
      diagEl.style.color = isWarn ? '#fde68a' : 'var(--theme-soft)';
    }
  }

  function loadSystemVoices() {
    if (!synth) return [];
    const all = synth.getVoices() || [];
    const es = all.filter((v) => /^es/i.test(v.lang));
    systemVoices = (es.length > 0 ? es : all).slice().sort((a, b) => {
      if (a.localService !== b.localService) return a.localService ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return systemVoices;
  }

  function pickBestSystemVoice() {
    if (!systemVoices.length) loadSystemVoices();
    if (!systemVoices.length) return null;
    const localEs = systemVoices.filter((v) => v.localService && /^es/i.test(v.lang));
    const pool = localEs.length > 0 ? localEs : systemVoices;
    const pats = [/es[-_]ar/i, /es[-_]es/i, /es[-_]mx/i, /es[-_]us/i, /helena|sabina|elena|monica|paulina|dalia|ximena|google/i];
    for (const p of pats) {
      const m = pool.find((v) => p.test(v.lang) || p.test(v.name));
      if (m) return m;
    }
    return pool[0];
  }

  function speakSystemInstant(text, mySessionId) {
    if (!synth || !state.voiceEnabled || state.isSuspended || mySessionId !== speechSessionId) return;
    const clean = String(text || '').trim();
    if (!clean) return;

    try {
      const utt = new SpeechSynthesisUtterance(clean);
      const voice = pickBestSystemVoice();
      if (voice) {
        utt.voice = voice;
        utt.lang = voice.lang;
      } else {
        utt.lang = 'es-AR';
      }
      utt.rate = state.voiceRate || 1.02;
      utt.pitch = 1.0;

      // Retención anti-GC en Chrome Android
      activeUtterances.add(utt);

      utt.onstart = () => {
        if (mySessionId !== speechSessionId) return;
        state.isSpeaking = true;
        speakingPulseSeed = Math.random() * 10;
        notifyStatus();
      };

      const finish = () => {
        activeUtterances.delete(utt);
        if (mySessionId !== speechSessionId) return;
        if (activeUtterances.size === 0 && !playWorkerRunning && audioPromiseQueue.length === 0 && !synth.speaking && !synth.pending) {
          state.isSpeaking = false;
          clearSystemWatchdog();
          notifyStatus();
        }
      };
      utt.onend = finish;
      utt.onerror = finish;

      state.isSpeaking = true;
      notifyStatus();
      startSystemWatchdog();
      synth.speak(utt);
    } catch (_) {}
  }

  function clearSystemWatchdog() {
    if (systemWatchdog) {
      clearInterval(systemWatchdog);
      systemWatchdog = null;
    }
  }

  function startSystemWatchdog() {
    clearSystemWatchdog();
    systemWatchdog = setInterval(() => {
      if (!synth) return;
      if (synth.paused && state.isSpeaking) {
        try { synth.resume(); } catch (_) {}
      }
      if (!synth.speaking && !synth.pending && activeUtterances.size === 0 && !playWorkerRunning) {
        state.isSpeaking = false;
        clearSystemWatchdog();
        notifyStatus();
      }
    }, 800);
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

  function audioBase64ToBlob(b64, mimeType = 'audio/mpeg') {
    const bytes = base64ToUint8Array(b64);
    const isRiff = bytes.length > 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    if (isRiff) return new Blob([bytes], { type: 'audio/wav' });
    if (/mpeg|mp3|ogg|opus|webm|mp4/i.test(mimeType)) return new Blob([bytes], { type: mimeType });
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
    if (Array.isArray(json?.outputs)) items.push(...json.outputs);
    const audioItems = items.filter((c) => c && c.type === 'audio' && c.data);
    if (audioItems.length > 0) {
      const last = audioItems[audioItems.length - 1];
      return { data: last.data, mimeType: last.mime_type || last.mimeType || 'audio/wav' };
    }
    return null;
  }

  async function fetchGeminiAudioFast(text, mySessionId, isFirstChunk = false) {
    if (!state.apiKey || mySessionId !== speechSessionId) return null;
    if (Date.now() < geminiCooldownUntil) return null;

    const voice = state.geminiVoice || 'Kore';
    const styleKey = state.geminiVoiceStyle || 'neutro';
    const stylePrompt = GEMINI_STYLE_PROMPTS[styleKey] || GEMINI_STYLE_PROMPTS.neutro;
    const cacheKey = `${voice}|${styleKey}|${text}`;

    if (audioMemoryCache.has(cacheKey)) {
      setDiagnostic(`✓ Caché instantánea (${voice})`);
      return audioMemoryCache.get(cacheKey);
    }

    const ctrl = new AbortController();
    activeAbortControllers.add(ctrl);
    // Timeout estricto: el 1.er bloque nunca espera más de 2.8s para mantener coordinación con el texto
    const timeoutMs = isFirstChunk ? 2800 : 4800;
    const tid = setTimeout(() => ctrl.abort(), timeoutMs);
    const t0 = performance.now();

    const postOnce = async (modelName, useMp3) => {
      const responseFormat = useMp3
        ? { type: 'audio', mime_type: 'audio/mpeg', bit_rate: 64000 }
        : { type: 'audio' };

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
          response_format: responseFormat,
          generation_config: {
            speech_config: [{ voice }]
          }
        }),
        signal: ctrl.signal
      });
    };

    try {
      let model = preferredTtsModel;
      let res = await postOnce(model, preferMp3Format);

      // Si MP3 devolvió 400, reintentar WAV estándar y recordarlo
      if (!res.ok && res.status === 400 && preferMp3Format) {
        preferMp3Format = false;
        res = await postOnce(model, false);
      }

      // Si 404 en flash-lite-tts, cambiar a flash-tts y recordarlo
      if (!res.ok && res.status === 404 && model !== 'gemini-3.8-flash-tts') {
        model = 'gemini-3.8-flash-tts';
        res = await postOnce(model, preferMp3Format);
        if (res.ok) preferredTtsModel = model;
      }

      if (!res.ok) {
        let detail = res.statusText || '';
        try {
          const ej = await res.json();
          detail = ej?.error?.message || detail;
        } catch (_) {}
        // Enfriamiento de 60s si hay 429/403/404 para no volver a demorar las siguientes frases
        if (res.status === 429 || res.status === 403 || res.status === 404) {
          geminiCooldownUntil = Date.now() + 60000;
        }
        setDiagnostic(`⚡ Respaldo instantáneo (Gemini HTTP ${res.status}: ${detail.slice(0, 60)})`, true);
        return null;
      }

      const json = await res.json();
      if (mySessionId !== speechSessionId) return null;

      const audioObj = extractAudioFromInteraction(json);
      if (!audioObj) {
        setDiagnostic('⚡ Respaldo instantáneo (respuesta sin audio)', true);
        return null;
      }

      const blob = audioBase64ToBlob(audioObj.data, audioObj.mimeType);
      const ms = Math.round(performance.now() - t0);
      setDiagnostic(`✓ ${model} (${voice}) • ${(ms / 1000).toFixed(1)}s`);

      if (audioMemoryCache.size > 24) {
        const firstKey = audioMemoryCache.keys().next().value;
        audioMemoryCache.delete(firstKey);
      }
      audioMemoryCache.set(cacheKey, blob);
      return blob;
    } catch (err) {
      if (err.name === 'AbortError' && mySessionId === speechSessionId) {
        // Excedió el límite de 2.8s -> respaldo instantáneo inmediato para no atrasar la voz
        setDiagnostic('⚡ Gemini TTS tardó >2.8s; respaldo instantáneo activado', true);
      }
      return null;
    } finally {
      clearTimeout(tid);
      activeAbortControllers.delete(ctrl);
    }
  }

  async function pumpAudioPlayback(mySessionId) {
    if (playWorkerRunning || mySessionId !== speechSessionId) return;
    playWorkerRunning = true;

    try {
      while (audioPromiseQueue.length > 0 && mySessionId === speechSessionId) {
        const item = audioPromiseQueue.shift();
        if (!item) continue;

        const blob = await item.promise;
        if (mySessionId !== speechSessionId) break;

        if (!blob) {
          // Respaldo transparente e instantáneo (exactamente como en v6)
          if (item.text) {
            speakSystemInstant(item.text, mySessionId);
          }
          continue;
        }

        await playSingleAudioBlob(blob, mySessionId);
      }
    } finally {
      playWorkerRunning = false;
      if (mySessionId === speechSessionId) {
        if (audioPromiseQueue.length > 0) {
          pumpAudioPlayback(mySessionId);
        } else if (activeUtterances.size === 0 && (!synth || (!synth.speaking && !synth.pending))) {
          state.isSpeaking = false;
          notifyStatus();
        }
      }
    }
  }

  function playSingleAudioBlob(blob, mySessionId) {
    return new Promise((resolve) => {
      if (mySessionId !== speechSessionId) {
        resolve();
        return;
      }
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

      state.isSpeaking = true;
      speakingPulseSeed = Math.random() * 10;
      notifyStatus();

      const cleanup = () => {
        audioEl.onended = null;
        audioEl.onerror = null;
        if (currentAudioUrl) {
          URL.revokeObjectURL(currentAudioUrl);
          currentAudioUrl = null;
        }
        resolve();
      };

      audioEl.onended = cleanup;
      audioEl.onerror = cleanup;

      const p = audioEl.play();
      if (p && p.catch) {
        p.catch(() => cleanup());
      }
    });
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

  function splitBlocks(text, maxLen = 240) {
    if (!text) return [];
    if (text.length <= maxLen) return [text];
    const blocks = [];
    let rem = text.trim();
    while (rem.length > maxLen) {
      const slice = rem.slice(0, maxLen);
      let cut = -1;
      const matches = [...slice.matchAll(/(?<!\b\d)([.!?…])(?=\s|$)/g)];
      if (matches.length > 0 && matches[matches.length - 1].index >= 35) {
        cut = matches[matches.length - 1].index + 1;
      }
      if (cut === -1) {
        const cIdx = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(', '), slice.lastIndexOf(': '));
        if (cIdx >= 50) cut = cIdx + 1;
      }
      if (cut === -1) {
        const sp = slice.lastIndexOf(' ');
        cut = sp > 25 ? sp : maxLen;
      }
      const part = rem.slice(0, cut).trim();
      if (part) blocks.push(part);
      rem = rem.slice(cut).trim();
    }
    if (rem) blocks.push(rem);
    return blocks;
  }

  function notifyStatus() {
    if (typeof onStatusChangeCallback === 'function') {
      onStatusChangeCallback();
    }
  }

  function dispatchSpeechBlock(text, isFirst = false) {
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;
    const mySession = speechSessionId;

    // Si estamos sin llave o en cooldown de Gemini TTS, hablar instantáneamente en 0ms
    if (!state.apiKey || Date.now() < geminiCooldownUntil) {
      if (audioPromiseQueue.length === 0 && !playWorkerRunning) {
        speakSystemInstant(cleaned, mySession);
        return;
      }
    }

    const promise = fetchGeminiAudioFast(cleaned, mySession, isFirst);
    audioPromiseQueue.push({ promise, text: cleaned });
    pumpAudioPlayback(mySession);
  }

  function speakText(text, interrupt = true) {
    if (!state.voiceEnabled || state.isSuspended) return;
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;

    if (interrupt) stopSpeaking();
    // Si el usuario tocó "Probar voz", limpiar cooldown para volver a intentar Gemini TTS
    geminiCooldownUntil = 0;

    const blocks = splitBlocks(cleaned, 240);
    blocks.forEach((b, idx) => dispatchSpeechBlock(b, idx === 0));
  }

  // Coordinación rápida con el streaming de texto:
  // - Bloque 1: dispara en cuanto llega la primera frase o coma (>= 22 chars) -> mínima latencia!
  // - Bloques siguientes: agrupa oraciones (~140-220 chars) para fluidez sin microcortes ni 429
  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended) return;
    streamBuffer += chunk;

    if (streamedBlocksCount === 0) {
      // Primer tramo ultra rápido para coordinar con el texto apenas arranca a redactar
      if (streamBuffer.length < 22) return;
      const m = streamBuffer.match(/^([\s\S]{18,}?(?<!\b\d)[.!?,;:\n])(?:\s+|$)/);
      if (m) {
        const first = m[1].trim();
        streamBuffer = streamBuffer.slice(m[0].length);
        streamedBlocksCount++;
        dispatchSpeechBlock(first, true);
        return;
      }
      if (streamBuffer.length >= 90) {
        const sp = streamBuffer.lastIndexOf(' ', 82);
        const idx = sp > 35 ? sp : 82;
        const first = streamBuffer.slice(0, idx).trim();
        streamBuffer = streamBuffer.slice(idx).trimStart();
        streamedBlocksCount++;
        dispatchSpeechBlock(first, true);
      }
      return;
    }

    // Bloques posteriores más largos (fluidez continua + pocas llamadas API)
    if (streamBuffer.length < 130) return;
    const m = streamBuffer.match(/^([\s\S]{110,}?(?<!\b\d)[.!?…\n])(?:\s+|$)/);
    if (m) {
      const part = m[1].trim();
      streamBuffer = streamBuffer.slice(m[0].length);
      streamedBlocksCount++;
      dispatchSpeechBlock(part, false);
    } else if (streamBuffer.length >= 230) {
      const sp = streamBuffer.lastIndexOf(' ', 215);
      const idx = sp > 80 ? sp : 215;
      const part = streamBuffer.slice(0, idx).trim();
      streamBuffer = streamBuffer.slice(idx).trimStart();
      streamedBlocksCount++;
      dispatchSpeechBlock(part, false);
    }
  }

  function flushStreamingSpeech() {
    const rem = streamBuffer.trim();
    const wasFirst = streamedBlocksCount === 0;
    streamBuffer = '';
    streamedBlocksCount = 0;
    if (!state.voiceEnabled || state.isSuspended || !rem) return;
    splitBlocks(rem, 240).forEach((b, idx) => dispatchSpeechBlock(b, wasFirst && idx === 0));
  }

  function stopSpeaking() {
    speechSessionId++;
    streamBuffer = '';
    streamedBlocksCount = 0;
    clearSystemWatchdog();

    activeAbortControllers.forEach((c) => {
      try { c.abort(); } catch (_) {}
    });
    activeAbortControllers.clear();

    audioPromiseQueue = [];
    playWorkerRunning = false;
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

    activeUtterances.clear();
    if (synth) {
      try { synth.cancel(); } catch (_) {}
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

  if (synth) {
    loadSystemVoices();
    if (typeof synth.onvoiceschanged !== 'undefined') {
      synth.onvoiceschanged = loadSystemVoices;
    }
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
