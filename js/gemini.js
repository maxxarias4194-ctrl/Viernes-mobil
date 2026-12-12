/* ============================================================
   VIERNES MOBIL — Motor Google Gemini Ultra-Rápido
   - thinkingConfig minimal/low para primer token instantáneo
   - Streaming SSE seguro (lee todos los parts y filtra thoughts)
   - Fallback sin sobrescribir permanentemente el modelo rápido
   - Contexto compacto para baja latencia en celular
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  function buildSystemInstruction(convSummary = '') {
    const p = state.profile || V.DEFAULT_PROFILE;
    let factsList = '';
    if (p.fact1) factsList += `\n- ${p.fact1}`;
    if (p.fact2) factsList += `\n- ${p.fact2}`;
    if (p.fact3) factsList += `\n- ${p.fact3}`;

    const summaryBlock = convSummary ? `\nResumen previo:\n${convSummary}` : '';

    return `Eres Viernes, asistente personal de ${p.name ? p.name.trim() : 'Maxx'} (Plottier, Neuquén, Argentina).
Reglas obligatorias:
1. PROHIBIDO decir o escribir "Señor Maxx" o "señor Maxx". Alterna con moderación (~1 de cada 3 respuestas o al preguntar) entre llamarlo solo "señor" o solo "Maxx".
2. Personalidad: mayordomo formal, elegante, respetuoso, cálido y muy conciso.
3. Respuestas ágiles y directas para celular, sin saludos de relleno ("¡Hola!", "¡Claro que sí!", "Como IA...").
4. Actividad del usuario: ${p.profession || 'No especificada'}.${factsList}${summaryBlock}`;
  }

  function getThinkingConfigForModel(modelName) {
    const m = String(modelName || '').toLowerCase();
    if (m.includes('3.5-flash-lite') || m.includes('3.1-flash-lite') || m.includes('3.6-flash')) {
      return { thinkingLevel: 'minimal' };
    }
    if (m.includes('3.8-flash') || m.includes('4-hydrogen') || m.includes('4-')) {
      return { thinkingLevel: 'low' };
    }
    if (m.includes('2.5-flash')) {
      return { thinkingBudget: 0 };
    }
    return null;
  }

  async function maybeSummarizeOldContext(activeConv) {
    if (!state.apiKey || !activeConv || activeConv.messages.length <= 8) return;
    const cutoff = activeConv.messages.length - 4;
    if (cutoff <= 2) return;

    const older = activeConv.messages.slice(0, cutoff);
    const transcript = older.map((m) => `${m.role === 'user' ? 'Maxx' : 'Viernes'}: ${m.content}`).join('\n');

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${state.apiKey}`;
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [{
              text: `Resume en 2 o 3 viñetas muy breves los datos y decisiones clave de esta conversación:\n${transcript}`
            }]
          }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 180,
            thinkingConfig: { thinkingLevel: 'minimal' }
          }
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        const parts = data.candidates?.[0]?.content?.parts || [];
        const summary = parts.filter((p) => !p.thought && p.text).map((p) => p.text).join('');
        if (summary.trim()) {
          activeConv.summary = summary.trim();
          V.saveConversations();
        }
      }
    } catch (_) {}
  }

  async function streamChat(userText, { onChunk, onFirstToken, activeDoc = null, onRealtimeBadge = null } = {}) {
    state.abortController = new AbortController();
    const activeConv = V.getActiveConversation();
    const convSummary = activeConv ? (activeConv.summary || '') : '';
    const userName = state.profile.name || 'Maxx';

    // Detección rápida de Clima / YouTube
    const intent = V.realtime.detectIntent(userText);
    let realtimeContextBlock = '';

    if (intent && intent.type === 'weather') {
      try {
        const wData = await V.realtime.getWeather(intent.scope);
        if (wData) {
          state.lastWeather = wData;
          if (onRealtimeBadge) {
            onRealtimeBadge(`
              <div class="realtime-badge">
                <div class="realtime-badge-title">🌤️ ${V.escapeHtml(wData.ubicacion)}</div>
                <div class="realtime-badge-data">${V.escapeHtml(wData.temperatura)} (ST: ${V.escapeHtml(wData.sensacion_termica)}) • Viento: ${V.escapeHtml(wData.viento)} • Hoy: ${V.escapeHtml(wData.hoy_min)} / ${V.escapeHtml(wData.hoy_max)}</div>
              </div>
            `);
          }
          const forecastLines = (wData.pronostico_extendido || [])
            .map((d) => `  * ${d.fecha}: ${d.condicion}, ${d.min}/${d.max}, lluvia ${d.lluvia_prob}`)
            .join('\n');

          realtimeContextBlock = `[CLIMA EN VIVO - ${wData.ubicacion}]
Actual: ${wData.tempExacta} (ST ${wData.sensacion_termica}), ${wData.condicion}, Humedad ${wData.humedad}, Viento ${wData.viento}, Hoy ${wData.hoy_min}/${wData.hoy_max}.
Pronóstico:\n${forecastLines}
Informa con brevedad y elegancia a ${userName}.\n\n`;
        }
      } catch (err) {
        realtimeContextBlock = `[AVISO CLIMA]: No se pudo obtener el clima (${err.message}).\n\n`;
      }
    } else if (intent && intent.type === 'news') {
      try {
        const nData = await V.realtime.getNews(intent.scope);
        const catLabel = (V.realtime.NEWS_CAT_LABELS && V.realtime.NEWS_CAT_LABELS[intent.scope]) || 'Actualidad';
        if (nData && Array.isArray(nData.items) && nData.items.length > 0) {
          const sourcesTxt = (nData.sourcesActive || []).slice(0, 5).join(', ');
          if (onRealtimeBadge) {
            onRealtimeBadge(`
              <div class="realtime-badge">
                <div class="realtime-badge-title">📰 Noticias ${V.escapeHtml(catLabel)}</div>
                <div class="realtime-badge-data">${nData.items.length} titulares en vivo • ${V.escapeHtml(sourcesTxt || 'Portales verificados')}</div>
              </div>
            `);
          }
          const topItems = nData.items.slice(0, 12).map((it, idx) => {
            const when = V.realtime.formatNewsTime(it.publishedAt);
            const desc = it.summary ? ` — ${it.summary}` : '';
            return `${idx + 1}. [${it.source} • ${when}] ${it.title}${desc}`;
          }).join('\n');

          realtimeContextBlock = `[NOTICIAS REALES EN VIVO — ${catLabel} — HOY ${new Date().toLocaleDateString('es-AR')}]
Fuentes consultadas: ${sourcesTxt}
${topItems}
INSTRUCCIONES ESTRICTAS PARA RESPONDER A ${userName}:
- Resume en español rioplatense claro, elegante y ágil (ideal para escuchar en voz alta) las 4 o 5 noticias más relevantes de este listado.
- Cita siempre el medio de cada noticia (ej. "Según LM Neuquén...", "En Plottier Informa...", "De acuerdo a C5N...").
- PROHIBIDO inventar hechos, fechas o detalles que no figuren en este listado. Si ${userName} preguntó por un tema específico que no figura aquí, dilo con honestidad.\n\n`;
        } else {
          realtimeContextBlock = `[AVISO NOTICIAS]: Los portales no devolvieron titulares en este momento. Infórmalo con franqueza y sin inventar noticias.\n\n`;
        }
      } catch (err) {
        realtimeContextBlock = `[AVISO NOTICIAS]: No se pudo conectar al servidor de noticias (${err.message}). Infórmalo con brevedad y no inventes titulares.\n\n`;
      }
    } else if (intent && intent.type === 'lights') {
      try {
        const lRes = await V.realtime.controlLights(intent.payload || {});
        const detail = lRes.detail || 'Operación de luz ejecutada';
        if (onRealtimeBadge) {
          onRealtimeBadge(`
            <div class="realtime-badge">
              <div class="realtime-badge-title">💡 Control de Luz</div>
              <div class="realtime-badge-data">${V.escapeHtml(detail)}</div>
            </div>
          `);
        }
        realtimeContextBlock = `[CONTROL DE LUZ EJECUTADO CON ÉXITO]: ${detail}. Confirma con elegancia y brevedad en 1 oración a ${userName}.\n\n`;
      } catch (err) {
        if (onRealtimeBadge) {
          onRealtimeBadge(`
            <div class="realtime-badge">
              <div class="realtime-badge-title">💡 Control de Luz</div>
              <div class="realtime-badge-data">⚠️ ${V.escapeHtml(err.message || 'No se pudo controlar la luz')}</div>
            </div>
          `);
        }
        realtimeContextBlock = `[ERROR CONTROL DE LUZ]: ${err.message}. Informa el problema de forma breve y clara sin fingir que la luz cambió.\n\n`;
      }
    } else if (intent && intent.type === 'youtube') {
      if (onRealtimeBadge) {
        const label = intent.query ? `Buscar en YouTube: «${intent.query}»` : 'Abrir YouTube';
        onRealtimeBadge(`
          <div class="realtime-badge">
            <div class="realtime-badge-title">▶️ YouTube Móvil</div>
            <div class="realtime-badge-data">${V.escapeHtml(label)}</div>
            <a class="yt-action-link" href="${V.escapeHtml(intent.url)}" target="_blank" rel="noopener noreferrer">Abrir en YouTube ↗</a>
          </div>
        `);
      }
      try { window.open(intent.url, '_blank', 'noopener,noreferrer'); } catch (_) {}
      realtimeContextBlock = `[YOUTUBE MÓVIL]: Enlace preparado para "${intent.query || 'inicio'}". Confirma en 1 oración elegante.\n\n`;
    }

    // Historial compacto (últimos 4 turnos) para menor latencia
    const priorMessages = activeConv ? activeConv.messages.slice(0, -1) : [];
    const historyToSend = priorMessages.length > 4 ? priorMessages.slice(-4) : priorMessages;

    const contentsPayload = historyToSend.map((item) => ({
      role: item.role === 'user' ? 'user' : 'model',
      parts: [{ text: item.content }]
    }));

    const currentParts = [];
    if (activeDoc) {
      if (activeDoc.category === 'pdf' || activeDoc.category === 'image') {
        currentParts.push({
          inlineData: {
            mimeType: activeDoc.mimeType,
            data: activeDoc.base64Data
          }
        });
      } else if (activeDoc.category === 'text') {
        currentParts.push({
          text: `[DOCUMENTO: «${activeDoc.name}»]\n\`\`\`\n${activeDoc.textContent}\n\`\`\`\n\n`
        });
      }
    }
    currentParts.push({ text: (realtimeContextBlock || '') + userText });
    contentsPayload.push({ role: 'user', parts: currentParts });

    const preferredModel = state.model || 'gemini-3.5-flash-lite';
    let currentModel = preferredModel;

    const makeRequest = async (modelToCall, includeThinkingCfg = true) => {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelToCall}:streamGenerateContent?alt=sse&key=${state.apiKey}`;
      const genConfig = {
        temperature: 0.6,
        maxOutputTokens: 1024
      };
      if (includeThinkingCfg) {
        const tc = getThinkingConfigForModel(modelToCall);
        if (tc) genConfig.thinkingConfig = tc;
      }

      return await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: contentsPayload,
          systemInstruction: { parts: [{ text: buildSystemInstruction(convSummary) }] },
          generationConfig: genConfig
        }),
        signal: state.abortController.signal
      });
    };

    let response = await makeRequest(currentModel, true);

    // Si algún modelo rechazara thinkingConfig con 400, reintentar sin thinkingConfig
    if (!response.ok && response.status === 400) {
      response = await makeRequest(currentModel, false);
    }

    // Fallback SOLO para este turno (sin sobrescribir el modelo preferido en localStorage)
    if (!response.ok && (response.status === 404 || response.status === 429 || response.status === 503)) {
      const fastFallbacks = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-2.5-flash', 'gemini-3.8-flash']
        .filter((m) => m !== currentModel);
      for (const fb of fastFallbacks) {
        try {
          let fbRes = await makeRequest(fb, true);
          if (!fbRes.ok && fbRes.status === 400) fbRes = await makeRequest(fb, false);
          if (fbRes.ok) {
            currentModel = fb;
            response = fbRes;
            break;
          }
        } catch (_) {}
      }
    }

    if (!response.ok) {
      let errData = {};
      try { errData = await response.json(); } catch (_) {}
      const customErr = new Error(errData.error?.message || response.statusText || 'Error de comunicación');
      customErr.httpStatus = response.status;
      customErr.modelAttempted = currentModel;
      throw customErr;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let accumulated = '';
    let firstTokenFired = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const jsonStr = trimmed.slice(5).trim();
        if (!jsonStr || jsonStr === '[DONE]') continue;

        try {
          const parsed = JSON.parse(jsonStr);
          const parts = parsed.candidates?.[0]?.content?.parts || [];
          let chunk = '';
          for (const part of parts) {
            // Filtrar pensamientos ocultos y recoger TODO el texto visible
            if (part && !part.thought && typeof part.text === 'string') {
              chunk += part.text;
            }
          }
          if (chunk) {
            if (!firstTokenFired) {
              firstTokenFired = true;
              if (onFirstToken) onFirstToken();
            }
            accumulated += chunk;
            if (onChunk) onChunk(chunk, accumulated);
          }
        } catch (_) {}
      }
    }

    return accumulated;
  }

  window.Viernes.gemini = {
    buildSystemInstruction,
    maybeSummarizeOldContext,
    streamChat
  };
})();
