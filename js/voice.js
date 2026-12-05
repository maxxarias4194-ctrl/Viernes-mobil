/* ============================================================
   VIERNES MOBIL — Motor de Voz Secuencial Estricto v12 (Probado)
   - Arranque coordinado con el streaming de texto (~0.5-0.8s)
   - Lazy Coalescing: 1 bloque a la vez encadenado por onend (~45 ms)
   - Bloques naturales <= 195 chars (evita límite de 15s de Chrome Android)
   - Retención anti-GC doble + prioridad a voces locales (localService)
   - Micrófono Android (Web SpeechRecognition)
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const synth = window.speechSynthesis || null;
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  let voices = [];
  let sessionId = 0;
  let pendingText = '';
  let isFinalized = false;
  let isBusy = false;
  let currentUtt = null;
  let startTimer = null;
  let stuckTimer = null;
  let blockCount = 0;
  let speakingPulseSeed = 0;

  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;

  function setDiagnostic(msg, isWarn = false) {
    const el = document.getElementById('voiceDiagText');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isWarn ? '#fde68a' : 'var(--theme-soft)';
  }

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

  function pickBestVoice() {
    if (!voices.length) loadVoices();
    if (!voices.length) return null;

    if (state.voiceName) {
      const exact = voices.find((v) => v.name === state.voiceName);
      if (exact) return exact;
    }

    // Priorizar voces locales del dispositivo (sin cortes de red)
    const localEs = voices.filter((v) => v.localService && /^es/i.test(v.lang));
    const pool = localEs.length > 0 ? localEs : voices;

    const pats = [
      /es[-_]ar/i,
      /es[-_]es/i,
      /es[-_]mx/i,
      /es[-_]us/i,
      /helena|sabina|elena|monica|paulina|dalia|ximena|google/i
    ];
    for (const p of pats) {
      const m = pool.find((v) => p.test(v.lang) || p.test(v.name));
      if (m) return m;
    }
    return pool[0];
  }

  function populateVoiceSelect() {
    const sel = document.getElementById('voiceSelect');
    if (!sel) return;
    sel.innerHTML = '';

    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = 'Automática (Mejor voz local en español)';
    sel.appendChild(autoOpt);

    voices.forEach((v) => {
      const opt = document.createElement('option');
      opt.value = v.name;
      const tag = v.localService ? 'LOCAL' : 'RED';
      opt.textContent = `${v.name} (${v.lang} • ${tag})`;
      if (v.name === state.voiceName) opt.selected = true;
      sel.appendChild(opt);
    });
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

  function notifyStatus() {
    if (typeof onStatusChangeCallback === 'function') {
      onStatusChangeCallback();
    }
  }

  // Extrae el siguiente bloque natural óptimo (<= 195 chars) sin romper decimales ni frases
  function popNextBlock(forceAll) {
    const txt = pendingText.trimStart();
    if (!txt) return null;

    // Bloque 1: arrancar rápido en la primera oración completa (hasta 175 chars)
    if (blockCount === 0 && !forceAll) {
      const mSent = txt.match(/^([\s\S]{20,175}?(?<!\b\d)[.!?…\n])(?:\s+|$)/);
      if (mSent) {
        pendingText = txt.slice(mSent[0].length);
        return cleanText(mSent[1]);
      }
      if (txt.length >= 155) {
        const cIdx = Math.max(txt.lastIndexOf('; ', 150), txt.lastIndexOf(', ', 150), txt.lastIndexOf(': ', 150));
        const spIdx = cIdx >= 55 ? cIdx + 1 : txt.lastIndexOf(' ', 150);
        const cut = spIdx > 35 ? spIdx : 150;
        pendingText = txt.slice(cut);
        return cleanText(txt.slice(0, cut));
      }
      return null;
    }

    const MAX = 195;
    if (txt.length <= MAX) {
      if (forceAll) {
        pendingText = '';
        return cleanText(txt);
      }
      const mSent = txt.match(/^([\s\S]{75,}?(?<!\b\d)[.!?…\n])(?:\s+|$)/);
      if (mSent) {
        pendingText = txt.slice(mSent[0].length);
        return cleanText(mSent[1]);
      }
      return null;
    }

    // txt > MAX: priorizar fin de oración <= MAX, luego coma/punto y coma, luego espacio
    const slice = txt.slice(0, MAX);
    let cut = -1;
    const sMatches = [...slice.matchAll(/(?<!\b\d)([.!?…])(?=\s|$)/g)];
    if (sMatches.length > 0 && sMatches[sMatches.length - 1].index >= 45) {
      cut = sMatches[sMatches.length - 1].index + 1;
    }
    if (cut === -1) {
      const cIdx = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(', '), slice.lastIndexOf(': '));
      if (cIdx >= 65) cut = cIdx + 1;
    }
    if (cut === -1) {
      const spIdx = slice.lastIndexOf(' ');
      cut = spIdx > 40 ? spIdx : MAX;
    }
    pendingText = txt.slice(cut);
    return cleanText(txt.slice(0, cut));
  }

  function clearTimers() {
    clearTimeout(startTimer);
    clearTimeout(stuckTimer);
  }

  function pump(mySession) {
    if (!synth || mySession !== sessionId || isBusy) return;
    if (!state.voiceEnabled || state.isSuspended) {
      stopSpeaking();
      return;
    }

    const block = popNextBlock(isFinalized);
    if (!block) {
      if (isFinalized && !pendingText.trim()) {
        state.isSpeaking = false;
        notifyStatus();
      }
      return;
    }

    isBusy = true;
    blockCount++;

    try {
      const utt = new SpeechSynthesisUtterance(block);
      currentUtt = utt;
      window.__viernesActiveUtt = utt; // retención anti-GC para Chrome Android

      const voice = pickBestVoice();
      if (voice) {
        utt.voice = voice;
        utt.lang = voice.lang;
      } else {
        utt.lang = 'es-AR';
      }
      utt.rate = state.voiceRate || 1.04;
      utt.pitch = 1.0;

      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(stuckTimer);
        if (mySession !== sessionId) return;
        isBusy = false;
        currentUtt = null;
        pump(mySession);
      };

      utt.onstart = () => {
        if (mySession !== sessionId) return;
        state.isSpeaking = true;
        speakingPulseSeed = Math.random() * 10;
        notifyStatus();
        if (blockCount === 1 && voice) {
          setDiagnostic(`✓ Voz activa: ${voice.name} (${voice.localService ? 'LOCAL' : 'RED'})`);
        }
      };

      utt.onend = done;
      utt.onerror = done;

      // Seguridad por si algún WebView Android omite onend
      const maxMs = Math.max(13000, block.length * 130);
      stuckTimer = setTimeout(() => {
        if (!finished && mySession === sessionId && !synth.speaking && !synth.pending) {
          done();
        }
      }, maxMs);

      state.isSpeaking = true;
      notifyStatus();
      synth.speak(utt);
    } catch (_) {
      isBusy = false;
      currentUtt = null;
      state.isSpeaking = false;
      notifyStatus();
    }
  }

  function unlockAudio() {
    // Asegurar voces cargadas al primer gesto en Android
    if (synth && !voices.length) loadVoices();
  }

  function speakText(text, interrupt = true) {
    if (!synth || !state.voiceEnabled || state.isSuspended) return;
    const cleaned = cleanText(text);
    if (!cleaned) return;

    let cancelDelay = 0;
    if (interrupt) {
      const wasActive = synth.speaking || synth.pending || isBusy;
      stopSpeaking();
      cancelDelay = wasActive ? 55 : 0;
    }

    const mySession = sessionId;
    pendingText += (pendingText ? ' ' : '') + cleaned;
    isFinalized = true;

    if (cancelDelay > 0) {
      clearTimeout(startTimer);
      startTimer = setTimeout(() => pump(mySession), cancelDelay);
    } else {
      pump(mySession);
    }
  }

  let streamSessionStarted = false;
  let streamCancelDelay = 0;

  function feedStreamingChunk(chunk) {
    if (!synth || !state.voiceEnabled || state.isSuspended || !chunk) return;

    if (!streamSessionStarted) {
      const wasActive = synth.speaking || synth.pending || isBusy;
      stopSpeaking();
      streamSessionStarted = true;
      streamCancelDelay = wasActive ? 55 : 0;
    }

    const mySession = sessionId;
    pendingText += chunk;

    if (!isBusy) {
      if (streamCancelDelay > 0) {
        const d = streamCancelDelay;
        streamCancelDelay = 0;
        clearTimeout(startTimer);
        startTimer = setTimeout(() => pump(mySession), d);
      } else {
        pump(mySession);
      }
    }
  }

  function flushStreamingSpeech() {
    streamSessionStarted = false;
    streamCancelDelay = 0;
    if (!synth || !state.voiceEnabled || state.isSuspended) {
      pendingText = '';
      return;
    }
    isFinalized = true;
    pump(sessionId);
  }

  function stopSpeaking() {
    sessionId++;
    clearTimers();
    pendingText = '';
    isFinalized = false;
    isBusy = false;
    currentUtt = null;
    window.__viernesActiveUtt = null;
    blockCount = 0;
    streamSessionStarted = false;
    streamCancelDelay = 0;

    if (synth) {
      try { synth.cancel(); } catch (_) {}
    }
    state.isSpeaking = false;
    notifyStatus();
  }

  // Cadencia silábica natural sincronizada con el estado speaking
  function getLiveVoiceEnergy(tSec) {
    if (!state.isSpeaking || state.isSuspended) return 0;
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
    loadVoices();
    if (typeof synth.onvoiceschanged !== 'undefined') {
      synth.onvoiceschanged = loadVoices;
    }
  }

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
    setStatusListener(fn) { onStatusChangeCallback = fn; }
  };
})();
