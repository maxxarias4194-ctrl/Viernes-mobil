/* ============================================================
   VIERNES MOBIL — Clima en Tiempo Real (Open-Meteo + GPS)
   y Accesos Móviles (YouTube Android / Boletas por voz)
   ============================================================ */
(function () {
  'use strict';

  const COORDS = {
    plottier:    { lat: -38.9489, lon: -68.2333, name: 'Plottier, Neuquén' },
    neuquen:     { lat: -38.9516, lon: -68.0591, name: 'Neuquén Capital' },
    argentina:   { lat: -34.6037, lon: -58.3816, name: 'Buenos Aires / Argentina' },
    buenosaires: { lat: -34.6037, lon: -58.3816, name: 'Buenos Aires' },
    cordoba:     { lat: -31.4201, lon: -64.1888, name: 'Córdoba' },
    rosario:     { lat: -32.9468, lon: -60.6393, name: 'Rosario' },
    bariloche:   { lat: -41.1335, lon: -71.3103, name: 'San Carlos de Bariloche' },
    mendoza:     { lat: -32.8895, lon: -68.8458, name: 'Mendoza' }
  };

  const WMO_CODES = {
    0: 'Cielo despejado',
    1: 'Mayormente despejado',
    2: 'Parcialmente nublado',
    3: 'Nublado',
    45: 'Niebla',
    48: 'Niebla con escarcha',
    51: 'Llovizna ligera',
    53: 'Llovizna moderada',
    55: 'Llovizna densa',
    61: 'Lluvia ligera',
    63: 'Lluvia moderada',
    65: 'Lluvia intensa',
    71: 'Nevada ligera',
    73: 'Nevada moderada',
    75: 'Nevada fuerte',
    80: 'Chubascos ligeros',
    81: 'Chubascos moderados',
    82: 'Chubascos violentos',
    95: 'Tormenta eléctrica',
    96: 'Tormenta con granizo ligero',
    99: 'Tormenta con granizo fuerte'
  };

  function cardinal(deg) {
    const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
    return dirs[Math.floor((deg + 11.25) / 22.5) % 16];
  }

  async function fetchOpenMeteo(lat, lon, locationName) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m,wind_direction_10m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max&timezone=auto`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);

    const raw = await r.json();
    const cur = raw.current || {};
    const daily = raw.daily || {};
    const code = cur.weather_code ?? 0;
    const windDir = cardinal(cur.wind_direction_10m || 0);

    const forecast = [];
    const times = daily.time || [];
    const maxs = daily.temperature_2m_max || [];
    const mins = daily.temperature_2m_min || [];
    const probs = daily.precipitation_probability_max || [];
    const codes = daily.weather_code || [];

    for (let i = 0; i < Math.min(5, times.length); i++) {
      forecast.push({
        fecha: times[i],
        max: maxs[i] !== undefined ? `${Math.round(maxs[i])}°C` : '-',
        min: mins[i] !== undefined ? `${Math.round(mins[i])}°C` : '-',
        lluvia_prob: probs[i] !== undefined ? `${probs[i]}%` : '0%',
        condicion: WMO_CODES[codes[i]] || 'Parcialmente nublado'
      });
    }

    return {
      ubicacion: locationName,
      lat,
      lon,
      temperatura: `${Math.round(cur.temperature_2m ?? 0)}°C`,
      tempExacta: `${cur.temperature_2m ?? 0}°C`,
      sensacion_termica: `${Math.round(cur.apparent_temperature ?? 0)}°C`,
      condicion: WMO_CODES[code] || 'Variable',
      humedad: `${cur.relative_humidity_2m ?? 0}%`,
      viento: `${Math.round(cur.wind_speed_10m ?? 0)} km/h (${windDir})`,
      precipitacion: `${cur.precipitation ?? 0} mm`,
      hoy_max: maxs[0] !== undefined ? `${Math.round(maxs[0])}°C` : '-',
      hoy_min: mins[0] !== undefined ? `${Math.round(mins[0])}°C` : '-',
      pronostico_extendido: forecast,
      actualizado_a: cur.time || new Date().toISOString()
    };
  }

  async function reverseGeocode(lat, lon) {
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 3000);
      const r = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}&zoom=12&accept-language=es`,
        { signal: ctrl.signal }
      );
      clearTimeout(tid);
      if (r.ok) {
        const data = await r.json();
        const addr = data.address || {};
        const city = addr.city || addr.town || addr.village || addr.municipality || addr.state_district;
        const prov = addr.state || '';
        if (city) return prov ? `${city}, ${prov}` : city;
      }
    } catch (_) {}
    return `Mi ubicación (${lat.toFixed(2)}, ${lon.toFixed(2)})`;
  }

  function getGpsPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('GPS no disponible en este navegador.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        (err) => {
          if (err.code === 1) reject(new Error('Permiso de ubicación denegado.'));
          else if (err.code === 3) reject(new Error('Tiempo de espera de GPS agotado.'));
          else reject(new Error('No se pudo obtener su ubicación GPS.'));
        },
        { enableHighAccuracy: false, timeout: 9000, maximumAge: 180000 }
      );
    });
  }

  async function getWeather(locationKey = 'plottier') {
    if (locationKey === 'gps') {
      const { lat, lon } = await getGpsPosition();
      const label = await reverseGeocode(lat, lon);
      return await fetchOpenMeteo(lat, lon, label);
    }
    const target = COORDS[locationKey] || COORDS.plottier;
    return await fetchOpenMeteo(target.lat, target.lon, target.name);
  }

  /* ------------------------------------------------------------
     NOTICIAS EN TIEMPO REAL (vía Cloudflare Worker /news)
     ------------------------------------------------------------ */
  const newsClientCache = new Map();
  const NEWS_CACHE_TTL_MS = 180000; // 3 minutos en memoria local

  const NEWS_CAT_LABELS = {
    local: 'Locales (Plottier / Neuquén)',
    nacional: 'Nacionales (Argentina)',
    internacional: 'Internacionales (Mundo)',
    all: 'Resumen General (Local, Nacional y Mundo)'
  };

  function getNewsWorkerBase() {
    const V = window.Viernes || {};
    const st = V.state || {};
    return (st.ttsWorkerUrl || V.DEFAULT_TTS_WORKER_URL || 'https://viernes-voz.maxxarias4194.workers.dev')
      .trim()
      .replace(/\/+$/, '');
  }

  function formatNewsTime(isoStr) {
    if (!isoStr) return 'Reciente';
    const ts = Date.parse(isoStr);
    if (isNaN(ts)) return 'Reciente';
    const diffMin = Math.floor((Date.now() - ts) / 60000);
    if (diffMin < 2) return 'Ahora';
    if (diffMin < 60) return `Hace ${diffMin} min`;
    const diffHrs = Math.floor(diffMin / 60);
    if (diffHrs < 24) return `Hace ${diffHrs} h`;
    const d = new Date(ts);
    return d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
  }

  async function getNews(category = 'local', { query = '', forceRefresh = false } = {}) {
    const cat = ['local', 'nacional', 'internacional', 'all'].includes(category) ? category : 'local';
    const q = String(query || '').trim();
    const cacheKey = `${cat}|${q.toLowerCase()}`;

    if (!forceRefresh && newsClientCache.has(cacheKey)) {
      const hit = newsClientCache.get(cacheKey);
      if (Date.now() - hit.savedAt < NEWS_CACHE_TTL_MS) {
        return hit.data;
      }
    }

    const base = getNewsWorkerBase();
    const params = new URLSearchParams({ cat });
    if (q) params.set('q', q);
    if (forceRefresh) params.set('fresh', '1');

    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 9000);
    try {
      const resp = await fetch(`${base}/news?${params.toString()}`, {
        method: 'GET',
        mode: 'cors',
        cache: forceRefresh ? 'no-store' : 'default',
        signal: ctrl.signal
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data || !Array.isArray(data.items)) {
        throw new Error('Respuesta de noticias inválida');
      }
      newsClientCache.set(cacheKey, { savedAt: Date.now(), data });
      return data;
    } finally {
      clearTimeout(tid);
    }
  }

  /* ------------------------------------------------------------
     CONTROL DE LUZ INTELIGENTE (vía Cloudflare Worker /lights)
     ------------------------------------------------------------ */
  const LIGHT_COLOR_PRESETS = [
    { id: 'rojo',       name: 'Rojo',       hex: '#ef4444' },
    { id: 'naranja',    name: 'Naranja',    hex: '#f97316' },
    { id: 'amarillo',   name: 'Amarillo',   hex: '#facc15' },
    { id: 'verde',      name: 'Verde',      hex: '#22c55e' },
    { id: 'verde neon', name: 'Verde Neón', hex: '#00ff66' },
    { id: 'celeste',    name: 'Celeste',    hex: '#38bdf8' },
    { id: 'azul',       name: 'Azul',       hex: '#3b82f6' },
    { id: 'violeta',    name: 'Violeta',    hex: '#a855f7' },
    { id: 'magenta',    name: 'Magenta',    hex: '#e879f9' },
    { id: 'rosa',       name: 'Rosa',       hex: '#f43f5e' }
  ];

  async function controlLights(payload = {}) {
    const V = window.Viernes || {};
    const st = V.state || {};
    const base = getNewsWorkerBase();
    const headers = { 'Content-Type': 'application/json' };
    if (st.lightsPin) headers['X-Lights-Pin'] = st.lightsPin;

    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 9000);
    try {
      const resp = await fetch(`${base}/lights`, {
        method: 'POST',
        mode: 'cors',
        cache: 'no-store',
        headers,
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data.status === 'error') {
        const err = new Error(data.error || `HTTP ${resp.status}`);
        err.code = data.code || '';
        throw err;
      }
      if (data.state && st) st.lastLightState = data.state;
      return data;
    } finally {
      clearTimeout(tid);
    }
  }

  async function getLightsStatus() {
    return await controlLights({ action: 'status' });
  }

  function detectIntent(text) {
    if (!text) return null;
    const norm = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

    // 1. Abrir módulo de Boletas por voz o chat
    if (/\b(boleta|boletas|recibo|recibos)\b/.test(norm) && /\b(abre|abrir|abri|hacer|crear|nueva|pasar|limpio|sacar foto)\b/.test(norm)) {
      return { type: 'boletas' };
    }

    // 2. Clima (Plottier / GPS / ciudades argentinas)
    const isWeather = /\b(clima|tiempo|temperatura|pronostico|meteorologico|llover|llueva|lluvia|viento|vientos|rafaga|rafagas|frio|calor|tormenta|grados|termica|sensacion)\b/.test(norm);
    if (isWeather) {
      let scope = 'plottier';
      if (/\b(gps|mi ubicacion|donde estoy|aca|aqui)\b/.test(norm)) {
        scope = 'gps';
      } else if (/\b(neuquen)\b/.test(norm)) {
        scope = 'neuquen';
      } else if (/\b(buenos aires|cordoba|rosario|bariloche|mendoza)\b/.test(norm)) {
        scope = norm.match(/\b(buenos aires|cordoba|rosario|bariloche|mendoza)\b/)[0].replace(/\s+/g, '');
      } else if (/\b(argentina|pais|nacional)\b/.test(norm)) {
        scope = 'argentina';
      }
      return { type: 'weather', scope };
    }

    // 3. Noticias en tiempo real (Locales, Nacionales, Internacionales)
    const hasNewsWord = /\b(noticia|noticias|novedades|actualidad|titular|titulares|diario|diarios|portales|parte informativo|que paso hoy|que esta pasando|ultimas novedades|ultimo momento)\b/.test(norm);
    const hasPortalName = /\b(plottier informa|top noticias|lm neuquen|la manana de neuquen|rio negro|mejor informado|c5n|la nacion|a24|infobae|cnn|bbc mundo|dw|france 24)\b/.test(norm);
    if (hasNewsWord || hasPortalName) {
      let scope = 'all';
      if (/\b(internacional|internacionales|mundo|mundial|exterior|global|cnn|bbc|dw|france 24)\b/.test(norm)) {
        scope = 'internacional';
      } else if (/\b(nacional|nacionales|argentina|del pais|en el pais|c5n|la nacion|a24|infobae)\b/.test(norm)) {
        scope = 'nacional';
      } else if (/\b(local|locales|plottier|neuquen|alto valle|patagonia|rio negro|lm neuquen|top noticias|plottier informa|mejor informado|regional|regionales|provincia|ciudad|aca)\b/.test(norm)) {
        scope = 'local';
      }
      const openPanel = /\b(abre|abrir|abri|mostra|mostrar|ver panel)\b/.test(norm) && /\b(panel|seccion|modulo)\b/.test(norm);
      return { type: 'news', scope, openPanel };
    }

    // 4. Control de Luz Inteligente (Tuya / Nexxt)
    const hasLightNoun = /\b(luz|luces|lampara|foco|focos|iluminacion)\b/.test(norm);
    const hasLightAction = /\b(prende|prender|prende|enciende|encender|encende|apaga|apagar|cambia|cambiar|pone|poner|ajusta|ajustar|subi|subir|baja|bajar|brillo|intensidad|color|colores|rojo|roja|azul|celeste|cian|turquesa|verde|neon|amarillo|amarilla|naranja|violeta|morado|purpura|rosa|rosado|magenta|blanco|blanca|calido|calida|frio|fria|neutro|neutra|abre|abrir|abri|panel|control|estado|viernes)\b/.test(norm);
    if (hasLightNoun && hasLightAction && !/\b(velocidad de la luz|anos luz|ano luz|factura de luz|boleta de luz)\b/.test(norm)) {
      if (/\b(abre|abrir|abri|mostra|mostrar)\b/.test(norm) && /\b(panel|control|menu)\b/.test(norm)) {
        return { type: 'lights', openPanel: true };
      }

      const payload = {};
      if (/\b(apaga|apagar|apagame|apagala|off)\b/.test(norm)) {
        payload.action = 'off';
      } else if (/\b(alterna|alternar|toggle)\b/.test(norm)) {
        payload.action = 'toggle';
      } else if (/\b(prende|prender|prendeme|prendela|enciende|encender|encende|encendeme|encendela|on)\b/.test(norm)) {
        payload.action = 'on';
      }

      // Color de Viernes (sincroniza con tema activo)
      if (/\b(color de viernes|tema de viernes|tu color|mismo color)\b/.test(norm)) {
        const themeHex = window.Viernes?.theme?.current?.hex || '#00ff66';
        payload.color = themeHex;
      } else {
        const colorMatchers = [
          ['verde neon', /\b(verde\s+neon|neon)\b/],
          ['calido', /\b(calido|calida|amarillenta)\b/],
          ['frio', /\b(frio|fria)\b/],
          ['blanco', /\b(blanco|blanca|neutro|neutra|natural)\b/],
          ['rojo', /\b(rojo|roja)\b/],
          ['azul', /\b(azul)\b/],
          ['celeste', /\b(celeste)\b/],
          ['cian', /\b(cian|cyan)\b/],
          ['turquesa', /\b(turquesa)\b/],
          ['verde', /\b(verde)\b/],
          ['amarillo', /\b(amarillo|amarilla)\b/],
          ['naranja', /\b(naranja|anaranjado|anaranjada)\b/],
          ['violeta', /\b(violeta)\b/],
          ['morado', /\b(morado|morada)\b/],
          ['purpura', /\b(purpura)\b/],
          ['magenta', /\b(magenta)\b/],
          ['rosa', /\b(rosa|rosado|rosada)\b/]
        ];
        for (const [cName, rx] of colorMatchers) {
          if (rx.test(norm)) {
            payload.color = cName;
            break;
          }
        }
      }

      // Brillo / intensidad
      const mPct = norm.match(/\b(\d{1,3})\s*(?:%|por\s*ciento)\b/);
      if (mPct) {
        payload.brightness = Math.max(1, Math.min(100, parseInt(mPct[1], 10)));
      } else if (/\b(brillo|intensidad|luz)\b/.test(norm)) {
        const mAl = norm.match(/\bal\s+(\d{1,3})\b/);
        if (mAl) payload.brightness = Math.max(1, Math.min(100, parseInt(mAl[1], 10)));
        else if (/\b(maximo|maxima|al tope|cien|100)\b/.test(norm)) payload.brightness = 100;
        else if (/\b(mitad|medio|media)\b/.test(norm)) payload.brightness = 50;
        else if (/\b(minimo|minima|bajita|tenue|suave)\b/.test(norm)) payload.brightness = 20;
      }

      if (Object.keys(payload).length > 0) {
        return { type: 'lights', payload };
      }
    }

    // 3. YouTube móvil
    if (/\b(alarma|temporizador|recordatorio|atencion|cuidado|error|bug|falla)\b/.test(norm)) {
      return null;
    }

    const isYoutubeDirect = /\b(youtube|yt)\b/.test(norm);
    const hasMediaWord = /\b(cancion|canciones|tema|temas|musica|video|videos|videoclip|recital|concierto)\b/.test(norm);
    const hasPlay = /\b(reproduce|reproducir|reproduci|escuchar|escucha|pon|pone|poner)\b/.test(norm);
    const nonMediaPon = /\b(ejemplo|codigo|texto|caso|nombre|titulo|fecha|hora|boleta|foto|imagen|archivo|nota)\b/.test(norm);

    if (isYoutubeDirect || (hasMediaWord && hasPlay && !nonMediaPon)) {
      let cleanQuery = norm
        .replace(/^(hola|hey|che|viernes|por favor|podrias|podes|quiero|necesito)[\s,]+/i, '')
        .replace(/\b(quiero\s+escuchar|quiero\s+ver|reproduce|reproducir|reproduci|pon|pone|poner|escuchar|escucha|abrir|abre|abri|busca|buscar|ver|mirar)\b/gi, ' ')
        .replace(/\b(en\s+youtube|de\s+youtube|youtube|yt)\b/gi, ' ')
        .replace(/\b(la\s+cancion|el\s+tema|el\s+video|la\s+musica|musica\s+de|cancion\s+de|video\s+de)\b/gi, ' ')
        .replace(/\bviernes\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      const url = cleanQuery
        ? `https://m.youtube.com/results?search_query=${encodeURIComponent(cleanQuery)}`
        : 'https://m.youtube.com';

      return { type: 'youtube', query: cleanQuery, url };
    }

    return null;
  }

  window.Viernes.realtime = {
    COORDS,
    NEWS_CAT_LABELS,
    LIGHT_COLOR_PRESETS,
    getWeather,
    getNews,
    formatNewsTime,
    controlLights,
    getLightsStatus,
    detectIntent
  };
})();
