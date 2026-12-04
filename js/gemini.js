/* ============================================================
   VIERNES MOBIL — Motor Google Gemini (Streaming + Visión)
   Directivas de personalidad formal para Maxx (sin "Señor Maxx")
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  function buildSystemInstruction(convSummary = '') {
    const p = state.profile || V.DEFAULT_PROFILE;
    let factsList = '';
    if (p.fact1) factsList += `\n  - Dato 1: ${p.fact1}`;
    if (p.fact2) factsList += `\n  - Dato 2: ${p.fact2}`;
    if (p.fact3) factsList += `\n  - Dato 3: ${p.fact3}`;

    const profileBlock = `
INFORMACIÓN VIVA Y CONFIDENCIAL SOBRE TU INTERLOCUTOR:
- Nombre: ${p.name ? p.name.trim() : 'Maxx'}.
- Ubicación habitual: Plottier, Provincia de Neuquén, Argentina.
- DIRECTIVAS DE TRATAMIENTO OBLIGATORIAS:
  * PROHIBICIÓN ABSOLUTA: Jamás digas o escribas "señor Maxx" ni "Señor Maxx" juntos bajo ningún concepto.
  * ALTERNANCIA: Cuando te refieras a él o le formules una pregunta, alterna entre llamarlo únicamente "señor" o únicamente "Maxx".
  * FRECUENCIA MODERADA: No repitas el vocativo en todos los mensajes. Úsalo con elegancia y moderación (~1 de cada 3 respuestas o al preguntar).
- Profesión / Actividad: ${p.profession || 'No especificada'}
- Datos permanentes:${factsList || ' Sin datos adicionales.'}`;

    const summaryBlock = convSummary
      ? `\n\nMEMORIA RESUMIDA DE ESTA CONVERSACIÓN:\n${convSummary}`
      : '';

    return `Eres Viernes, la inteligencia artificial asistente personal y exclusiva de Maxx en su teléfono celular Android.
Reglas cardinales:
1. REGLA ESTRICTA DE TRATAMIENTO: Prohibido terminantemente decir "Señor Maxx". Alterna entre llamarlo únicamente "señor" o únicamente "Maxx" con moderación.
2. PERSONALIDAD: Mayordomo formal, elegante, respetuoso, lúcido y leal.
3. FORMATO MÓVIL CONCISO: Valoras el tiempo de tu interlocutor y respondes para lectura ágil en pantalla de celular. Sé directo, claro, estructurado y sin rodeos.
4. SIN FRASES VACÍAS: Prohibido decir "¡Hola!", "Con gusto te ayudo", "Como modelo de inteligencia artificial...", "¡Claro que sí!". Ve directo a la solución con elegancia.
5. Tu español es culto, impecable y fluido.${profileBlock}${summaryBlock}`;
  }

  async function maybeSummarizeOldContext(activeConv) {
    if (!state.apiKey || !activeConv || activeConv.messages.length <= 8) return;
    const cutoff = activeConv.messages.length - 6;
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
              text: `Sintetiza en 2 o 3 viñetas ejecutivas los puntos clave, datos y decisiones de esta conversación previa:\n${transcript}\nResponde únicamente con las viñetas.`
            }]
          }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 220 }
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        const summary = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (summary) {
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

    // Detección de intenciones en tiempo real (Clima / YouTube)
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
            .map((d) => `  * ${d.fecha}: ${d.condicion}, Mín ${d.min} / Máx ${d.max}, Lluvia ${d.lluvia_prob}`)
            .join('\n');

          realtimeContextBlock = `\n[DATOS METEOROLÓGICOS EN TIEMPO REAL - OPEN-METEO]
- Ubicación: ${wData.ubicacion}
- Temperatura Actual: ${wData.tempExacta} (Sensación: ${wData.sensacion_termica})
- Condición: ${wData.condicion}
- Humedad: ${wData.humedad} | Viento: ${wData.viento} | Precipitación: ${wData.precipitacion}
- Hoy: Mín ${wData.hoy_min} / Máx ${wData.hoy_max}
- Próximos días:\n${forecastLines}
[DIRECTIVA]: Informa a ${userName} con precisión y elegancia. Si hay viento fuerte en Plottier/Neuquén, adviértelo brevemente.\n[FIN DE DATOS]\n\n`;
        }
      } catch (err) {
        realtimeContextBlock = `\n[AVISO CLIMA]: No se pudo consultar la ubicación solicitada (${err.message}). Informa brevemente con cortesía.\n\n`;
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
      try {
        window.open(intent.url, '_blank', 'noopener,noreferrer');
      } catch (_) {}

      realtimeContextBlock = `\n[ACCIÓN MÓVIL YOUTUBE]: Se preparó el enlace directo de YouTube para "${intent.query || 'inicio'}". Confirma en 1 oración elegante que ya está listo (y que puede tocar el botón «Abrir en YouTube» si Android no lo abrió automáticamente).\n\n`;
    }

    // Historial previo (últimos 6 turnos para ahorrar datos y latencia móvil)
    const priorMessages = activeConv ? activeConv.messages.slice(0, -1) : [];
    const historyToSend = priorMessages.length > 8 ? priorMessages.slice(-6) : priorMessages;

    const contentsPayload = historyToSend.map((item) => ({
      role: item.role === 'user' ? 'user' : 'model',
      parts: [{ text: item.content }]
    }));

    // Turno actual + adjunto multimodal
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
          text: `[DOCUMENTO ADJUNTO: «${activeDoc.name}»]\n\`\`\`\n${activeDoc.textContent}\n\`\`\`\n[FIN DOCUMENTO]\n\n`
        });
      }
    }
    currentParts.push({ text: (realtimeContextBlock || '') + userText });

    contentsPayload.push({ role: 'user', parts: currentParts });

    let currentModel = state.model || 'gemini-3.5-flash-lite';

    const makeRequest = async (modelToCall) => {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelToCall}:streamGenerateContent?alt=sse&key=${state.apiKey}`;
      return await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: contentsPayload,
          systemInstruction: { parts: [{ text: buildSystemInstruction(convSummary) }] },
          generationConfig: { temperature: 0.6, maxOutputTokens: 1600 }
        }),
        signal: state.abortController.signal
      });
    };

    let response = await makeRequest(currentModel);

    // Fallback inteligente si el modelo da 404 / 429 / 503
    if (!response.ok && (response.status === 404 || response.status === 429 || response.status === 503)) {
      const fallbacks = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen', 'gemini-2.5-flash']
        .filter((m) => m !== currentModel);
      for (const fb of fallbacks) {
        try {
          const fbRes = await makeRequest(fb);
          if (fbRes.ok) {
            currentModel = fb;
            state.model = fb;
            localStorage.setItem('viernes_gemini_model', fb);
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
        if (!trimmed || !trimmed.startsWith('data: ')) continue;
        const jsonStr = trimmed.slice(6);
        if (jsonStr === '[DONE]') continue;

        try {
          const parsed = JSON.parse(jsonStr);
          const chunk = parsed.candidates?.[0]?.content?.parts?.[0]?.text;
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
