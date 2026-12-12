/* ============================================================
   VIERNES MOBIL — Orquestador Principal de Interfaz Móvil
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  let deferredInstallPrompt = null;
  let startupGreetingSpoken = false;

  // Referencias DOM
  const el = {};
  function cacheDom() {
    const ids = [
      'statusDot', 'statusSub', 'weatherChipText', 'btnWeatherChip',
      'avatarStage', 'stageCanvasWrap', 'btnCycleAvatar', 'btnToggleCompact',
      'btnToggleImmersive', 'btnToggleSuspend', 'immersiveCaption',
      'btnImmersiveMic', 'btnImmersiveVoice', 'btnExitImmersive',
      'apiKeyBanner', 'btnBannerConfig',
      'chatFeed', 'btnScrollBottom', 'quickChips',
      'attachmentBar', 'attachmentIcon', 'attachmentName', 'attachmentSize', 'btnRemoveAttachment',
      'attachPopover', 'btnAttachMenu', 'btnAttachCamera', 'btnAttachFile', 'cameraInput', 'fileInput',
      'userInput', 'btnVoiceToggle', 'btnMic', 'btnSend', 'sendBtnSvg',
      'drawerBackdrop', 'sideDrawer', 'btnOpenDrawer', 'btnCloseDrawer', 'btnNewChat',
      'searchConversationsInput', 'conversationsList', 'drawerModelLabel',
      'btnDrawerBoletas', 'btnDrawerLights', 'btnDrawerNews', 'btnDrawerWeather', 'btnDrawerProfile', 'btnDrawerMemory', 'btnInstallPwa',
      'btnOpenBoletas', 'btnOpenSettings',
      'weatherSheet', 'btnCloseWeatherSheet', 'weatherSheetLocation', 'weatherTemp', 'weatherCond',
      'weatherMetaGrid', 'weatherForecast', 'btnAskWeatherChat',
      'newsSheet', 'btnCloseNewsSheet', 'btnRefreshNews', 'newsSheetSub', 'newsSourcesLine', 'newsList', 'btnAskNewsChat',
      'lightsSheet', 'btnCloseLightsSheet', 'btnRefreshLight', 'lightPowerCard', 'lightBulbOrb',
      'lightStateTitle', 'lightStateDetail', 'btnLightPower', 'lightColorGrid', 'lightCustomColor',
      'btnLightSyncViernes', 'lightBrightnessRange', 'lightBrightnessVal', 'lightDiagText',
      'settingsSheet', 'btnCloseSettingsSheet', 'apiKeyInput', 'btnToggleKeyVis', 'modelSelect',
      'chkVoiceEnabled', 'chkAutoGreet', 'chkBatterySaver',
      'voiceSelect', 'voiceRateRange', 'voiceRateValue', 'ttsWorkerUrlInput', 'lightsPinInput',
      'btnTestVoice', 'btnSaveSettings',
      'profileSheet', 'btnCloseProfileSheet', 'profileName', 'profileProfession',
      'profileFact1', 'profileFact2', 'profileFact3', 'btnSaveProfile',
      'memorySheet', 'btnCloseMemorySheet', 'storageUsageLabel', 'storageBarFill',
      'btnExportMemory', 'btnTriggerImport', 'importFileInput'
    ];
    ids.forEach((id) => { el[id] = document.getElementById(id); });
  }

  /* ------------------------------------------------------------
     ESTADO VISUAL Y ESCENARIO HOLOGRÁFICO
     ------------------------------------------------------------ */
  function updateStatusUI() {
    if (!el.statusDot || !el.statusSub) return;

    el.statusDot.classList.remove('thinking', 'suspended');
    el.avatarStage.classList.toggle('suspended', state.isSuspended);
    el.btnToggleSuspend.classList.toggle('active', state.isSuspended);

    if (state.isSuspended) {
      el.statusDot.classList.add('suspended');
      el.statusSub.textContent = 'En suspensión';
      if (el.immersiveCaption) el.immersiveCaption.textContent = 'Suspendido. Toque para despertar.';
    } else if (state.isThinking || state.isStreaming) {
      el.statusDot.classList.add('thinking');
      el.statusSub.textContent = state.isStreaming ? 'Respondiendo...' : 'Pensando...';
      if (el.immersiveCaption) el.immersiveCaption.textContent = 'Procesando su solicitud, señor...';
    } else if (state.isSpeaking) {
      el.statusSub.textContent = 'Hablando';
    } else if (state.isListening) {
      el.statusSub.textContent = 'Escuchando...';
      if (el.immersiveCaption) el.immersiveCaption.textContent = 'Le escucho, señor...';
    } else {
      el.statusSub.textContent = 'En espera';
    }

    el.btnMic.classList.toggle('listening', state.isListening);
    if (el.btnImmersiveMic) el.btnImmersiveMic.classList.toggle('listening', state.isListening);

    el.btnVoiceToggle.classList.toggle('muted', !state.voiceEnabled);
    if (el.btnImmersiveVoice) el.btnImmersiveVoice.style.opacity = state.voiceEnabled ? '1' : '0.45';

    const busy = state.isThinking || state.isStreaming;
    el.btnSend.classList.toggle('stop-mode', busy);
    if (el.sendBtnSvg) {
      el.sendBtnSvg.innerHTML = busy
        ? '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"></rect>'
        : '<line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>';
    }

    if (el.apiKeyBanner) {
      el.apiKeyBanner.style.display = state.apiKey ? 'none' : 'flex';
    }
    if (el.drawerModelLabel) {
      el.drawerModelLabel.textContent = state.model;
    }
  }

  function setStageMode(mode) {
    state.stageMode = mode;
    el.avatarStage.setAttribute('data-mode', mode);
    setTimeout(() => V.avatar.resizeCanvas(), 280);
  }

  function toggleSuspension(forceState = null) {
    const next = forceState !== null ? !!forceState : !state.isSuspended;
    state.isSuspended = next;
    if (next) {
      V.voice.stopSpeaking();
      V.voice.stopListening();
      V.showToast('Viernes en suspensión');
    } else {
      V.showToast('Interfaz reactivada');
    }
    updateStatusUI();
  }

  /* ------------------------------------------------------------
     CONVERSACIONES Y RENDERIZADO DE MENSAJES
     ------------------------------------------------------------ */
  function createNewConversation(customTitle = null) {
    V.voice.stopSpeaking();
    const now = Date.now();
    const conv = {
      id: 'conv_' + now + '_' + Math.random().toString(36).slice(2, 6),
      title: customTitle || `Sesión ${new Date().toLocaleDateString('es-AR', { day: '2-digit', month: 'short' })}`,
      createdAt: now,
      updatedAt: now,
      summary: '',
      messages: [
        {
          role: 'assistant',
          content: V.getGreetingByHour(),
          time: V.formatTime()
        }
      ]
    };

    state.conversations.unshift(conv);
    state.activeConvId = conv.id;
    state.activeAttachment = null;
    updateAttachmentUI();
    V.saveConversations();
    renderActiveConversation();
    renderConversationsList();
    closeDrawer();
  }

  function switchConversation(id) {
    if (state.isThinking || state.isStreaming) stopGeneration();
    V.voice.stopSpeaking();
    state.activeConvId = id;
    state.activeAttachment = state.sessionDocuments[id] || null;
    updateAttachmentUI();
    V.saveConversations();
    renderActiveConversation();
    renderConversationsList();
    closeDrawer();
  }

  function deleteConversation(id, ev) {
    if (ev) ev.stopPropagation();
    const conv = state.conversations.find((c) => c.id === id);
    if (!confirm(`¿Eliminar "${conv ? conv.title : 'esta sesión'}" de forma permanente?`)) return;

    state.conversations = state.conversations.filter((c) => c.id !== id);
    if (state.activeConvId === id) {
      state.activeConvId = state.conversations[0]?.id || null;
    }
    if (!state.conversations.length) {
      createNewConversation();
    } else {
      V.saveConversations();
      renderActiveConversation();
      renderConversationsList();
    }
  }

  function appendMessageDOM(role, content, time, opts = {}) {
    const row = document.createElement('div');
    row.className = `msg-row ${role}${opts.isError ? ' error' : ''}`;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';

    if (opts.imagePreviewUrl) {
      const img = document.createElement('img');
      img.src = opts.imagePreviewUrl;
      img.className = 'msg-img-thumb';
      img.alt = 'Imagen adjunta';
      bubble.appendChild(img);
    }

    const badgeSlot = document.createElement('div');
    badgeSlot.className = 'msg-badge-slot';
    bubble.appendChild(badgeSlot);

    const body = document.createElement('div');
    body.className = 'msg-body';
    if (opts.isLoading) {
      body.innerHTML = '<div class="typing-dots"><span></span><span></span><span></span></div>';
    } else {
      body.innerHTML = role === 'assistant' ? V.renderMarkdown(content) : `<p>${V.escapeHtml(content)}</p>`;
    }
    bubble.appendChild(body);

    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = `${role === 'user' ? (state.profile.name || 'Maxx') : 'Viernes'} • ${time || V.formatTime()}`;

    row.appendChild(bubble);
    row.appendChild(meta);
    el.chatFeed.appendChild(row);
    scrollToBottom(true);

    return { row, bubble, body, badgeSlot };
  }

  function renderActiveConversation() {
    const conv = V.getActiveConversation();
    el.chatFeed.innerHTML = '';
    if (!conv) return;
    conv.messages.forEach((m) => {
      appendMessageDOM(m.role, m.content, m.time);
    });
    scrollToBottom(true);
  }

  function renderConversationsList() {
    const q = (el.searchConversationsInput?.value || '').trim().toLowerCase();
    el.conversationsList.innerHTML = '';

    const list = q
      ? state.conversations.filter((c) =>
          (c.title || '').toLowerCase().includes(q) ||
          c.messages.some((m) => (m.content || '').toLowerCase().includes(q))
        )
      : state.conversations;

    if (!list.length) {
      el.conversationsList.innerHTML = '<p class="helper-text" style="text-align:center;padding:18px;">Sin conversaciones encontradas.</p>';
      return;
    }

    list.forEach((c) => {
      const item = document.createElement('div');
      item.className = 'conv-item' + (c.id === state.activeConvId ? ' active' : '');
      item.addEventListener('click', () => switchConversation(c.id));

      item.innerHTML = `
        <div class="conv-info">
          <div class="conv-title">${V.escapeHtml(c.title || 'Conversación')}</div>
          <div class="conv-meta">${V.formatDateFriendly(c.updatedAt || c.createdAt)} • ${c.messages.length} msgs</div>
        </div>
      `;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'conv-del-btn';
      delBtn.textContent = '🗑';
      delBtn.setAttribute('aria-label', 'Eliminar sesión');
      delBtn.addEventListener('click', (e) => deleteConversation(c.id, e));

      item.appendChild(delBtn);
      el.conversationsList.appendChild(item);
    });
  }

  function scrollToBottom(force = false) {
    if (!el.chatFeed) return;
    const nearBottom = el.chatFeed.scrollHeight - el.chatFeed.scrollTop - el.chatFeed.clientHeight < 140;
    if (force || nearBottom) {
      el.chatFeed.scrollTop = el.chatFeed.scrollHeight;
    }
  }

  /* ------------------------------------------------------------
     ENVÍO DE MENSAJES Y STREAMING GEMINI
     ------------------------------------------------------------ */
  function stopGeneration() {
    if (state.abortController) {
      try { state.abortController.abort(); } catch (_) {}
      state.abortController = null;
    }
    state.isThinking = false;
    state.isStreaming = false;
    V.voice.stopSpeaking();
    updateStatusUI();
  }

  async function handleUserSend(overrideText = null) {
    if (overrideText === null && (state.isThinking || state.isStreaming)) {
      stopGeneration();
      return;
    }

    if (state.isSuspended) {
      toggleSuspension(false);
    }

    V.voice.unlockAudio();
    V.voice.stopSpeaking();
    V.voice.stopListening();

    const rawText = overrideText !== null ? String(overrideText).trim() : el.userInput.value.trim();
    const activeDoc = state.activeAttachment;

    if (!rawText && !activeDoc) return;

    const finalUserText = rawText || `Analiza este archivo adjunto («${activeDoc.name}») y dame un resumen claro.`;

    // Atajo directo a Boletas o Panel de Noticias si el usuario lo pide
    const preIntent = V.realtime.detectIntent(finalUserText);
    if (preIntent && preIntent.type === 'boletas') {
      if (overrideText === null) {
        el.userInput.value = '';
        autoResizeInput();
      }
      V.boletas.open();
      V.voice.speakText('Abriendo el estudio de boletas, señor.');
      return;
    }
    if (preIntent && preIntent.type === 'news' && preIntent.openPanel) {
      if (overrideText === null) {
        el.userInput.value = '';
        autoResizeInput();
      }
      openNewsSheet(preIntent.scope === 'all' ? 'local' : preIntent.scope);
      V.voice.speakText('Abriendo el panel de noticias en tiempo real, señor.');
      return;
    }
    if (preIntent && preIntent.type === 'lights' && preIntent.openPanel) {
      if (overrideText === null) {
        el.userInput.value = '';
        autoResizeInput();
      }
      openLightsSheet();
      V.voice.speakText('Abriendo el control de iluminación, señor.');
      return;
    }

    if (!state.apiKey) {
      V.showToast('Configure primero su llave de Google Gemini');
      openSettingsSheet();
      return;
    }

    if (overrideText === null) {
      el.userInput.value = '';
      autoResizeInput();
    }

    let conv = V.getActiveConversation();
    if (!conv) {
      createNewConversation();
      conv = V.getActiveConversation();
    }

    // Renombrar sesión con el primer mensaje real del usuario
    if (conv.messages.length <= 1 && finalUserText.length > 2) {
      conv.title = finalUserText.slice(0, 36) + (finalUserText.length > 36 ? '…' : '');
      renderConversationsList();
    }

    const nowTime = V.formatTime();
    conv.messages.push({ role: 'user', content: finalUserText, time: nowTime });
    conv.updatedAt = Date.now();
    V.saveConversations();

    const imgPreview = (activeDoc && activeDoc.category === 'image')
      ? `data:${activeDoc.mimeType};base64,${activeDoc.base64Data}`
      : null;

    appendMessageDOM('user', finalUserText, nowTime, { imagePreviewUrl: imgPreview });

    // Limpiar adjunto de la barra tras enviarlo (permanece en memoria si se requiere)
    if (activeDoc) {
      state.activeAttachment = null;
      updateAttachmentUI();
    }

    const aiMsg = appendMessageDOM('assistant', '', V.formatTime(), { isLoading: true });
    state.isThinking = true;
    state.isStreaming = false;
    updateStatusUI();

    try {
      let pendingRenderText = '';
      let renderScheduled = false;
      const flushStreamRender = () => {
        renderScheduled = false;
        if (!pendingRenderText) return;
        aiMsg.body.innerHTML = V.renderMarkdown(pendingRenderText);
        if (state.stageMode === 'immersive' && el.immersiveCaption) {
          el.immersiveCaption.textContent = pendingRenderText.slice(-140);
        }
        scrollToBottom();
      };

      const fullText = await V.gemini.streamChat(finalUserText, {
        activeDoc,
        onRealtimeBadge: (html) => {
          aiMsg.badgeSlot.innerHTML = html;
          scrollToBottom();
        },
        onFirstToken: () => {
          state.isThinking = false;
          state.isStreaming = true;
          updateStatusUI();
        },
        onChunk: (chunk, accumulated) => {
          pendingRenderText = accumulated;
          if (!renderScheduled) {
            renderScheduled = true;
            requestAnimationFrame(flushStreamRender);
          }
          V.voice.feedStreamingChunk(chunk);
        }
      });

      V.voice.flushStreamingSpeech();
      const finalReply = fullText.trim() || 'A su disposición, señor.';
      aiMsg.body.innerHTML = V.renderMarkdown(finalReply);

      conv.messages.push({ role: 'assistant', content: finalReply, time: V.formatTime() });
      conv.updatedAt = Date.now();
      V.saveConversations();

      if (conv.messages.length > 8 && conv.messages.length % 4 === 0) {
        V.gemini.maybeSummarizeOldContext(conv);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        aiMsg.body.innerHTML = '<p><em>Generación detenida.</em></p>';
      } else {
        aiMsg.row.classList.add('error');
        let friendly = `No pude completar la consulta (${err.message}).`;
        if (err.httpStatus === 401 || err.httpStatus === 403) {
          friendly = 'Señor, la llave de Google Gemini fue rechazada. Verifique que sea válida en Ajustes.';
        } else if (err.httpStatus === 429) {
          friendly = 'Se alcanzó temporalmente el límite de cuota de Gemini. Intente nuevamente en unos segundos.';
        }
        aiMsg.body.innerHTML = `<p>${V.escapeHtml(friendly)}</p>`;
      }
    } finally {
      state.isThinking = false;
      state.isStreaming = false;
      state.abortController = null;
      updateStatusUI();
      scrollToBottom();
    }
  }

  /* ------------------------------------------------------------
     ADJUNTOS MULTIMODALES (CÁMARA / FOTO / PDF / TEXTO)
     ------------------------------------------------------------ */
  function updateAttachmentUI() {
    if (state.activeAttachment) {
      el.attachmentBar.style.display = 'flex';
      el.attachmentName.textContent = state.activeAttachment.name;
      el.attachmentSize.textContent = state.activeAttachment.formattedSize;
      el.attachmentIcon.textContent = state.activeAttachment.category === 'image' ? '🖼️' : (state.activeAttachment.category === 'pdf' ? '📄' : '📝');
    } else {
      el.attachmentBar.style.display = 'none';
    }
  }

  function handleIncomingFile(file) {
    if (!file) return;
    const MAX = 15 * 1024 * 1024;
    if (file.size > MAX) {
      V.showToast('El archivo supera el límite de 15 MB.');
      return;
    }

    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    const isImage = file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|heic)$/i.test(file.name);
    const isText = file.type.startsWith('text/') || /\.(txt|md|csv|json|xml|html|css|js|py|log)$/i.test(file.name);

    if (!isPdf && !isImage && !isText) {
      V.showToast('Formato no compatible. Use imagen, PDF o texto.');
      return;
    }

    const reader = new FileReader();
    if (isPdf || isImage) {
      reader.onload = () => {
        const base64 = String(reader.result || '').split(',')[1];
        const mime = file.type || (isPdf ? 'application/pdf' : 'image/jpeg');
        state.activeAttachment = {
          name: file.name,
          size: file.size,
          formattedSize: V.formatBytes(file.size),
          category: isPdf ? 'pdf' : 'image',
          mimeType: mime,
          base64Data: base64,
          textContent: null
        };
        const conv = V.getActiveConversation();
        if (conv) state.sessionDocuments[conv.id] = state.activeAttachment;
        updateAttachmentUI();
        V.showToast(`Adjunto listo: ${file.name}`);
      };
      reader.readAsDataURL(file);
    } else {
      reader.onload = () => {
        state.activeAttachment = {
          name: file.name,
          size: file.size,
          formattedSize: V.formatBytes(file.size),
          category: 'text',
          mimeType: 'text/plain',
          base64Data: null,
          textContent: String(reader.result || '')
        };
        const conv = V.getActiveConversation();
        if (conv) state.sessionDocuments[conv.id] = state.activeAttachment;
        updateAttachmentUI();
        V.showToast(`Texto listo: ${file.name}`);
      };
      reader.readAsText(file, 'utf-8');
    }
  }

  /* ------------------------------------------------------------
     CLIMA SHEET + CHIP SUPERIOR
     ------------------------------------------------------------ */
  async function loadWeatherUI(locKey = 'plottier', silent = false) {
    state.activeWeatherLoc = locKey;
    document.querySelectorAll('.loc-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.loc === locKey);
    });

    if (!silent) {
      el.weatherCond.textContent = locKey === 'gps' ? 'Obteniendo ubicación GPS...' : 'Consultando Open-Meteo...';
    }

    try {
      const w = await V.realtime.getWeather(locKey);
      state.lastWeather = w;

      const shortCity = w.ubicacion.split(',')[0];
      if (el.weatherChipText) el.weatherChipText.textContent = `${shortCity} • ${w.temperatura}`;
      if (el.weatherSheetLocation) el.weatherSheetLocation.textContent = w.ubicacion;
      if (el.weatherTemp) el.weatherTemp.textContent = w.temperatura;
      if (el.weatherCond) el.weatherCond.textContent = `${w.condicion} • Sensación ${w.sensacion_termica}`;

      if (el.weatherMetaGrid) {
        el.weatherMetaGrid.innerHTML = `
          <div class="weather-meta-cell">💨 Viento<br><strong>${V.escapeHtml(w.viento)}</strong></div>
          <div class="weather-meta-cell">💧 Humedad<br><strong>${V.escapeHtml(w.humedad)}</strong></div>
          <div class="weather-meta-cell">🌡️ Hoy<br><strong>${V.escapeHtml(w.hoy_min)} / ${V.escapeHtml(w.hoy_max)}</strong></div>
          <div class="weather-meta-cell">🌧️ Lluvia<br><strong>${V.escapeHtml(w.precipitacion)}</strong></div>
        `;
      }

      if (el.weatherForecast) {
        el.weatherForecast.innerHTML = (w.pronostico_extendido || []).map((d) => `
          <div class="forecast-row">
            <span>${V.escapeHtml(d.fecha)}</span>
            <span>${V.escapeHtml(d.condicion)}</span>
            <strong>${V.escapeHtml(d.min)} / ${V.escapeHtml(d.max)}</strong>
          </div>
        `).join('');
      }
    } catch (err) {
      if (!silent) {
        el.weatherCond.textContent = err.message || 'No se pudo cargar el clima.';
        V.showToast(err.message || 'Error consultando clima');
      }
    }
  }

  /* ------------------------------------------------------------
     NOTICIAS SHEET (LOCALES / NACIONALES / MUNDO)
     ------------------------------------------------------------ */
  let activeNewsCat = 'local';

  function openNewsSheet(cat = activeNewsCat) {
    if (!el.newsSheet) return;
    el.newsSheet.classList.add('active');
    loadNewsUI(cat, false);
  }

  async function loadNewsUI(cat = 'local', forceRefresh = false) {
    activeNewsCat = ['local', 'nacional', 'internacional'].includes(cat) ? cat : 'local';
    document.querySelectorAll('.news-cat-pill').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.cat === activeNewsCat);
    });

    const catSub = {
      local: 'Plottier Informa • Top Noticias • LM Neuquén • Río Negro',
      nacional: 'C5N • La Nación • A24 • Infobae',
      internacional: 'CNN en Español • BBC Mundo • DW • France 24'
    };
    if (el.newsSheetSub) el.newsSheetSub.textContent = catSub[activeNewsCat] || '';
    if (el.newsSourcesLine) el.newsSourcesLine.textContent = 'Actualizando titulares desde portales...';
    if (el.newsList) {
      el.newsList.innerHTML = '<div class="news-empty">⏳ Cargando noticias en tiempo real...</div>';
    }

    try {
      const data = await V.realtime.getNews(activeNewsCat, { forceRefresh });
      const items = data.items || [];
      const activeSrc = (data.sourcesActive || []).join(' • ');
      const updatedTime = data.updatedAt ? V.formatTime(new Date(data.updatedAt)) : V.formatTime();

      if (el.newsSourcesLine) {
        el.newsSourcesLine.textContent = activeSrc
          ? `Actualizado ${updatedTime} • Fuentes activas: ${activeSrc}`
          : `Actualizado ${updatedTime}`;
      }

      if (!items.length) {
        if (el.newsList) {
          el.newsList.innerHTML = '<div class="news-empty">No se recibieron titulares en este momento. Toque 🔄 para reintentar.</div>';
        }
        return;
      }

      if (el.newsList) {
        el.newsList.innerHTML = items.map((it) => {
          const timeLbl = V.realtime.formatNewsTime(it.publishedAt);
          const safeLink = /^https?:\/\//i.test(it.link || '') ? it.link : '#';
          const summaryHtml = it.summary
            ? `<p class="news-summary">${V.escapeHtml(it.summary)}</p>`
            : '';
          return `
            <a class="news-card" href="${V.escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer">
              <div class="news-card-meta">
                <span class="news-source-badge">${V.escapeHtml(it.source || 'Portal')}</span>
                <span class="news-time">${V.escapeHtml(timeLbl)}</span>
              </div>
              <h4 class="news-title">${V.escapeHtml(it.title)}</h4>
              ${summaryHtml}
            </a>
          `;
        }).join('');
      }
    } catch (err) {
      if (el.newsSourcesLine) el.newsSourcesLine.textContent = 'No se pudo conectar con los portales.';
      if (el.newsList) {
        el.newsList.innerHTML = `<div class="news-empty">⚠️ ${V.escapeHtml(err.message || 'Error al cargar noticias')}<br><small>Verifique conexión y que el Worker tenga la versión de noticias desplegada.</small></div>`;
      }
    }
  }

  /* ------------------------------------------------------------
     CONTROL DE LUZ INTELIGENTE SHEET (TUYA / NEXXT)
     ------------------------------------------------------------ */
  let lightBusy = false;

  function renderLightColorGrid() {
    if (!el.lightColorGrid || el.lightColorGrid.childElementCount > 0) return;
    const presets = V.realtime.LIGHT_COLOR_PRESETS || [];
    el.lightColorGrid.innerHTML = '';
    presets.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'light-color-btn';
      btn.innerHTML = `<span class="light-color-dot" style="background:${p.hex};"></span><span>${V.escapeHtml(p.name)}</span>`;
      btn.addEventListener('click', () => sendLightCommand({ color: p.id }));
      el.lightColorGrid.appendChild(btn);
    });
  }

  function applyLightStateUI(st) {
    if (!st) return;
    const isOn = Boolean(st.on);
    if (el.lightPowerCard) el.lightPowerCard.classList.toggle('is-on', isOn);
    if (el.btnLightPower) el.btnLightPower.textContent = isOn ? 'Apagar' : 'Encender';
    if (el.lightStateTitle) el.lightStateTitle.textContent = isOn ? 'Luz Encendida' : 'Luz Apagada';

    const modeTxt = st.workMode === 'colour'
      ? `Modo color • Brillo ${st.brightnessPct || 100}%`
      : `Modo blanco • Brillo ${st.brightnessPct || 100}%`;
    if (el.lightStateDetail) el.lightStateDetail.textContent = isOn ? modeTxt : 'Toque Encender o elija un color';

    if (el.lightBulbOrb) {
      if (isOn) {
        const glow = st.workMode === 'colour' ? (st.hex || '#00ff66') : '#fde68a';
        el.lightBulbOrb.style.borderColor = glow;
        el.lightBulbOrb.style.boxShadow = `0 0 18px ${glow}88`;
        el.lightBulbOrb.style.background = `${glow}26`;
      } else {
        el.lightBulbOrb.style.borderColor = 'rgba(255,255,255,0.14)';
        el.lightBulbOrb.style.boxShadow = 'none';
        el.lightBulbOrb.style.background = 'rgba(255,255,255,0.07)';
      }
    }

    if (el.lightBrightnessRange && st.brightnessPct) {
      el.lightBrightnessRange.value = st.brightnessPct;
    }
    if (el.lightBrightnessVal && st.brightnessPct) {
      el.lightBrightnessVal.textContent = `${st.brightnessPct}%`;
    }
    if (el.lightCustomColor && st.workMode === 'colour' && /^#[0-9a-f]{6}$/i.test(st.hex || '')) {
      el.lightCustomColor.value = st.hex;
    }
  }

  function setLightDiag(msg, isWarn = false) {
    if (!el.lightDiagText) return;
    el.lightDiagText.textContent = msg;
    el.lightDiagText.style.color = isWarn ? '#fde68a' : 'var(--theme-soft)';
  }

  async function refreshLightStatus() {
    setLightDiag('Consultando estado actual de la lámpara...');
    try {
      const res = await V.realtime.getLightsStatus();
      if (res && res.state) {
        applyLightStateUI(res.state);
        setLightDiag('✓ Conectada con Tuya / Nexxt en tiempo real');
      }
    } catch (err) {
      if (el.lightStateTitle) el.lightStateTitle.textContent = 'Sin conexión';
      if (el.lightStateDetail) el.lightStateDetail.textContent = err.message || 'Revise configuración';
      setLightDiag(`⚠️ ${err.message || 'No se pudo consultar la lámpara'}`, true);
    }
  }

  async function sendLightCommand(payload) {
    if (lightBusy) return;
    lightBusy = true;
    setLightDiag('Enviando comando...');
    try {
      const res = await V.realtime.controlLights(payload);
      if (res && res.state) applyLightStateUI(res.state);
      setLightDiag(`✓ ${res.detail || 'Comando aplicado'}`);
      V.showToast(res.detail || 'Luz actualizada', 1800);
    } catch (err) {
      setLightDiag(`⚠️ ${err.message || 'Error al controlar la luz'}`, true);
      V.showToast(err.message || 'Error en control de luz');
    } finally {
      lightBusy = false;
    }
  }

  function openLightsSheet() {
    if (!el.lightsSheet) return;
    renderLightColorGrid();
    if (state.lastLightState) applyLightStateUI(state.lastLightState);
    el.lightsSheet.classList.add('active');
    refreshLightStatus();
  }

  /* ------------------------------------------------------------
     DRAWER Y SHEETS
     ------------------------------------------------------------ */
  function openDrawer() {
    renderConversationsList();
    el.drawerBackdrop.classList.add('active');
    el.sideDrawer.classList.add('active');
  }
  function closeDrawer() {
    el.drawerBackdrop.classList.remove('active');
    el.sideDrawer.classList.remove('active');
  }

  function openSettingsSheet() {
    el.apiKeyInput.value = state.apiKey;
    el.modelSelect.value = state.model;
    el.chkVoiceEnabled.checked = state.voiceEnabled;
    el.chkAutoGreet.checked = state.autoGreet;
    el.chkBatterySaver.checked = state.batterySaver;
    el.voiceRateRange.value = state.voiceRate;
    el.voiceRateValue.textContent = `${state.voiceRate.toFixed(2)}x`;
    if (el.ttsWorkerUrlInput) {
      el.ttsWorkerUrlInput.value = state.ttsWorkerUrl || V.DEFAULT_TTS_WORKER_URL;
    }
    if (el.lightsPinInput) {
      el.lightsPinInput.value = state.lightsPin || '';
    }
    V.voice.loadVoices();
    V.theme.renderInterfaceColorPalette();
    V.avatar.renderAvatarPickerGrid();
    el.settingsSheet.classList.add('active');
  }

  function openProfileSheet() {
    el.profileName.value = state.profile.name || 'Maxx';
    el.profileProfession.value = state.profile.profession || '';
    el.profileFact1.value = state.profile.fact1 || '';
    el.profileFact2.value = state.profile.fact2 || '';
    el.profileFact3.value = state.profile.fact3 || '';
    el.profileSheet.classList.add('active');
  }

  function openMemorySheet() {
    const stats = V.getStorageStats();
    el.storageUsageLabel.textContent = `${V.formatBytes(stats.totalBytes)} / 5 MB (${stats.pct}%)`;
    el.storageBarFill.style.width = `${Math.max(3, stats.pct)}%`;
    el.memorySheet.classList.add('active');
  }

  function exportMemoryBackup() {
    const backup = {
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: state.profile,
      model: state.model,
      activeConvId: state.activeConvId,
      conversations: state.conversations
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const d = new Date();
    const dateStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `Viernes_Memoria_${state.profile.name || 'Maxx'}_${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    V.showToast('Respaldo .json exportado');
  }

  function autoResizeInput() {
    el.userInput.style.height = 'auto';
    el.userInput.style.height = Math.min(110, el.userInput.scrollHeight) + 'px';
  }

  /* ------------------------------------------------------------
     REGISTRO DE EVENTOS
     ------------------------------------------------------------ */
  function bindEvents() {
    // Top bar
    el.btnOpenDrawer.addEventListener('click', openDrawer);
    el.btnCloseDrawer.addEventListener('click', closeDrawer);
    el.drawerBackdrop.addEventListener('click', closeDrawer);
    el.btnOpenBoletas.addEventListener('click', () => V.boletas.open());
    el.btnOpenSettings.addEventListener('click', openSettingsSheet);
    el.btnBannerConfig.addEventListener('click', openSettingsSheet);

    el.btnWeatherChip.addEventListener('click', () => {
      el.weatherSheet.classList.add('active');
      loadWeatherUI(state.activeWeatherLoc);
    });

    // Escenario avatar
    el.btnCycleAvatar.addEventListener('click', () => V.avatar.cycleAvatar());
    el.btnToggleCompact.addEventListener('click', () => {
      setStageMode(state.stageMode === 'compact' ? 'normal' : 'compact');
    });
    el.btnToggleImmersive.addEventListener('click', () => {
      setStageMode(state.stageMode === 'immersive' ? 'normal' : 'immersive');
    });
    el.btnExitImmersive.addEventListener('click', () => setStageMode('normal'));
    el.btnToggleSuspend.addEventListener('click', () => toggleSuspension());

    el.stageCanvasWrap.addEventListener('click', () => {
      if (state.isSuspended) {
        toggleSuspension(false);
        return;
      }
      if (state.stageMode === 'compact') {
        setStageMode('normal');
      } else if (state.stageMode === 'normal') {
        setStageMode('immersive');
      }
    });

    // Micrófono (dock + inmersivo)
    const triggerMic = () => {
      if (state.isSuspended) toggleSuspension(false);
      V.voice.startListening(
        (finalText) => {
          if (state.stageMode === 'immersive' && el.immersiveCaption) {
            el.immersiveCaption.textContent = `«${finalText}»`;
          }
          handleUserSend(finalText);
        },
        (interim) => {
          if (state.stageMode === 'immersive' && el.immersiveCaption) {
            el.immersiveCaption.textContent = interim;
          } else {
            el.userInput.value = interim;
            autoResizeInput();
          }
        }
      );
    };
    el.btnMic.addEventListener('click', triggerMic);
    el.btnImmersiveMic.addEventListener('click', triggerMic);

    // Voz ON/OFF
    const toggleVoice = () => {
      state.voiceEnabled = !state.voiceEnabled;
      localStorage.setItem('viernes_voice_enabled', String(state.voiceEnabled));
      if (!state.voiceEnabled) V.voice.stopSpeaking();
      updateStatusUI();
      V.showToast(state.voiceEnabled ? 'Voz activada' : 'Voz silenciada');
    };
    el.btnVoiceToggle.addEventListener('click', toggleVoice);
    el.btnImmersiveVoice.addEventListener('click', toggleVoice);

    // Composer y teclado móvil
    el.btnSend.addEventListener('click', () => handleUserSend());
    el.userInput.addEventListener('input', autoResizeInput);
    el.userInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 640) {
        e.preventDefault();
        handleUserSend();
      }
    });

    // Auto-compactar avatar al abrir teclado en pantallas pequeñas
    el.userInput.addEventListener('focus', () => {
      if (state.stageMode === 'normal' && window.innerHeight < 780) {
        setStageMode('compact');
      }
      setTimeout(() => scrollToBottom(true), 250);
    });

    // Menú adjuntar
    el.btnAttachMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = el.attachPopover.style.display === 'flex';
      el.attachPopover.style.display = open ? 'none' : 'flex';
    });
    document.addEventListener('click', () => {
      if (el.attachPopover) el.attachPopover.style.display = 'none';
    });
    el.btnAttachCamera.addEventListener('click', () => el.cameraInput.click());
    el.btnAttachFile.addEventListener('click', () => el.fileInput.click());
    el.cameraInput.addEventListener('change', () => {
      if (el.cameraInput.files?.[0]) handleIncomingFile(el.cameraInput.files[0]);
      el.cameraInput.value = '';
    });
    el.fileInput.addEventListener('change', () => {
      if (el.fileInput.files?.[0]) handleIncomingFile(el.fileInput.files[0]);
      el.fileInput.value = '';
    });
    el.btnRemoveAttachment.addEventListener('click', () => {
      state.activeAttachment = null;
      updateAttachmentUI();
    });

    // Scroll FAB
    el.chatFeed.addEventListener('scroll', () => {
      const dist = el.chatFeed.scrollHeight - el.chatFeed.scrollTop - el.chatFeed.clientHeight;
      el.btnScrollBottom.classList.toggle('visible', dist > 160);
    });
    el.btnScrollBottom.addEventListener('click', () => scrollToBottom(true));

    // Chips rápidos
    el.quickChips.addEventListener('click', (e) => {
      const btn = e.target.closest('.quick-chip');
      if (!btn) return;
      const act = btn.dataset.action;
      if (act === 'boletas') V.boletas.open();
      else if (act === 'lights') openLightsSheet();
      else if (act === 'news') openNewsSheet(activeNewsCat);
      else if (act === 'weather') {
        el.weatherSheet.classList.add('active');
        loadWeatherUI('plottier');
      } else if (act === 'weather-gps') {
        el.weatherSheet.classList.add('active');
        loadWeatherUI('gps');
      } else if (act === 'youtube') {
        const q = prompt('¿Qué canción o video desea buscar en YouTube?');
        if (q !== null) {
          const url = q.trim()
            ? `https://m.youtube.com/results?search_query=${encodeURIComponent(q.trim())}`
            : 'https://m.youtube.com';
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      } else if (act === 'profile') {
        openProfileSheet();
      }
    });

    // Drawer acciones
    el.btnNewChat.addEventListener('click', () => createNewConversation());
    el.searchConversationsInput.addEventListener('input', renderConversationsList);
    el.btnDrawerBoletas.addEventListener('click', () => { closeDrawer(); V.boletas.open(); });
    if (el.btnDrawerLights) el.btnDrawerLights.addEventListener('click', () => { closeDrawer(); openLightsSheet(); });
    if (el.btnDrawerNews) el.btnDrawerNews.addEventListener('click', () => { closeDrawer(); openNewsSheet(activeNewsCat); });
    el.btnDrawerWeather.addEventListener('click', () => { closeDrawer(); el.weatherSheet.classList.add('active'); loadWeatherUI(state.activeWeatherLoc); });
    el.btnDrawerProfile.addEventListener('click', () => { closeDrawer(); openProfileSheet(); });
    el.btnDrawerMemory.addEventListener('click', () => { closeDrawer(); openMemorySheet(); });

    // Clima Sheet
    el.btnCloseWeatherSheet.addEventListener('click', () => el.weatherSheet.classList.remove('active'));
    el.weatherSheet.addEventListener('click', (e) => { if (e.target === el.weatherSheet) el.weatherSheet.classList.remove('active'); });
    document.querySelectorAll('.loc-pill').forEach((btn) => {
      btn.addEventListener('click', () => loadWeatherUI(btn.dataset.loc));
    });
    el.btnAskWeatherChat.addEventListener('click', () => {
      el.weatherSheet.classList.remove('active');
      const promptTxt = state.activeWeatherLoc === 'gps'
        ? '¿Cómo está el clima ahora en mi ubicación GPS?'
        : `¿Cómo está el clima ahora en ${state.activeWeatherLoc}?`;
      handleUserSend(promptTxt);
    });

    // Noticias Sheet
    if (el.btnCloseNewsSheet) el.btnCloseNewsSheet.addEventListener('click', () => el.newsSheet.classList.remove('active'));
    if (el.newsSheet) el.newsSheet.addEventListener('click', (e) => { if (e.target === el.newsSheet) el.newsSheet.classList.remove('active'); });
    if (el.btnRefreshNews) el.btnRefreshNews.addEventListener('click', () => loadNewsUI(activeNewsCat, true));
    document.querySelectorAll('.news-cat-pill').forEach((btn) => {
      btn.addEventListener('click', () => loadNewsUI(btn.dataset.cat, false));
    });
    if (el.btnAskNewsChat) {
      el.btnAskNewsChat.addEventListener('click', () => {
        el.newsSheet.classList.remove('active');
        const prompts = {
          local: 'Dame un resumen hablado de las últimas noticias locales de Plottier y Neuquén.',
          nacional: 'Dame un resumen hablado de las últimas noticias nacionales de Argentina.',
          internacional: 'Dame un resumen hablado de las últimas noticias internacionales.'
        };
        handleUserSend(prompts[activeNewsCat] || prompts.local);
      });
    }

    // Control de Luz Sheet
    if (el.btnCloseLightsSheet) el.btnCloseLightsSheet.addEventListener('click', () => el.lightsSheet.classList.remove('active'));
    if (el.lightsSheet) el.lightsSheet.addEventListener('click', (e) => { if (e.target === el.lightsSheet) el.lightsSheet.classList.remove('active'); });
    if (el.btnRefreshLight) el.btnRefreshLight.addEventListener('click', refreshLightStatus);
    if (el.btnLightPower) {
      el.btnLightPower.addEventListener('click', () => {
        const nextAction = state.lastLightState && state.lastLightState.on ? 'off' : 'on';
        sendLightCommand({ action: nextAction });
      });
    }
    document.querySelectorAll('[data-light-color]').forEach((btn) => {
      btn.addEventListener('click', () => sendLightCommand({ color: btn.dataset.lightColor }));
    });
    if (el.lightCustomColor) {
      el.lightCustomColor.addEventListener('change', (e) => {
        if (e.target.value) sendLightCommand({ color: e.target.value });
      });
    }
    if (el.btnLightSyncViernes) {
      el.btnLightSyncViernes.addEventListener('click', () => {
        const hex = (V.theme && V.theme.current && V.theme.current.hex) ? V.theme.current.hex : '#00ff66';
        sendLightCommand({ color: hex });
      });
    }
    if (el.lightBrightnessRange) {
      el.lightBrightnessRange.addEventListener('input', () => {
        if (el.lightBrightnessVal) el.lightBrightnessVal.textContent = `${el.lightBrightnessRange.value}%`;
      });
      el.lightBrightnessRange.addEventListener('change', () => {
        sendLightCommand({ brightness: parseInt(el.lightBrightnessRange.value, 10) || 100 });
      });
    }

    // Ajustes Sheet
    el.btnCloseSettingsSheet.addEventListener('click', () => el.settingsSheet.classList.remove('active'));
    el.settingsSheet.addEventListener('click', (e) => { if (e.target === el.settingsSheet) el.settingsSheet.classList.remove('active'); });
    el.btnToggleKeyVis.addEventListener('click', () => {
      const isPass = el.apiKeyInput.type === 'password';
      el.apiKeyInput.type = isPass ? 'text' : 'password';
      el.btnToggleKeyVis.textContent = isPass ? 'Ocultar' : 'Ver';
    });
    el.voiceRateRange.addEventListener('input', () => {
      const val = parseFloat(el.voiceRateRange.value) || 1.02;
      el.voiceRateValue.textContent = `${val.toFixed(2)}x`;
    });

    el.btnTestVoice.addEventListener('click', () => {
      V.voice.unlockAudio();
      state.edgeVoice = el.voiceSelect ? (el.voiceSelect.value || 'es-AR-ElenaNeural') : state.edgeVoice;
      if (el.ttsWorkerUrlInput && el.ttsWorkerUrlInput.value.trim()) {
        state.ttsWorkerUrl = el.ttsWorkerUrlInput.value.trim().replace(/\/+$/, '');
      }
      state.voiceRate = parseFloat(el.voiceRateRange.value) || 1.04;
      const prev = state.voiceEnabled;
      state.voiceEnabled = true;
      V.voice.speakText(V.getGreetingByHour());
      state.voiceEnabled = prev;
    });
    el.btnSaveSettings.addEventListener('click', () => {
      state.apiKey = el.apiKeyInput.value.trim();
      state.model = el.modelSelect.value;
      state.voiceEnabled = el.chkVoiceEnabled.checked;
      state.autoGreet = el.chkAutoGreet.checked;
      state.batterySaver = el.chkBatterySaver.checked;
      state.edgeVoice = el.voiceSelect ? (el.voiceSelect.value || 'es-AR-ElenaNeural') : 'es-AR-ElenaNeural';
      state.ttsWorkerUrl = (el.ttsWorkerUrlInput && el.ttsWorkerUrlInput.value.trim())
        ? el.ttsWorkerUrlInput.value.trim().replace(/\/+$/, '')
        : V.DEFAULT_TTS_WORKER_URL;
      state.lightsPin = el.lightsPinInput ? el.lightsPinInput.value.trim() : '';
      state.voiceRate = parseFloat(el.voiceRateRange.value) || 1.04;

      localStorage.setItem('viernes_gemini_key', state.apiKey);
      localStorage.setItem('viernes_gemini_model', state.model);
      localStorage.setItem('viernes_voice_enabled', String(state.voiceEnabled));
      localStorage.setItem('viernes_mobile_auto_greet', String(state.autoGreet));
      localStorage.setItem('viernes_mobile_battery_saver', String(state.batterySaver));
      localStorage.setItem('viernes_mobile_edge_voice', state.edgeVoice);
      localStorage.setItem('viernes_mobile_tts_worker_url', state.ttsWorkerUrl);
      localStorage.setItem('viernes_mobile_lights_pin', state.lightsPin);
      localStorage.setItem('viernes_mobile_voice_rate', String(state.voiceRate));

      el.settingsSheet.classList.remove('active');
      updateStatusUI();
      V.voice.warmUpWorker();
      V.showToast('Ajustes guardados, señor');
    });

    // Ficha personal Sheet
    el.btnCloseProfileSheet.addEventListener('click', () => el.profileSheet.classList.remove('active'));
    el.profileSheet.addEventListener('click', (e) => { if (e.target === el.profileSheet) el.profileSheet.classList.remove('active'); });
    el.btnSaveProfile.addEventListener('click', () => {
      state.profile = {
        name: el.profileName.value.trim() || 'Maxx',
        profession: el.profileProfession.value.trim(),
        fact1: el.profileFact1.value.trim(),
        fact2: el.profileFact2.value.trim(),
        fact3: el.profileFact3.value.trim()
      };
      localStorage.setItem('viernes_user_profile', JSON.stringify(state.profile));
      el.profileSheet.classList.remove('active');
      V.showToast('Ficha personal actualizada');
    });

    // Memoria y respaldo Sheet
    el.btnCloseMemorySheet.addEventListener('click', () => el.memorySheet.classList.remove('active'));
    el.memorySheet.addEventListener('click', (e) => { if (e.target === el.memorySheet) el.memorySheet.classList.remove('active'); });
    el.btnExportMemory.addEventListener('click', exportMemoryBackup);
    el.btnTriggerImport.addEventListener('click', () => el.importFileInput.click());
    el.importFileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const parsed = JSON.parse(ev.target.result);
          if (!Array.isArray(parsed.conversations)) throw new Error('Formato de respaldo inválido.');
          if (!confirm('¿Restaurar este respaldo? Reemplazará las conversaciones y ficha actuales.')) return;

          state.conversations = parsed.conversations;
          if (parsed.profile) {
            state.profile = Object.assign({}, V.DEFAULT_PROFILE, parsed.profile);
            localStorage.setItem('viernes_user_profile', JSON.stringify(state.profile));
          }
          state.activeConvId = parsed.activeConvId && state.conversations.some((c) => c.id === parsed.activeConvId)
            ? parsed.activeConvId
            : (state.conversations[0]?.id || null);

          V.saveConversations();
          renderActiveConversation();
          renderConversationsList();
          el.memorySheet.classList.remove('active');
          V.showToast('Memoria restaurada con éxito');
        } catch (err) {
          alert('Error leyendo respaldo: ' + err.message);
        }
        el.importFileInput.value = '';
      };
      reader.readAsText(file);
    });

    // Instalación PWA en Android
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (el.btnInstallPwa) el.btnInstallPwa.style.display = 'block';
    });
    if (el.btnInstallPwa) {
      el.btnInstallPwa.addEventListener('click', async () => {
        if (!deferredInstallPrompt) return;
        deferredInstallPrompt.prompt();
        await deferredInstallPrompt.userChoice;
        deferredInstallPrompt = null;
        el.btnInstallPwa.style.display = 'none';
        closeDrawer();
      });
    }
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        V.showToast('Viernes actualizado a la última versión', 2000);
        setTimeout(() => window.location.reload(), 650);
      });

      navigator.serviceWorker.register('./sw.js').then((reg) => {
        // Comprobar actualizaciones al abrir y al volver a la app
        reg.update().catch(() => {});
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) reg.update().catch(() => {});
        });
      }).catch((err) => {
        console.warn('Service Worker no registrado:', err);
      });
    }
  }

  /* ------------------------------------------------------------
     ARRANQUE
     ------------------------------------------------------------ */
  window.addEventListener('DOMContentLoaded', () => {
    cacheDom();
    V.theme.applyInterfaceTheme(V.theme.current.hex, false);
    V.voice.setStatusListener(updateStatusUI);
    V.avatar.init();
    V.boletas.init();
    bindEvents();

    if (!state.conversations.length) {
      createNewConversation();
    } else {
      renderActiveConversation();
      renderConversationsList();
    }

    updateStatusUI();
    loadWeatherUI('plottier', true);
    registerServiceWorker();

    // Atajos PWA (?view=boletas o ?view=weather)
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    if (view === 'boletas') {
      setTimeout(() => V.boletas.open(), 250);
    } else if (view === 'weather') {
      setTimeout(() => {
        el.weatherSheet.classList.add('active');
        loadWeatherUI('plottier');
      }, 250);
    }

    // Desbloquear <audio> y saludo al primer toque en Android
    const greetOnFirstGesture = () => {
      V.voice.unlockAudio();
      if (!startupGreetingSpoken && state.autoGreet && state.voiceEnabled && !state.isSuspended) {
        startupGreetingSpoken = true;
        V.voice.speakText(V.getGreetingByHour(), false);
      }
    };
    window.addEventListener('pointerdown', greetOnFirstGesture, { once: true });
  });
})();
