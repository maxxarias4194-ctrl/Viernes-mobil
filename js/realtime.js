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
    getWeather,
    getNews,
    formatNewsTime,
    detectIntent
  };
})();
