/* ============================================================
   VIERNES MOBIL — Motor de Voz Dual para Android
   1) Piper Neuronal 100% Local Offline (WASM + ONNX + OPFS)
      - Reproducción WAV continua en <audio> (cero cortes)
      - Cola pipelined (sintetiza la siguiente oración mientras suena la actual)
      - Amplitud real vía Web Audio AnalyserNode para sincronía labial
   2) Web Speech API (respaldo instantáneo 0 MB)
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const synth = window.speechSynthesis || null;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  const PIPER_CDN = 'https://cdn.jsdelivr.net/npm/@mintplex-labs/piper-tts-web@1.0.5/+esm';
  const PIPER_WASM_PATHS = {
    onnxWasm: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0/dist/',
    piperData: 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data',
    piperWasm: 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm'
  };

  // Estado compartido
  let voices = [];
  let streamBuffer = '';
  let speakingPulseSeed = 0;
  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;
  let speechSessionId = 0;

  // --- Motor 1: Piper Local Neuronal (WASM + OPFS + Audio WAV) ---
  let piperModule = null;
  let piperSession = null;
  let piperLoadedVoiceId = null;
  let piperStoredIds = new Set();
  let piperHintShown = false;
  let piperSynthRunning = false;
  let piperPlayRunning = false;
  let piperTextQueue = [];
  let piperAudioQueue = [];
  let currentAudioUrl = null;
  const wavMemoryCache = new Map(); // cache rápido de frases recientes (ej. saludo)

  // Único elemento <audio> desbloqueado para Android Chrome
  const audioEl = new Audio();
  audioEl.preload = 'auto';
  audioEl.playsInline = true;

  let audioCtx = null;
  let analyser = null;
  let analyserData = null;
  let audioUnlocked = false;

  // --- Motor 2: Web Speech API (respaldo) ---
  const activeUtterances = new Set();
  let systemPendingQueue = [];
  let startDelayTimer = null;
  let speakingWatchdog = null;

  function unlockAudio() {
    if (audioUnlocked) {
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return;
    }
    audioUnlocked = true;

    try {
      // WAV silencioso de 1 muestra para desbloquear audioEl en Android Chrome
      const silentWav = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
      audioEl.src = silentWav;
      const p = audioEl.play();
      if (p && p.catch) p.catch(() => {});
    } catch (_) {}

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

  async function ensurePiperModule() {
    if (piperModule) return piperModule;
    piperModule = await import(PIPER_CDN);
    return piperModule;
  }

  async function refreshStoredPiperVoices() {
    try {
      if (!navigator.storage || !navigator.storage.getDirectory) {
        piperStoredIds = new Set();
        return [];
      }
      const tts = await ensurePiperModule();
      const list = await tts.stored();
      piperStoredIds = new Set(Array.isArray(list) ? list : []);
      return Array.from(piperStoredIds);
    } catch (_) {
      return Array.from(piperStoredIds);
    }
  }

  function isPiperVoiceInstalled(voiceId = state.piperVoiceId) {
    return piperStoredIds.has(voiceId);
  }

  async function ensurePiperSession(voiceId = state.piperVoiceId, onProgress = null) {
    const tts = await ensurePiperModule();
    if (piperSession && piperLoadedVoiceId === voiceId) {
      return piperSession;
    }
    // Resetear singleton interno de piper-tts-web@1.0.5 al cambiar de modelo
    if (tts.TtsSession) {
      tts.TtsSession._instance = null;
    }
    piperSession = await tts.TtsSession.create({
      voiceId,
      wasmPaths: PIPER_WASM_PATHS,
      progress: onProgress || undefined
    });
    piperLoadedVoiceId = voiceId;
    piperStoredIds.add(voiceId);
    return piperSession;
  }

  async function downloadPiperVoice(voiceId = state.piperVoiceId, onProgress = null) {
    if (!navigator.storage || !navigator.storage.getDirectory) {
      throw new Error('La voz local offline requiere HTTPS (GitHub Pages) en Chrome Android.');
    }
    const tts = await ensurePiperModule();
    await tts.download(voiceId, (p) => {
      if (typeof onProgress === 'function' && p && p.total > 0) {
        const pct = Math.min(100, Math.round((p.loaded / p.total) * 100));
        onProgress(pct, p.loaded, p.total);
      }
    });
    piperStoredIds.add(voiceId);
    // Pre-cargar sesión ONNX en RAM para que la primera respuesta sea instantánea
    await ensurePiperSession(voiceId);
    return true;
  }

  async function removePiperVoice(voiceId = state.piperVoiceId) {
    const tts = await ensurePiperModule();
    await tts.remove(voiceId);
    piperStoredIds.delete(voiceId);
    if (piperLoadedVoiceId === voiceId) {
      piperSession = null;
      piperLoadedVoiceId = null;
      if (tts.TtsSession) tts.TtsSession._instance = null;
    }
    wavMemoryCache.clear();
  }

  function shouldUsePiper() {
    return state.ttsEngine === 'piper' && isPiperVoiceInstalled(state.piperVoiceId);
  }

  /* ------------------------------------------------------------
     COLA PIPELINED PIPER (Sintetiza WAV #2 mientras suena WAV #1)
     ------------------------------------------------------------ */
  async function pumpPiperSynthesis(mySessionId) {
    if (piperSynthRunning) return;
    piperSynthRunning = true;

    try {
      while (piperTextQueue.length > 0 && mySessionId === speechSessionId) {
        const text = piperTextQueue.shift();
        if (!text) continue;

        const cacheKey = `${state.piperVoiceId}|${text}`;
        let wavBlob = wavMemoryCache.get(cacheKey);

        if (!wavBlob) {
          const session = await ensurePiperSession(state.piperVoiceId);
          if (mySessionId !== speechSessionId) break;
          wavBlob = await session.predict(text);
          if (mySessionId !== speechSessionId) break;
          if (wavMemoryCache.size > 24) {
            const firstKey = wavMemoryCache.keys().next().value;
            wavMemoryCache.delete(firstKey);
          }
          wavMemoryCache.set(cacheKey, wavBlob);
        }

        if (mySessionId !== speechSessionId) break;
        piperAudioQueue.push(wavBlob);
        pumpPiperPlayback(mySessionId);
      }
    } catch (err) {
      console.warn('Error en síntesis Piper local:', err);
      if (mySessionId === speechSessionId && !piperPlayRunning && piperAudioQueue.length === 0) {
        state.isSpeaking = false;
        notifyStatus();
      }
    } finally {
      piperSynthRunning = false;
      if (piperTextQueue.length > 0 && mySessionId === speechSessionId) {
        pumpPiperSynthesis(mySessionId);
      }
    }
  }

  function pumpPiperPlayback(mySessionId) {
    if (piperPlayRunning || mySessionId !== speechSessionId) return;
    if (piperAudioQueue.length === 0) {
      if (!piperSynthRunning && piperTextQueue.length === 0) {
        state.isSpeaking = false;
        notifyStatus();
      }
      return;
    }

    const blob = piperAudioQueue.shift();
    if (!blob) {
      pumpPiperPlayback(mySessionId);
      return;
    }

    piperPlayRunning = true;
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
      piperPlayRunning = false;
      if (currentAudioUrl) {
        URL.revokeObjectURL(currentAudioUrl);
        currentAudioUrl = null;
      }
      if (mySessionId !== speechSessionId) return;
      if (piperAudioQueue.length > 0) {
        pumpPiperPlayback(mySessionId);
      } else if (!piperSynthRunning && piperTextQueue.length === 0) {
        state.isSpeaking = false;
        notifyStatus();
      }
    };

    audioEl.onended = onDone;
    audioEl.onerror = onDone;

    const playPromise = audioEl.play();
    if (playPromise && playPromise.catch) {
      playPromise.catch((err) => {
        console.warn('Audio play bloqueado:', err);
        onDone();
      });
    }
  }

  /* ------------------------------------------------------------
     MOTOR 2: WEB SPEECH API (RESPALDO DEL SISTEMA)
     ------------------------------------------------------------ */
  function loadVoices() {
    if (!synth) return [];
    const all = synth.getVoices() || [];
    const es = all.filter((v) => /^es/i.test(v.lang));
    voices = (es.length > 0 ? es : all).slice().sort((a, b) => {
      if (a.localService !== b.localService) return a.localService ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    populateVoiceSelect();
    return voices;
  }

  function pickBestSpanishVoice() {
    if (!voices.length) loadVoices();
    if (!voices.length) return null;

    if (state.voiceName) {
      const exact = voices.find((v) => v.name === state.voiceName);
      if (exact) return exact;
    }

    const localEs = voices.filter((v) => v.localService && /^es/i.test(v.lang));
    const pool = localEs.length > 0 ? localEs : voices;

    const preferredPatterns = [
      /es[-_]ar/i,
      /es[-_]es/i,
      /es[-_]mx/i,
      /es[-_]us/i,
      /helena|sabina|elena|monica|paulina|dalia|ximena|google/i
    ];
    for (const pat of preferredPatterns) {
      const match = pool.find((v) => pat.test(v.lang) || pat.test(v.name));
      if (match) return match;
    }
    return pool[0];
  }

  function populateVoiceSelect() {
    const sel = document.getElementById('voiceSelect');
    if (!sel) return;
    sel.innerHTML = '';

    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'Automática (Voz local del sistema)';
    sel.appendChild(autoOpt);

    voices.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.name;
      const tag = v.localService ? 'Local' : 'Red';
      opt.textContent = `${v.name} (${v.lang} • ${tag})`;
      if (v.name === state.voiceName) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function clearWatchdog() {
    if (speakingWatchdog) {
      clearInterval(speakingWatchdog);
      speakingWatchdog = null;
    }
  }

  function startWatchdog() {
    clearWatchdog();
    speakingWatchdog = setInterval(() => {
      if (!synth) return;
      if (synth.paused && state.isSpeaking) {
        try { synth.resume(); } catch (_) {}
      }
      if (!synth.speaking && !synth.pending && activeUtterances.size === 0 && systemPendingQueue.length === 0) {
        state.isSpeaking = false;
        clearWatchdog();
        notifyStatus();
      }
    }, 800);
  }

  function enqueueSystemUtterance(text, sessionId) {
    if (!synth || !state.voiceEnabled || state.isSuspended || sessionId !== speechSessionId) return;
    const clean = text.trim();
    if (!clean) return;

    try {
      const utt = new SpeechSynthesisUtterance(clean);
      const voice = pickBestSpanishVoice();
      if (voice) {
        utt.voice = voice;
        utt.lang = voice.lang;
      } else {
        utt.lang = 'es-AR';
      }
      utt.rate = state.voiceRate || 1.02;
      utt.pitch = 1.0;

      activeUtterances.add(utt);
      utt.onstart = () => {
        if (sessionId !== speechSessionId) return;
        state.isSpeaking = true;
        speakingPulseSeed = Math.random() * 10;
        notifyStatus();
      };
      const finishOne = () => {
        activeUtterances.delete(utt);
        if (sessionId !== speechSessionId) return;
        if (activeUtterances.size === 0 && systemPendingQueue.length === 0 && !synth.speaking && !synth.pending) {
          state.isSpeaking = false;
          clearWatchdog();
          notifyStatus();
        }
      };
      utt.onend = finishOne;
      utt.onerror = finishOne;

      state.isSpeaking = true;
      notifyStatus();
      startWatchdog();
      synth.speak(utt);
    } catch (_) {
      state.isSpeaking = false;
      notifyStatus();
    }
  }

  function flushSystemQueue(delayMs = 0) {
    if (!synth || !state.voiceEnabled || state.isSuspended) {
      systemPendingQueue = [];
      return;
    }
    const mySession = speechSessionId;
    const run = () => {
      if (mySession !== speechSessionId) return;
      while (systemPendingQueue.length > 0) {
        enqueueSystemUtterance(systemPendingQueue.shift(), mySession);
      }
    };
    if (delayMs > 0) {
      clearTimeout(startDelayTimer);
      startDelayTimer = setTimeout(run, delayMs);
    } else {
      run();
    }
  }

  /* ------------------------------------------------------------
     UTILIDADES DE TEXTO Y DESPACHO UNIFICADO
     ------------------------------------------------------------ */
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

  function splitIntoFluidBlocks(text, maxLen = 220) {
    if (!text) return [];
    if (text.length <= maxLen) return [text];

    const blocks = [];
    let remaining = text.trim();

    while (remaining.length > maxLen) {
      const slice = remaining.slice(0, maxLen);
      let cutIdx = -1;
      const matches = [...slice.matchAll(/(?<!\b\d)([.!?…])(?=\s|$)/g)];
      if (matches.length > 0) {
        const last = matches[matches.length - 1];
        if (last.index >= 45) cutIdx = last.index + 1;
      }
      if (cutIdx === -1) {
        const commaIdx = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(', '), slice.lastIndexOf(': '));
        if (commaIdx >= 60) cutIdx = commaIdx + 1;
      }
      if (cutIdx === -1) {
        const spIdx = slice.lastIndexOf(' ');
        cutIdx = spIdx > 30 ? spIdx : maxLen;
      }
      const part = remaining.slice(0, cutIdx).trim();
      if (part) blocks.push(part);
      remaining = remaining.slice(cutIdx).trim();
    }
    if (remaining) blocks.push(remaining);
    return blocks;
  }

  function notifyStatus() {
    if (typeof onStatusChangeCallback === 'function') {
      onStatusChangeCallback();
    }
  }

  function dispatchBlocks(blocks, delayIfSystem = 0) {
    if (!blocks.length) return;

    if (shouldUsePiper()) {
      const mySession = speechSessionId;
      blocks.forEach((b) => piperTextQueue.push(b));
      pumpPiperSynthesis(mySession);
      return;
    }

    if (state.ttsEngine === 'piper' && !piperHintShown) {
      piperHintShown = true;
      V.showToast('Descargue la voz local Piper en Ajustes → Voz para audio 100% fluido.', 4200);
    }

    blocks.forEach((b) => systemPendingQueue.push(b));
    flushSystemQueue(delayIfSystem);
  }

  function speakText(text, interrupt = true) {
    if (!state.voiceEnabled || state.isSuspended) return;
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;

    let needCancelDelay = false;
    if (interrupt) {
      const wasActive = state.isSpeaking || (synth && (synth.speaking || synth.pending));
      stopSpeaking();
      needCancelDelay = !!wasActive;
    }

    const maxLen = shouldUsePiper() ? 240 : 220;
    const blocks = splitIntoFluidBlocks(cleaned, maxLen);
    dispatchBlocks(blocks, needCancelDelay ? 60 : 0);
  }

  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended) return;
    streamBuffer += chunk;

    const minChars = shouldUsePiper() ? 55 : 75;
    if (streamBuffer.length < minChars) return;

    const match = streamBuffer.match(/^([\s\S]{48,}?(?<!\b\d)[.!?…])(?:\s+|\n+|$)/);
    if (match) {
      const sentence = cleanTextForSpeech(match[1]);
      streamBuffer = streamBuffer.slice(match[0].length);
      if (sentence) {
        dispatchBlocks(splitIntoFluidBlocks(sentence, 220), 0);
      }
    } else if (streamBuffer.length >= 200) {
      const cutAt = streamBuffer.lastIndexOf(' ', 185);
      const idx = cutAt > 80 ? cutAt : 185;
      const part = cleanTextForSpeech(streamBuffer.slice(0, idx));
      streamBuffer = streamBuffer.slice(idx).trimStart();
      if (part) dispatchBlocks([part], 0);
    }
  }

  function flushStreamingSpeech() {
    if (!state.voiceEnabled || state.isSuspended) {
      streamBuffer = '';
      return;
    }
    const rem = cleanTextForSpeech(streamBuffer);
    streamBuffer = '';
    if (rem) {
      dispatchBlocks(splitIntoFluidBlocks(rem, 220), 0);
    }
  }

  function stopSpeaking() {
    speechSessionId++;
    clearTimeout(startDelayTimer);
    clearWatchdog();

    // Detener Piper
    piperTextQueue = [];
    piperAudioQueue = [];
    piperPlayRunning = false;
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

    // Detener Web Speech
    systemPendingQueue = [];
    streamBuffer = '';
    activeUtterances.clear();
    if (synth) {
      try { synth.cancel(); } catch (_) {}
    }

    state.isSpeaking = false;
    notifyStatus();
  }

  // Energía vocal: amplitud real de AnalyserNode (Piper) o cadencia silábica (Web Speech)
  function getLiveVoiceEnergy(tSec) {
    if (!state.isSpeaking || state.isSuspended) return 0;

    if (piperPlayRunning && analyser && analyserData && !audioEl.paused) {
      analyser.getByteTimeDomainData(analyserData);
      let sum = 0;
      for (let i = 0; i < analyserData.length; i++) {
        const v = (analyserData[i] - 128) / 128;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / analyserData.length);
      return Math.min(1, rms * 3.6);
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
    loadVoices();
    if (typeof synth.onvoiceschanged !== 'undefined') {
      synth.onvoiceschanged = loadVoices;
    }
  }

  // Verificar en segundo plano si ya existe una voz Piper guardada en el teléfono
  refreshStoredPiperVoices().then(() => {
    if (state.ttsEngine === 'piper' && isPiperVoiceInstalled(state.piperVoiceId)) {
      // Pre-cargar modelo en segundo plano sin bloquear UI
      ensurePiperSession(state.piperVoiceId).catch(() => {});
    }
  });

  window.Viernes.voice = {
    unlockAudio,
    loadVoices,
    speakText,
    feedStreamingChunk,
    flushStreamingSpeech,
    stopSpeaking,
    getLiveVoiceEnergy,
    startListening,
    stopListening,
    refreshStoredPiperVoices,
    isPiperVoiceInstalled,
    downloadPiperVoice,
    removePiperVoice,
    setStatusListener(fn) { onStatusChangeCallback = fn; }
  };
})();
