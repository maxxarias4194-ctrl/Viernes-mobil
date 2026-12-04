/* ============================================================
   VIERNES MOBIL — Motor de Voz Triple para Android
   1) Gemini 3.8 Flash-Lite TTS (Recomendado — ~1s, calidad estudio,
      WAV continuo sin cortes, usa tu misma llave de Google Gemini)
   2) Piper Neuronal Offline (WASM + ONNX + OPFS — 100% sin internet)
   3) Web Speech API (respaldo instantáneo 0 MB)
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

  const GEMINI_STYLE_PROMPTS = {
    neutro: 'Speak in clear, refined, warm neutral Latin American Spanish like an elegant personal butler assistant. Natural cadence, calm and concise.',
    argentino: 'Speak in warm, clear, refined Argentine Rioplatense Spanish like an intelligent personal assistant from Neuquén, Argentina. Natural, respectful and fluid.',
    espana: 'Speak in sophisticated, crystal-clear Peninsular Spanish (Spain) like an aristocratic personal butler assistant. Elegant, agile and warm.'
  };

  // Estado compartido
  let voices = [];
  let streamBuffer = '';
  let speakingPulseSeed = 0;
  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;
  let speechSessionId = 0;

  // --- Cola ordenada de audio WAV (compartida por Gemini TTS y Piper) ---
  let wavPromiseQueue = []; // array de Promise<Blob|null> en orden estricto
  let wavPlayRunning = false;
  let currentAudioUrl = null;
  const wavMemoryCache = new Map();

  // --- Estado Piper WASM ---
  let piperModule = null;
  let piperSession = null;
  let piperLoadedVoiceId = null;
  let piperStoredIds = new Set();
  let piperHintShown = false;
  let piperSynthChain = Promise.resolve(); // Piper WASM es secuencial (1 sesión ONNX)

  // Único elemento <audio> desbloqueado para Android Chrome
  const audioEl = new Audio();
  audioEl.preload = 'auto';
  audioEl.playsInline = true;

  let audioCtx = null;
  let analyser = null;
  let analyserData = null;
  let audioUnlocked = false;
  let activeWavAbortControllers = new Set();

  // --- Motor Web Speech API (respaldo) ---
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

  /* ------------------------------------------------------------
     MOTOR 1: GEMINI 3.8 FLASH-LITE TTS (Rápido ~1s, WAV estudio)
     ------------------------------------------------------------ */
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
    // Verificar si ya trae cabecera RIFF/WAV o audio comprimido (mp3/ogg)
    const isRiff = bytes.length > 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    if (isRiff) {
      return new Blob([bytes], { type: 'audio/wav' });
    }
    if (/mpeg|mp3|ogg|webm|mp4/i.test(mimeType)) {
      return new Blob([bytes], { type: mimeType });
    }
    // Si viene PCM crudo (audio/L16;rate=24000), envolver en WAV estándar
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
    // Respaldo formato generateContent si se usara un modelo clásico
    const part = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
    if (part) {
      return { data: part.inlineData.data, mimeType: part.inlineData.mimeType || 'audio/L16;rate=24000' };
    }
    return null;
  }

  async function synthesizeGeminiTts(text, mySessionId) {
    if (!state.apiKey || mySessionId !== speechSessionId) return null;

    const voice = state.geminiVoice || 'Kore';
    const styleKey = state.geminiVoiceStyle || 'neutro';
    const stylePrompt = GEMINI_STYLE_PROMPTS[styleKey] || GEMINI_STYLE_PROMPTS.neutro;
    const cacheKey = `gem|${voice}|${styleKey}|${text}`;
    if (wavMemoryCache.has(cacheKey)) {
      return wavMemoryCache.get(cacheKey);
    }

    const ctrl = new AbortController();
    activeWavAbortControllers.add(ctrl);

    const callInteractions = async (modelName) => {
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

    try {
      let res = await callInteractions('gemini-3.8-flash-lite-tts');
      if (!res.ok && (res.status === 404 || res.status === 503 || res.status === 429)) {
        res = await callInteractions('gemini-3.8-flash-tts');
      }
      if (!res.ok) {
        throw new Error(`Gemini TTS HTTP ${res.status}`);
      }
      const json = await res.json();
      if (mySessionId !== speechSessionId) return null;

      const audioObj = extractAudioFromInteraction(json);
      if (!audioObj) throw new Error('Sin datos de audio en respuesta Gemini TTS');

      const blob = audioBase64ToBlob(audioObj.data, audioObj.mimeType);
      if (wavMemoryCache.size > 28) {
        const firstKey = wavMemoryCache.keys().next().value;
        wavMemoryCache.delete(firstKey);
      }
      wavMemoryCache.set(cacheKey, blob);
      return blob;
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn('Gemini TTS falló, usando respaldo:', err.message);
      }
      return null;
    } finally {
      activeWavAbortControllers.delete(ctrl);
    }
  }

  /* ------------------------------------------------------------
     MOTOR 2: PIPER NEURONAL OFFLINE (WASM + OPFS)
     ------------------------------------------------------------ */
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
    if (tts.TtsSession) tts.TtsSession._instance = null;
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

  function synthesizePiperQueued(text, mySessionId) {
    const cacheKey = `pip|${state.piperVoiceId}|${text}`;
    if (wavMemoryCache.has(cacheKey)) {
      return Promise.resolve(wavMemoryCache.get(cacheKey));
    }
    const job = piperSynthChain.then(async () => {
      if (mySessionId !== speechSessionId) return null;
      const session = await ensurePiperSession(state.piperVoiceId);
      if (mySessionId !== speechSessionId) return null;
      const wavBlob = await session.predict(text);
      if (mySessionId !== speechSessionId) return null;
      if (wavMemoryCache.size > 28) {
        const firstKey = wavMemoryCache.keys().next().value;
        wavMemoryCache.delete(firstKey);
      }
      wavMemoryCache.set(cacheKey, wavBlob);
      return wavBlob;
    }).catch((err) => {
      console.warn('Error Piper:', err);
      return null;
    });
    piperSynthChain = job.then(() => {}, () => {});
    return job;
  }

  /* ------------------------------------------------------------
     REPRODUCTOR CONTINUO ORDENADO DE WAV (<audio>)
     ------------------------------------------------------------ */
  async function pumpWavPlayback(mySessionId) {
    if (wavPlayRunning || mySessionId !== speechSessionId) return;
    wavPlayRunning = true;

    try {
      while (wavPromiseQueue.length > 0 && mySessionId === speechSessionId) {
        const item = wavPromiseQueue.shift();
        if (!item) continue;

        const blob = await item.promise;
        if (mySessionId !== speechSessionId) break;

        if (!blob) {
          // Si falló la síntesis online de este trozo, reproducirlo con voz del sistema como contingencia
          if (item.fallbackText) {
            systemPendingQueue.push(item.fallbackText);
            flushSystemQueue(0);
          }
          continue;
        }

        await playSingleWavBlob(blob, mySessionId);
      }
    } finally {
      wavPlayRunning = false;
      if (mySessionId === speechSessionId) {
        if (wavPromiseQueue.length > 0) {
          pumpWavPlayback(mySessionId);
        } else if (!synth || (!synth.speaking && !synth.pending)) {
          state.isSpeaking = false;
          notifyStatus();
        }
      }
    }
  }

  function playSingleWavBlob(blob, mySessionId) {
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

      const playPromise = audioEl.play();
      if (playPromise && playPromise.catch) {
        playPromise.catch((err) => {
          console.warn('Reproducción de audio bloqueada:', err);
          cleanup();
        });
      }
    });
  }

  /* ------------------------------------------------------------
     MOTOR 3: WEB SPEECH API (RESPALDO DEL SISTEMA)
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
      /es[-_]ar/i, /es[-_]es/i, /es[-_]mx/i, /es[-_]us/i,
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
      if (!synth.speaking && !synth.pending && activeUtterances.size === 0 && systemPendingQueue.length === 0 && !wavPlayRunning) {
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
        if (activeUtterances.size === 0 && systemPendingQueue.length === 0 && !synth.speaking && !synth.pending && !wavPlayRunning) {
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
        if (last.index >= 40) cutIdx = last.index + 1;
      }
      if (cutIdx === -1) {
        const commaIdx = Math.max(slice.lastIndexOf('; '), slice.lastIndexOf(', '), slice.lastIndexOf(': '));
        if (commaIdx >= 55) cutIdx = commaIdx + 1;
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

  function resolveActiveEngine() {
    if (state.ttsEngine === 'gemini' && state.apiKey) return 'gemini';
    if (state.ttsEngine === 'piper' && isPiperVoiceInstalled(state.piperVoiceId)) return 'piper';
    if (state.ttsEngine === 'gemini' && !state.apiKey && isPiperVoiceInstalled(state.piperVoiceId)) return 'piper';
    return 'system';
  }

  function dispatchBlocks(blocks, delayIfSystem = 0) {
    if (!blocks.length) return;
    const engine = resolveActiveEngine();
    const mySession = speechSessionId;

    if (engine === 'gemini') {
      blocks.forEach((b) => {
        // Dispara solicitudes en paralelo manteniendo el orden estricto de reproducción
        const promise = synthesizeGeminiTts(b, mySession);
        wavPromiseQueue.push({ promise, fallbackText: b });
      });
      pumpWavPlayback(mySession);
      return;
    }

    if (engine === 'piper') {
      blocks.forEach((b) => {
        const promise = synthesizePiperQueued(b, mySession);
        wavPromiseQueue.push({ promise, fallbackText: b });
      });
      pumpWavPlayback(mySession);
      return;
    }

    if (state.ttsEngine === 'piper' && !piperHintShown) {
      piperHintShown = true;
      V.showToast('Descargue la voz local Piper en Ajustes o elija Gemini TTS.', 4000);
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

    const engine = resolveActiveEngine();
    const maxLen = engine === 'gemini' ? 280 : 220;
    const blocks = splitIntoFluidBlocks(cleaned, maxLen);
    dispatchBlocks(blocks, needCancelDelay ? 60 : 0);
  }

  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended) return;
    streamBuffer += chunk;

    const engine = resolveActiveEngine();
    // Con Gemini TTS, empezar apenas llega la primera oración (>= 24 chars) para arranque ultra rápido!
    const minChars = engine === 'gemini' ? 24 : (engine === 'piper' ? 55 : 75);
    if (streamBuffer.length < minChars) return;

    const match = streamBuffer.match(/^([\s\S]+?(?<!\b\d)[.!?…])(?:\s+|\n+|$)/);
    if (match && match[1].trim().length >= minChars) {
      const sentence = cleanTextForSpeech(match[1]);
      streamBuffer = streamBuffer.slice(match[0].length);
      if (sentence) {
        dispatchBlocks(splitIntoFluidBlocks(sentence, engine === 'gemini' ? 260 : 210), 0);
      }
    } else if (streamBuffer.length >= (engine === 'gemini' ? 160 : 200)) {
      const limit = engine === 'gemini' ? 145 : 185;
      const cutAt = streamBuffer.lastIndexOf(' ', limit);
      const idx = cutAt > 60 ? cutAt : limit;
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
      dispatchBlocks(splitIntoFluidBlocks(rem, 260), 0);
    }
  }

  function stopSpeaking() {
    speechSessionId++;
    clearTimeout(startDelayTimer);
    clearWatchdog();

    // Cancelar solicitudes Gemini TTS en vuelo
    activeWavAbortControllers.forEach((c) => {
      try { c.abort(); } catch (_) {}
    });
    activeWavAbortControllers.clear();

    // Detener cola WAV (Gemini / Piper)
    wavPromiseQueue = [];
    wavPlayRunning = false;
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

  // Energía vocal real (AnalyserNode para Gemini TTS / Piper) o cadencia silábica (Web Speech)
  function getLiveVoiceEnergy(tSec) {
    if (!state.isSpeaking || state.isSuspended) return 0;

    if (wavPlayRunning && analyser && analyserData && !audioEl.paused) {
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

  if (synth) {
    loadVoices();
    if (typeof synth.onvoiceschanged !== 'undefined') {
      synth.onvoiceschanged = loadVoices;
    }
  }

  // Verificar si ya hay voz Piper almacenada en OPFS
  refreshStoredPiperVoices();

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
