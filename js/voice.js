/* ============================================================
   VIERNES MOBIL — Motor de Voz y Micrófono para Android
   Optimizado para evitar cortes en Chrome Android:
   - Retención anti-GC de SpeechSynthesisUtterance
   - Prioridad a voces locales (localService) sin stuttering de red
   - Agrupación natural de frases + cola continua nativa
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const synth = window.speechSynthesis || null;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  let voices = [];
  let streamBuffer = '';
  let speakingPulseSeed = 0;
  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;

  // Retención explícita de utterances activas (evita bug de GC en Chrome Android)
  const activeUtterances = new Set();
  let pendingQueue = [];
  let startDelayTimer = null;
  let speakingWatchdog = null;
  let speechSessionId = 0;

  function loadVoices() {
    if (!synth) return [];
    const all = synth.getVoices() || [];
    const es = all.filter((v) => /^es/i.test(v.lang));
    // Ordenar: primero voces locales (sin cortes), luego español Argentina/España/México
    const list = (es.length > 0 ? es : all).slice().sort((a, b) => {
      if (a.localService !== b.localService) return a.localService ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    voices = list;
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

    // 1. Priorizar SIEMPRE voces locales del teléfono (fluidas, sin microcortes de red)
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
    autoOpt.textContent = 'Automática (Voz local fluida en español)';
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

  // Divide texto en bloques naturales (120-230 chars) sin romper decimales (24.5) ni listas (1.)
  function splitIntoFluidBlocks(text, maxLen = 220) {
    if (!text) return [];
    if (text.length <= maxLen) return [text];

    const blocks = [];
    let remaining = text.trim();

    while (remaining.length > maxLen) {
      const slice = remaining.slice(0, maxLen);
      // Buscar fin de oración real (. ! ? seguido de espacio, evitando números decimales o "1.")
      let cutIdx = -1;
      const sentenceMatches = [...slice.matchAll(/(?<!\b\d)([.!?…])(?=\s|$)/g)];
      if (sentenceMatches.length > 0) {
        const last = sentenceMatches[sentenceMatches.length - 1];
        if (last.index >= 45) cutIdx = last.index + 1;
      }
      // Si no hubo punto, cortar en coma o punto y coma
      if (cutIdx === -1) {
        const commaIdx = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(', '), slice.lastIndexOf(': '));
        if (commaIdx >= 60) cutIdx = commaIdx + 1;
      }
      // Último recurso: último espacio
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
      if (!synth.speaking && !synth.pending && activeUtterances.size === 0 && pendingQueue.length === 0) {
        state.isSpeaking = false;
        clearWatchdog();
        notifyStatus();
      }
    }, 800);
  }

  function enqueueNativeUtterance(text, sessionId) {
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

      // Retener referencia fuerte contra GC de Chrome Android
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
        if (activeUtterances.size === 0 && pendingQueue.length === 0 && !synth.speaking && !synth.pending) {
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

  function flushPendingQueue(delayMs = 0) {
    if (!synth || !state.voiceEnabled || state.isSuspended) {
      pendingQueue = [];
      return;
    }
    const mySession = speechSessionId;
    const run = () => {
      if (mySession !== speechSessionId) return;
      while (pendingQueue.length > 0) {
        const block = pendingQueue.shift();
        enqueueNativeUtterance(block, mySession);
      }
    };

    if (delayMs > 0) {
      clearTimeout(startDelayTimer);
      startDelayTimer = setTimeout(run, delayMs);
    } else {
      run();
    }
  }

  function speakText(text, interrupt = true) {
    if (!synth || !state.voiceEnabled || state.isSuspended) return;
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;

    let needCancelDelay = false;
    if (interrupt) {
      const wasActive = synth.speaking || synth.pending || activeUtterances.size > 0;
      stopSpeaking();
      needCancelDelay = wasActive;
    }

    const blocks = splitIntoFluidBlocks(cleaned, 220);
    blocks.forEach((b) => pendingQueue.push(b));
    // Pequeña pausa de 60ms solo tras cancel() para evitar que Chrome Android corte la 1.ª sílaba
    flushPendingQueue(needCancelDelay ? 60 : 0);
  }

  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended || !synth) return;
    streamBuffer += chunk;

    // Esperar a tener al menos una oración natural (>= 75 chars) o bloque largo (>= 180 chars)
    // para evitar microcortes en Android TTS
    if (streamBuffer.length < 75) return;

    const match = streamBuffer.match(/^([\s\S]{65,}?(?<!\b\d)[.!?…])(?:\s+|\n+|$)/);
    if (match) {
      const sentence = cleanTextForSpeech(match[1]);
      streamBuffer = streamBuffer.slice(match[0].length);
      if (sentence) {
        splitIntoFluidBlocks(sentence, 220).forEach((b) => pendingQueue.push(b));
        flushPendingQueue(0);
      }
    } else if (streamBuffer.length >= 210) {
      const cutAt = streamBuffer.lastIndexOf(' ', 190);
      const idx = cutAt > 80 ? cutAt : 190;
      const part = cleanTextForSpeech(streamBuffer.slice(0, idx));
      streamBuffer = streamBuffer.slice(idx).trimStart();
      if (part) {
        pendingQueue.push(part);
        flushPendingQueue(0);
      }
    }
  }

  function flushStreamingSpeech() {
    if (!state.voiceEnabled || state.isSuspended || !synth) {
      streamBuffer = '';
      return;
    }
    const rem = cleanTextForSpeech(streamBuffer);
    streamBuffer = '';
    if (rem) {
      splitIntoFluidBlocks(rem, 220).forEach((b) => pendingQueue.push(b));
      flushPendingQueue(0);
    }
  }

  function stopSpeaking() {
    speechSessionId++;
    clearTimeout(startDelayTimer);
    clearWatchdog();
    pendingQueue = [];
    streamBuffer = '';
    activeUtterances.clear();
    if (synth) {
      try { synth.cancel(); } catch (_) {}
    }
    state.isSpeaking = false;
    notifyStatus();
  }

  // Energía vocal sintética con cadencia silábica natural
  function getLiveVoiceEnergy(tSec) {
    if (!state.isSpeaking || state.isSuspended) return 0;
    const t = tSec + speakingPulseSeed;
    const syl = Math.abs(Math.sin(t * 9.5)) * 0.55 + Math.abs(Math.sin(t * 15.2 + 1.3)) * 0.35;
    const pause = Math.sin(t * 2.1) > -0.65 ? 1 : 0.15;
    return Math.min(1, Math.max(0.08, syl * pause));
  }

  // Reconocimiento de voz móvil (tap-to-talk)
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
          if (res.isFinal) {
            finalTxt += res[0].transcript;
          } else {
            interim += res[0].transcript;
          }
        }
        if (interim && typeof onInterim === 'function') {
          onInterim(interim.trim());
        }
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

  window.Viernes.voice = {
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
