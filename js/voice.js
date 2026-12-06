/* ============================================================
   VIERNES MOBIL — Motor de Voz Neuronal Sin Cortes v13
   - Voces de estudio idénticas a Viernes PC (Elena AR, Ximena ES,
     Dalia MX, Salomé CO, Valentina UY, Tomás AR) vía Cloudflare Worker
   - Audio MP3 decodificado por hardware + Web Audio API (0 ms entre frases)
   - Prefetch paralelo mientras suena la frase actual (cero entrecortes)
   - Lip-sync holográfico real medido con AnalyserNode
   - Respaldo automático silencioso a voz local Android si no hay señal
   - Micrófono Android (Web SpeechRecognition)
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const synth = window.speechSynthesis || null;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const AudioCtxClass = window.AudioContext || window.webkitAudioContext || null;

  const MAX_PARALLEL_FETCH = 3;
  const AUDIO_CACHE_LIMIT = 14;
  const audioBufferCache = new Map();

  let audioCtx = null;
  let analyser = null;
  let timeDomainData = null;
  let audioUnlocked = false;

  let sessionId = 0;
  let pendingText = '';
  let isFinalized = false;
  let streamSessionStarted = false;
  let jobs = [];
  let nextPlayIndex = 0;
  let inFlightFetches = 0;
  let nextStartTime = 0;
  let activeSources = new Set();
  let activeControllers = new Set();
  let localFallbackBusy = false;
  let fallbackVoices = [];
  let speakingPulseSeed = 0;
  let workerWarmed = false;

  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;

  function setDiagnostic(msg, isWarn = false) {
    const el = document.getElementById('voiceDiagText');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isWarn ? '#fde68a' : 'var(--theme-soft)';
  }

  function notifyStatus() {
    if (typeof onStatusChangeCallback === 'function') {
      onStatusChangeCallback();
    }
  }

  function getWorkerBaseUrl() {
    return (state.ttsWorkerUrl || V.DEFAULT_TTS_WORKER_URL || '').trim().replace(/\/+$/, '');
  }

  function getEdgeVoiceLabel(id) {
    const found = (V.EDGE_VOICES || []).find((v) => v.id === id);
    return found ? found.label : (id || 'es-AR-ElenaNeural');
  }

  function rateToEdgeParam(rateNum) {
    const r = parseFloat(rateNum);
    if (isNaN(r)) return '+4%';
    const pct = Math.max(-35, Math.min(45, Math.round((r - 1) * 100)));
    return `${pct >= 0 ? '+' : ''}${pct}%`;
  }

  function ensureAudioContext() {
    if (!AudioCtxClass) return null;
    if (!audioCtx) {
      audioCtx = new AudioCtxClass();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      analyser.connect(audioCtx.destination);
      timeDomainData = new Uint8Array(analyser.fftSize);
    }
    return audioCtx;
  }

  function unlockAudio() {
    const ctx = ensureAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      if (!audioUnlocked) {
        audioUnlocked = true;
        try {
          const silent = ctx.createBuffer(1, 1, 22050);
          const src = ctx.createBufferSource();
          src.buffer = silent;
          src.connect(ctx.destination);
          src.start(0);
        } catch (_) {}
      }
    }
    if (synth && !fallbackVoices.length) loadLocalFallbackVoices();
    warmUpWorker();
  }

  function warmUpWorker() {
    if (workerWarmed) return;
    const base = getWorkerBaseUrl();
    if (!base || navigator.onLine === false) return;
    workerWarmed = true;
    fetch(`${base}/health`, { method: 'GET', mode: 'cors', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => {
        if (info && info.status === 'ok') {
          setDiagnostic(`✓ Voz neuronal lista (${getEdgeVoiceLabel(state.edgeVoice)})`);
        }
      })
      .catch(() => {
        workerWarmed = false;
      });
  }

  /* ------------------------------------------------------------
     SELECTOR DE VOCES (VOCES NEURONALES DE ESTUDIO)
     ------------------------------------------------------------ */
  function loadLocalFallbackVoices() {
    if (!synth) return [];
    const all = synth.getVoices() || [];
    const es = all.filter((v) => /^es/i.test(v.lang));
    fallbackVoices = (es.length > 0 ? es : all).slice().sort((a, b) => {
      if (a.localService !== b.localService) return a.localService ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return fallbackVoices;
  }

  function populateVoiceSelect() {
    const sel = document.getElementById('voiceSelect');
    if (!sel) return;
    const list = V.EDGE_VOICES || [{ id: 'es-AR-ElenaNeural', label: 'Elena — Argentina (Recomendada)' }];
    sel.innerHTML = '';
    list.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = v.label;
      if (v.id === state.edgeVoice) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function loadVoices() {
    populateVoiceSelect();
    loadLocalFallbackVoices();
    return V.EDGE_VOICES || [];
  }

  function pickLocalFallbackVoice() {
    if (!fallbackVoices.length) loadLocalFallbackVoices();
    if (!fallbackVoices.length) return null;
    const localEs = fallbackVoices.filter((v) => v.localService && /^es/i.test(v.lang));
    const pool = localEs.length > 0 ? localEs : fallbackVoices;
    for (const p of [/es[-_]ar/i, /es[-_]es/i, /es[-_]mx/i, /es[-_]us/i]) {
      const m = pool.find((v) => p.test(v.lang) || p.test(v.name));
      if (m) return m;
    }
    return pool[0];
  }

  function cleanText(raw) {
    return String(raw || '')
      .replace(/```[\s\S]*?```/g, ' bloque de código. ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/https?:\/\/\S+/g, ' enlace ')
      .replace(/[•▪►◆#_~>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* ------------------------------------------------------------
     SEGMENTACIÓN INTELIGENTE PARA ARRANQUE RÁPIDO + 0 MS DE CORTE
     - Bloque 0 corto (<= 135 chars): arranca rápido al terminar la 1ra frase
     - Bloques siguientes amplios (<= 300 chars): menos pedidos, prosodia fluida
     ------------------------------------------------------------ */
  function popNextBlock(forceAll) {
    const txt = pendingText.trimStart();
    if (!txt) return null;

    // Primer bloque: prioridad a baja latencia de arranque
    if (jobs.length === 0 && !forceAll) {
      const mSent = txt.match(/^([\s\S]{16,135}?(?<!\b\d)[.!?…\n])(?:\s+|$)/);
      if (mSent) {
        pendingText = txt.slice(mSent[0].length);
        return cleanText(mSent[1]);
      }
      if (txt.length >= 115) {
        const cIdx = Math.max(txt.lastIndexOf('; ', 112), txt.lastIndexOf(', ', 112), txt.lastIndexOf(': ', 112));
        const spIdx = cIdx >= 45 ? cIdx + 1 : txt.lastIndexOf(' ', 112);
        const cut = spIdx > 30 ? spIdx : 112;
        pendingText = txt.slice(cut);
        return cleanText(txt.slice(0, cut));
      }
      return null;
    }

    const MAX = 300;
    if (txt.length <= MAX) {
      if (forceAll) {
        pendingText = '';
        return cleanText(txt);
      }
      const mSent = txt.match(/^([\s\S]{110,}?(?<!\b\d)[.!?…\n])(?:\s+|$)/);
      if (mSent) {
        pendingText = txt.slice(mSent[0].length);
        return cleanText(mSent[1]);
      }
      return null;
    }

    const slice = txt.slice(0, MAX);
    let cut = -1;
    const sMatches = [...slice.matchAll(/(?<!\b\d)([.!?…])(?=\s|$)/g)];
    if (sMatches.length > 0 && sMatches[sMatches.length - 1].index >= 60) {
      cut = sMatches[sMatches.length - 1].index + 1;
    }
    if (cut === -1) {
      const cIdx = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(', '), slice.lastIndexOf(': '));
      if (cIdx >= 95) cut = cIdx + 1;
    }
    if (cut === -1) {
      const spIdx = slice.lastIndexOf(' ');
      cut = spIdx > 50 ? spIdx : MAX;
    }
    pendingText = txt.slice(cut);
    return cleanText(txt.slice(0, cut));
  }

  /* ------------------------------------------------------------
     MOTOR MP3 PARALELO + WEB AUDIO GAPLESS (0 MS ENTRE FRASES)
     ------------------------------------------------------------ */
  function cacheAudioBuffer(key, buf) {
    if (audioBufferCache.size >= AUDIO_CACHE_LIMIT) {
      const oldest = audioBufferCache.keys().next().value;
      if (oldest) audioBufferCache.delete(oldest);
    }
    audioBufferCache.set(key, buf);
  }

  function schedulePendingFetches(mySession) {
    if (mySession !== sessionId) return;
    while (inFlightFetches < MAX_PARALLEL_FETCH) {
      const nextJob = jobs.find((j) => j.status === 'queued');
      if (!nextJob) break;
      fetchJobAudio(nextJob, mySession);
    }
  }

  async function fetchJobAudio(job, mySession) {
    job.status = 'fetching';
    inFlightFetches++;

    const base = getWorkerBaseUrl();
    const voice = state.edgeVoice || 'es-AR-ElenaNeural';
    const rateStr = rateToEdgeParam(state.voiceRate);
    const cacheKey = `${voice}|${rateStr}|${job.text}`;
    const ctx = ensureAudioContext();

    try {
      if (!base || !ctx || navigator.onLine === false) {
        throw new Error('Sin conexión o sin AudioContext');
      }

      const cached = audioBufferCache.get(cacheKey);
      if (cached) {
        if (mySession !== sessionId) return;
        job.buffer = cached;
        job.status = 'ready';
        return;
      }

      const controller = new AbortController();
      activeControllers.add(controller);
      const timeoutId = setTimeout(() => controller.abort(), 11000);

      try {
        const resp = await fetch(`${base}/tts`, {
          method: 'POST',
          mode: 'cors',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: job.text, voice, rate: rateStr }),
          signal: controller.signal
        });
        if (!resp.ok) {
          throw new Error(`Worker HTTP ${resp.status}`);
        }
        const ab = await resp.arrayBuffer();
        if (mySession !== sessionId) return;
        if (!ab || ab.byteLength < 256) {
          throw new Error('Audio MP3 vacío');
        }
        const decoded = await ctx.decodeAudioData(ab.slice(0));
        if (mySession !== sessionId) return;

        if (job.text.length <= 160) {
          cacheAudioBuffer(cacheKey, decoded);
        }
        job.buffer = decoded;
        job.status = 'ready';
      } finally {
        clearTimeout(timeoutId);
        activeControllers.delete(controller);
      }
    } catch (err) {
      if (mySession !== sessionId) return;
      if (err && err.name === 'AbortError') return;
      job.status = 'fallback';
      job.error = err ? err.message : 'Error TTS';
    } finally {
      inFlightFetches = Math.max(0, inFlightFetches - 1);
      if (mySession === sessionId) {
        schedulePendingFetches(mySession);
        drainPlayQueue(mySession);
      }
    }
  }

  function speakLocalFallback(text, mySession) {
    if (!synth || mySession !== sessionId) {
      drainPlayQueue(mySession);
      return;
    }
    localFallbackBusy = true;
    setDiagnostic('⚠ Sin conexión al servidor de voz: usando respaldo local Android', true);
    try {
      const utt = new SpeechSynthesisUtterance(text);
      window.__viernesActiveUtt = utt;
      const v = pickLocalFallbackVoice();
      if (v) {
        utt.voice = v;
        utt.lang = v.lang;
      } else {
        utt.lang = 'es-AR';
      }
      utt.rate = state.voiceRate || 1.04;

      let doneFlag = false;
      const finish = () => {
        if (doneFlag) return;
        doneFlag = true;
        if (mySession !== sessionId) return;
        localFallbackBusy = false;
        window.__viernesActiveUtt = null;
        drainPlayQueue(mySession);
        checkAllDone(mySession);
      };
      utt.onstart = () => {
        if (mySession !== sessionId) return;
        state.isSpeaking = true;
        speakingPulseSeed = Math.random() * 10;
        notifyStatus();
      };
      utt.onend = finish;
      utt.onerror = finish;
      state.isSpeaking = true;
      notifyStatus();
      synth.speak(utt);
    } catch (_) {
      localFallbackBusy = false;
      checkAllDone(mySession);
    }
  }

  function drainPlayQueue(mySession) {
    if (mySession !== sessionId) return;
    if (!state.voiceEnabled || state.isSuspended) {
      stopSpeaking();
      return;
    }
    if (localFallbackBusy) return;

    const ctx = ensureAudioContext();

    while (nextPlayIndex < jobs.length) {
      const job = jobs[nextPlayIndex];
      if (job.status === 'queued' || job.status === 'fetching') {
        break;
      }

      if (job.status === 'ready' && job.buffer && ctx) {
        nextPlayIndex++;
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        try {
          const src = ctx.createBufferSource();
          src.buffer = job.buffer;
          src.connect(analyser || ctx.destination);

          const now = ctx.currentTime;
          const startAt = Math.max(now + 0.02, nextStartTime);
          nextStartTime = startAt + job.buffer.duration;

          activeSources.add(src);
          if (!state.isSpeaking) {
            state.isSpeaking = true;
            notifyStatus();
          }
          if (job.index === 0) {
            setDiagnostic(`✓ Voz neuronal activa: ${getEdgeVoiceLabel(state.edgeVoice)}`);
          }

          src.onended = () => {
            activeSources.delete(src);
            if (mySession !== sessionId) return;
            drainPlayQueue(mySession);
            checkAllDone(mySession);
          };

          src.start(startAt);
        } catch (_) {
          // Si falla Web Audio, usar respaldo local para este bloque
          speakLocalFallback(job.text, mySession);
          break;
        }
      } else {
        // Respaldo local: esperar a que terminen los MP3 agendados antes de hablar
        if (activeSources.size > 0) break;
        nextPlayIndex++;
        speakLocalFallback(job.text, mySession);
        break;
      }
    }

    checkAllDone(mySession);
  }

  function checkAllDone(mySession) {
    if (mySession !== sessionId) return;
    if (
      activeSources.size === 0 &&
      !localFallbackBusy &&
      inFlightFetches === 0 &&
      nextPlayIndex >= jobs.length &&
      isFinalized &&
      !pendingText.trim()
    ) {
      state.isSpeaking = false;
      nextStartTime = 0;
      notifyStatus();
    }
  }

  function pumpBlocks(mySession) {
    if (mySession !== sessionId) return;
    if (!state.voiceEnabled || state.isSuspended) return;

    let block = popNextBlock(isFinalized);
    while (block) {
      if (block.length > 0) {
        jobs.push({
          index: jobs.length,
          text: block,
          status: 'queued',
          buffer: null,
          error: null
        });
      }
      block = popNextBlock(isFinalized);
    }

    schedulePendingFetches(mySession);
    drainPlayQueue(mySession);
  }

  function speakText(text, interrupt = true) {
    if (!state.voiceEnabled || state.isSuspended) return;
    const cleaned = cleanText(text);
    if (!cleaned) return;

    unlockAudio();
    if (interrupt) stopSpeaking();

    const mySession = sessionId;
    pendingText += (pendingText ? ' ' : '') + cleaned;
    isFinalized = true;
    pumpBlocks(mySession);
  }

  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended || !chunk) return;

    if (!streamSessionStarted) {
      unlockAudio();
      stopSpeaking();
      streamSessionStarted = true;
    }

    const mySession = sessionId;
    pendingText += chunk;
    pumpBlocks(mySession);
  }

  function flushStreamingSpeech() {
    streamSessionStarted = false;
    if (!state.voiceEnabled || state.isSuspended) {
      pendingText = '';
      return;
    }
    isFinalized = true;
    pumpBlocks(sessionId);
  }

  function stopSpeaking() {
    sessionId++;
    pendingText = '';
    isFinalized = false;
    streamSessionStarted = false;
    jobs = [];
    nextPlayIndex = 0;
    inFlightFetches = 0;
    nextStartTime = 0;
    localFallbackBusy = false;
    window.__viernesActiveUtt = null;

    activeControllers.forEach((c) => {
      try { c.abort(); } catch (_) {}
    });
    activeControllers.clear();

    activeSources.forEach((src) => {
      try {
        src.onended = null;
        src.stop(0);
        src.disconnect();
      } catch (_) {}
    });
    activeSources.clear();

    if (synth) {
      try { synth.cancel(); } catch (_) {}
    }

    state.isSpeaking = false;
    notifyStatus();
  }

  // Energía vocal REAL desde AnalyserNode para lip-sync exacto (con respaldo sintético)
  function getLiveVoiceEnergy(tSec) {
    if (!state.isSpeaking || state.isSuspended) return 0;

    if (analyser && timeDomainData && activeSources.size > 0 && audioCtx && audioCtx.state === 'running') {
      analyser.getByteTimeDomainData(timeDomainData);
      let sumSq = 0;
      for (let i = 0; i < timeDomainData.length; i++) {
        const v = (timeDomainData[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / timeDomainData.length);
      return Math.min(1, Math.max(0.05, rms * 4.4));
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
    loadLocalFallbackVoices();
    if (typeof synth.onvoiceschanged !== 'undefined') {
      synth.onvoiceschanged = loadLocalFallbackVoices;
    }
  }

  // Precalentar conexión TLS/HTTP2 con el Cloudflare Worker al abrir la app
  setTimeout(warmUpWorker, 350);

  window.Viernes.voice = {
    unlockAudio,
    warmUpWorker,
    loadVoices,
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
