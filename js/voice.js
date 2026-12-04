/* ============================================================
   VIERNES MOBIL — Motor de Voz Exclusivo: Gemini 3.8 Flash-Lite TTS
   - Audio WAV continuo de estudio en <audio> (cero cortes)
   - Cola paralela ordenada por oración (~1s de respuesta)
   - Sincronización labial real vía Web Audio AnalyserNode
   - Micrófono Android (Web SpeechRecognition)
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  const GEMINI_STYLE_PROMPTS = {
    neutro: 'Speak in clear, refined, warm neutral Latin American Spanish like an elegant personal butler assistant. Natural cadence, calm and concise.',
    argentino: 'Speak in warm, clear, refined Argentine Rioplatense Spanish like an intelligent personal assistant from Neuquén, Argentina. Natural, respectful and fluid.',
    espana: 'Speak in sophisticated, crystal-clear Peninsular Spanish (Spain) like an aristocratic personal butler assistant. Elegant, agile and warm.'
  };

  let streamBuffer = '';
  let speakingPulseSeed = 0;
  let recognition = null;
  let onTranscriptCallback = null;
  let onStatusChangeCallback = null;
  let speechSessionId = 0;

  // Cola ordenada de promesas WAV
  let wavPromiseQueue = [];
  let wavPlayRunning = false;
  let currentAudioUrl = null;
  const wavMemoryCache = new Map();
  const activeAbortControllers = new Set();

  // Único elemento <audio> desbloqueado para Android Chrome
  const audioEl = new Audio();
  audioEl.preload = 'auto';
  audioEl.playsInline = true;

  let audioCtx = null;
  let analyser = null;
  let analyserData = null;
  let audioUnlocked = false;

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
    if (isRiff) {
      return new Blob([bytes], { type: 'audio/wav' });
    }
    if (/mpeg|mp3|ogg|webm|mp4/i.test(mimeType)) {
      return new Blob([bytes], { type: mimeType });
    }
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

  async function synthesizeGeminiTts(text, mySessionId) {
    if (!state.apiKey || mySessionId !== speechSessionId) return null;

    const voice = state.geminiVoice || 'Kore';
    const styleKey = state.geminiVoiceStyle || 'neutro';
    const stylePrompt = GEMINI_STYLE_PROMPTS[styleKey] || GEMINI_STYLE_PROMPTS.neutro;
    const cacheKey = `${voice}|${styleKey}|${text}`;
    if (wavMemoryCache.has(cacheKey)) {
      return wavMemoryCache.get(cacheKey);
    }

    const ctrl = new AbortController();
    activeAbortControllers.add(ctrl);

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
      if (!audioObj) throw new Error('Sin audio en respuesta Gemini TTS');

      const blob = audioBase64ToBlob(audioObj.data, audioObj.mimeType);
      if (wavMemoryCache.size > 28) {
        const firstKey = wavMemoryCache.keys().next().value;
        wavMemoryCache.delete(firstKey);
      }
      wavMemoryCache.set(cacheKey, blob);
      return blob;
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn('Error Gemini TTS:', err.message);
      }
      return null;
    } finally {
      activeAbortControllers.delete(ctrl);
    }
  }

  async function pumpWavPlayback(mySessionId) {
    if (wavPlayRunning || mySessionId !== speechSessionId) return;
    wavPlayRunning = true;

    try {
      while (wavPromiseQueue.length > 0 && mySessionId === speechSessionId) {
        const item = wavPromiseQueue.shift();
        if (!item) continue;

        const blob = await item.promise;
        if (mySessionId !== speechSessionId || !blob) continue;

        await playSingleWavBlob(blob, mySessionId);
      }
    } finally {
      wavPlayRunning = false;
      if (mySessionId === speechSessionId) {
        if (wavPromiseQueue.length > 0) {
          pumpWavPlayback(mySessionId);
        } else {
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
          console.warn('Reproducción bloqueada:', err);
          cleanup();
        });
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

  function splitIntoFluidBlocks(text, maxLen = 280) {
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

  function dispatchBlocks(blocks) {
    if (!blocks.length || !state.apiKey) return;
    const mySession = speechSessionId;
    blocks.forEach((b) => {
      const promise = synthesizeGeminiTts(b, mySession);
      wavPromiseQueue.push({ promise });
    });
    pumpWavPlayback(mySession);
  }

  function speakText(text, interrupt = true) {
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey) return;
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned) return;

    if (interrupt) {
      stopSpeaking();
    }

    dispatchBlocks(splitIntoFluidBlocks(cleaned, 280));
  }

  function feedStreamingChunk(chunk) {
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey) return;
    streamBuffer += chunk;

    if (streamBuffer.length < 24) return;

    const match = streamBuffer.match(/^([\s\S]+?(?<!\b\d)[.!?…])(?:\s+|\n+|$)/);
    if (match && match[1].trim().length >= 24) {
      const sentence = cleanTextForSpeech(match[1]);
      streamBuffer = streamBuffer.slice(match[0].length);
      if (sentence) {
        dispatchBlocks(splitIntoFluidBlocks(sentence, 260));
      }
    } else if (streamBuffer.length >= 160) {
      const cutAt = streamBuffer.lastIndexOf(' ', 145);
      const idx = cutAt > 60 ? cutAt : 145;
      const part = cleanTextForSpeech(streamBuffer.slice(0, idx));
      streamBuffer = streamBuffer.slice(idx).trimStart();
      if (part) dispatchBlocks([part]);
    }
  }

  function flushStreamingSpeech() {
    if (!state.voiceEnabled || state.isSuspended || !state.apiKey) {
      streamBuffer = '';
      return;
    }
    const rem = cleanTextForSpeech(streamBuffer);
    streamBuffer = '';
    if (rem) {
      dispatchBlocks(splitIntoFluidBlocks(rem, 260));
    }
  }

  function stopSpeaking() {
    speechSessionId++;
    streamBuffer = '';

    activeAbortControllers.forEach((c) => {
      try { c.abort(); } catch (_) {}
    });
    activeAbortControllers.clear();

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

    state.isSpeaking = false;
    notifyStatus();
  }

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

  // Limpiar automáticamente caché antigua de Piper (libera ~60 MB en el celular)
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
