/* ============================================================
   VIERNES MOBIL — Estado global, almacenamiento y utilidades
   Compatible con respaldos .json de Viernes PC
   ============================================================ */
(function () {
  'use strict';

  const DEFAULT_PROFILE = {
    name: 'Maxx',
    profession: 'Mantenimiento de parques',
    fact1: 'Ubicado en Plottier, Provincia de Neuquén, Argentina',
    fact2: '',
    fact3: ''
  };

  const DEFAULT_TTS_WORKER_URL = 'https://viernes-voz.maxxarias4194.workers.dev';

  const EDGE_VOICES = [
    { id: 'es-AR-ElenaNeural', label: 'Elena — Argentina (Recomendada)' },
    { id: 'es-ES-XimenaNeural', label: 'Ximena — España (Elegante)' },
    { id: 'es-MX-DaliaNeural', label: 'Dalia — México (Natural)' },
    { id: 'es-CO-SalomeNeural', label: 'Salomé — Colombia (Cálida)' },
    { id: 'es-UY-ValentinaNeural', label: 'Valentina — Uruguay (Rioplatense)' },
    { id: 'es-AR-TomasNeural', label: 'Tomás — Argentina (Masculina)' }
  ];

  const VALID_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-4-hydrogen',
    'gemini-3.8-flash',
    'gemini-2.5-flash'
  ];

  function safeJsonParse(str, fallback) {
    try {
      return str ? JSON.parse(str) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  let savedModel = localStorage.getItem('viernes_gemini_model') || 'gemini-3.5-flash-lite';
  if (!VALID_MODELS.includes(savedModel)) {
    savedModel = 'gemini-3.5-flash-lite';
    localStorage.setItem('viernes_gemini_model', savedModel);
  }

  const savedProfile = Object.assign(
    {},
    DEFAULT_PROFILE,
    safeJsonParse(localStorage.getItem('viernes_user_profile'), {})
  );

  const savedConvs = safeJsonParse(localStorage.getItem('viernes_conversations'), []);

  const state = {
    apiKey: localStorage.getItem('viernes_gemini_key') || '',
    model: savedModel,
    profile: savedProfile,
    conversations: Array.isArray(savedConvs) ? savedConvs : [],
    activeConvId: localStorage.getItem('viernes_active_conv') || null,
    selectedAvatarId: localStorage.getItem('viernes_selected_avatar') || 'holograma_esmeralda',
    voiceEnabled: localStorage.getItem('viernes_voice_enabled') !== 'false',
    autoGreet: localStorage.getItem('viernes_mobile_auto_greet') !== 'false',
    batterySaver: localStorage.getItem('viernes_mobile_battery_saver') !== 'false',
    voiceName: localStorage.getItem('viernes_mobile_voice_name') || '',
    edgeVoice: localStorage.getItem('viernes_mobile_edge_voice') || 'es-AR-ElenaNeural',
    ttsWorkerUrl: (localStorage.getItem('viernes_mobile_tts_worker_url') || DEFAULT_TTS_WORKER_URL).replace(/\/+$/, ''),
    lightsPin: localStorage.getItem('viernes_mobile_lights_pin') || '',
    voiceRate: parseFloat(localStorage.getItem('viernes_mobile_voice_rate') || '1.04') || 1.04,

    // Estados vivos
    isThinking: false,
    isStreaming: false,
    isSpeaking: false,
    isListening: false,
    isSuspended: false,
    stageMode: 'normal', // normal | compact | immersive
    activeAttachment: null,
    sessionDocuments: {},
    abortController: null,
    lastWeather: null,
    lastLightState: null,
    activeWeatherLoc: 'plottier'
  };

  function getGreetingByHour() {
    const hour = new Date().getHours();
    if (hour >= 4 && hour < 12) {
      return 'Buenos días señor, ¿en qué vamos a trabajar hoy?';
    } else if (hour >= 12 && hour < 20) {
      return 'Buenas tardes señor, ¿en qué vamos a trabajar hoy?';
    }
    return 'Buenas noches señor, ¿en qué vamos a trabajar hoy?';
  }

  function formatTime(date = new Date()) {
    return date.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  }

  function formatDateFriendly(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    if (d.toDateString() === now.toDateString()) {
      return 'Hoy ' + formatTime(d);
    }
    return d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    return (bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1) + ' ' + units[idx];
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderMarkdown(text) {
    if (!text) return '';
    let safe = escapeHtml(text);

    // Bloques de código ```
    safe = safe.replace(/```([\w-]*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
      return `<pre><code>${code.trim()}</code></pre>`;
    });

    // Código en línea
    safe = safe.replace(/`([^`\n]+)`/g, '<code>$1</code>');

    // Negritas e itálicas
    safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    safe = safe.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');

    // Enlaces https
    safe = safe.replace(
      /(https?:\/\/[^\s<]+)/g,
      '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>'
    );

    // Párrafos y listas simples
    const lines = safe.split('\n');
    let html = '';
    let inList = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^[-*•]\s+/.test(line)) {
        if (!inList) {
          html += '<ul>';
          inList = true;
        }
        html += `<li>${line.replace(/^[-*•]\s+/, '')}</li>`;
      } else {
        if (inList) {
          html += '</ul>';
          inList = false;
        }
        if (line) {
          html += `<p>${line}</p>`;
        }
      }
    }
    if (inList) html += '</ul>';
    return html || `<p>${safe}</p>`;
  }

  function saveConversations() {
    try {
      localStorage.setItem('viernes_conversations', JSON.stringify(state.conversations));
      if (state.activeConvId) {
        localStorage.setItem('viernes_active_conv', state.activeConvId);
      }
    } catch (e) {
      console.warn('No se pudo guardar en localStorage:', e);
    }
  }

  function getActiveConversation() {
    if (!state.activeConvId && state.conversations.length > 0) {
      state.activeConvId = state.conversations[0].id;
    }
    return state.conversations.find((c) => c.id === state.activeConvId) || null;
  }

  function getStorageStats() {
    let totalBytes = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      const v = localStorage.getItem(k) || '';
      totalBytes += (k.length + v.length) * 2;
    }
    const maxBytes = 5 * 1024 * 1024;
    const pct = Math.min(100, Math.round((totalBytes / maxBytes) * 100));
    return { totalBytes, maxBytes, pct };
  }

  let toastTimer = null;
  function showToast(msg, duration = 2600) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.remove('visible');
    }, duration);
  }

  window.Viernes = {
    state,
    DEFAULT_PROFILE,
    DEFAULT_TTS_WORKER_URL,
    EDGE_VOICES,
    VALID_MODELS,
    getGreetingByHour,
    formatTime,
    formatDateFriendly,
    formatBytes,
    escapeHtml,
    renderMarkdown,
    saveConversations,
    getActiveConversation,
    getStorageStats,
    showToast
  };
})();
