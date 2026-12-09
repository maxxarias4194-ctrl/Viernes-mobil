/* ============================================================
   VIERNES MOBIL — Módulo de Boletas en Limpio
   Mantenimiento de parque: Cámara trasera + Gemini Vision +
   Rótulo HD en Canvas + Compartir directo a WhatsApp
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const BOLETA_COLOR_THEMES = [
    { id: 'verde',     name: 'Verde Parque',  main: '#095f27', soft: '#a4ce9a' },
    { id: 'azul',      name: 'Azul Marino',   main: '#123d7a', soft: '#a7c5eb' },
    { id: 'turquesa',  name: 'Turquesa',      main: '#0f5c63', soft: '#a2d8dc' },
    { id: 'borgona',   name: 'Borgoña',       main: '#7a1632', soft: '#e8b0be' },
    { id: 'terracota', name: 'Terracota',     main: '#9a3412', soft: '#f5bfa0' },
    { id: 'violeta',   name: 'Violeta',       main: '#4c1d95', soft: '#cbb4f3' },
    { id: 'grafito',   name: 'Grafito',       main: '#1f2937', soft: '#cbd5e1' }
  ];

  function mixHexWithWhite(hex, ratio = 0.68) {
    const clean = String(hex || '#095f27').replace('#', '');
    if (clean.length !== 6) return '#a4ce9a';
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const nr = Math.round(r + (255 - r) * ratio);
    const ng = Math.round(g + (255 - g) * ratio);
    const nb = Math.round(b + (255 - b) * ratio);
    return '#' + [nr, ng, nb].map((v) => v.toString(16).padStart(2, '0')).join('');
  }

  function getBoletaColors(boleta) {
    const mainColor = (boleta && boleta.colorMain) ? boleta.colorMain : '#095f27';
    const preset = BOLETA_COLOR_THEMES.find((t) => t.main.toLowerCase() === mainColor.toLowerCase());
    return {
      main: mainColor,
      soft: preset ? preset.soft : mixHexWithWhite(mainColor, 0.68)
    };
  }

  function createEmptyBoleta(colorMain = '#095f27') {
    return {
      nombre: '',
      subtitulo: 'Mantenimiento de parque',
      pie: 'Gracias!',
      colorMain,
      items: [{ fecha: '', detalle: '', importe: 0 }]
    };
  }

  const boletaState = {
    boletas: [createEmptyBoleta()],
    activeIndex: 0
  };

  function formatPesoAR(num) {
    const n = Math.round(Number(num) || 0);
    const formatted = Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return (n < 0 ? '-$ ' : '$ ') + formatted;
  }

  function parseImporteNumber(val) {
    if (typeof val === 'number' && !isNaN(val)) return Math.round(val);
    const cleaned = String(val || '').replace(/[^\d]/g, '');
    return cleaned ? parseInt(cleaned, 10) : 0;
  }

  function drawRoundedRectPath(c, x, y, w, h, rTL, rTR, rBR, rBL) {
    c.beginPath();
    c.moveTo(x + rTL, y);
    c.lineTo(x + w - rTR, y);
    c.quadraticCurveTo(x + w, y, x + w, y + rTR);
    c.lineTo(x + w, y + h - rBR);
    c.quadraticCurveTo(x + w, y + h, x + w - rBR, y + h);
    c.lineTo(x + rBL, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - rBL);
    c.lineTo(x, y + rTL);
    c.quadraticCurveTo(x, y, x + rTL, y);
    c.closePath();
  }

  function drawBoletaToCanvas(targetCanvas, boleta) {
    if (!targetCanvas || !boleta) return;
    const c = targetCanvas.getContext('2d');
    const items = (boleta.items && boleta.items.length > 0) ? boleta.items : [{ fecha: '', detalle: '', importe: 0 }];
    const total = items.reduce((acc, it) => acc + parseImporteNumber(it.importe), 0);

    const W = 760;
    const marginX = 48;
    const marginY = 40;
    const cardW = W - marginX * 2;
    const headerH = 220;
    const bodyTopPad = 42;
    const tblHeaderH = 88;
    const rowH = 92;
    const rowsTotalH = items.length * rowH;
    const afterRowsGap = 32;
    const totalBarH = 98;
    const footerAreaH = 88;
    const cardH = headerH + bodyTopPad + tblHeaderH + rowsTotalH + afterRowsGap + totalBarH + footerAreaH;
    const H = cardH + marginY * 2;

    targetCanvas.width = W;
    targetCanvas.height = H;

    c.fillStyle = '#ffffff';
    c.fillRect(0, 0, W, H);

    c.save();
    c.shadowColor = 'rgba(0, 0, 0, 0.14)';
    c.shadowBlur = 28;
    c.shadowOffsetX = 0;
    c.shadowOffsetY = 8;
    drawRoundedRectPath(c, marginX, marginY, cardW, cardH, 34, 34, 34, 34);
    c.fillStyle = '#ffffff';
    c.fill();
    c.restore();

    const colors = getBoletaColors(boleta);
    drawRoundedRectPath(c, marginX, marginY, cardW, headerH, 34, 34, 0, 0);
    c.fillStyle = colors.main;
    c.fill();

    const clientName = (boleta.nombre || '').trim();
    const subtitle = (boleta.subtitulo || 'Mantenimiento de parque').trim() || 'Mantenimiento de parque';
    const footerText = (boleta.pie || 'Gracias!').trim() || 'Gracias!';

    if (clientName) {
      let nameFontSize = 74;
      c.font = `700 ${nameFontSize}px "Segoe UI", Roboto, Arial, sans-serif`;
      const maxNameW = cardW - 96;
      while (c.measureText(clientName).width > maxNameW && nameFontSize > 38) {
        nameFontSize -= 3;
        c.font = `700 ${nameFontSize}px "Segoe UI", Roboto, Arial, sans-serif`;
      }
      c.fillStyle = '#ffffff';
      c.textAlign = 'left';
      c.textBaseline = 'alphabetic';
      c.fillText(clientName, marginX + 48, marginY + 112);
    }

    c.font = '400 32px "Segoe UI", Roboto, Arial, sans-serif';
    c.fillStyle = 'rgba(255, 255, 255, 0.96)';
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.fillText(subtitle, marginX + 48, marginY + 166);

    const tblX = marginX + 36;
    const tblW = cardW - 72;
    const tblY = marginY + headerH + bodyTopPad;

    drawRoundedRectPath(c, tblX, tblY, tblW, tblHeaderH, 16, 16, 0, 0);
    c.fillStyle = colors.soft;
    c.fill();

    c.font = '700 36px "Segoe UI", Roboto, Arial, sans-serif';
    c.fillStyle = colors.main;
    c.textBaseline = 'middle';
    const colFechaX = tblX + 28;
    const colDetX = tblX + Math.round(tblW * 0.46);
    const colImpX = tblX + tblW - 28;
    const maxDetW = 240;

    c.textAlign = 'left';
    c.fillText('Fecha', colFechaX, tblY + tblHeaderH / 2 + 2);
    c.textAlign = 'center';
    c.fillText('Detalles', colDetX, tblY + tblHeaderH / 2 + 2);
    c.textAlign = 'right';
    c.fillText('Importe', colImpX, tblY + tblHeaderH / 2 + 2);

    items.forEach((it, idx) => {
      const ry = tblY + tblHeaderH + idx * rowH;
      c.fillStyle = idx % 2 === 0 ? '#f3f4f6' : '#ffffff';
      c.fillRect(tblX, ry, tblW, rowH);

      const rowFecha = String(it.fecha || '').trim();
      const rowDetalle = String(it.detalle || '').trim();
      const rowImp = parseImporteNumber(it.importe);

      c.textBaseline = 'middle';
      c.fillStyle = '#22252a';

      // Columna 1: Fecha
      c.font = '400 38px "Segoe UI", Roboto, Arial, sans-serif';
      c.textAlign = 'left';
      if (rowFecha) {
        let fSize = 38;
        while (c.measureText(rowFecha).width > 135 && fSize > 26) {
          fSize -= 2;
          c.font = `400 ${fSize}px "Segoe UI", Roboto, Arial, sans-serif`;
        }
        c.fillText(rowFecha, colFechaX, ry + rowH / 2 + 2);
      }

      // Columna 2: Detalles (opcional; si está vacío queda en blanco)
      if (rowDetalle) {
        c.fillStyle = '#374151';
        c.textAlign = 'center';
        let dSize = 30;
        c.font = `400 ${dSize}px "Segoe UI", Roboto, Arial, sans-serif`;
        if (c.measureText(rowDetalle).width <= maxDetW) {
          c.fillText(rowDetalle, colDetX, ry + rowH / 2 + 2);
        } else {
          // Intentar 2 líneas prolijas o ajustar tamaño para no tocar Fecha ni Importe
          dSize = 24;
          c.font = `400 ${dSize}px "Segoe UI", Roboto, Arial, sans-serif`;
          const words = rowDetalle.split(/\s+/);
          let line1 = '';
          let line2 = '';
          for (const w of words) {
            const try1 = line1 ? `${line1} ${w}` : w;
            if (!line2 && c.measureText(try1).width <= maxDetW) {
              line1 = try1;
            } else {
              line2 = line2 ? `${line2} ${w}` : w;
            }
          }
          if (!line1) { line1 = rowDetalle; line2 = ''; }
          if (!line2) {
            while (c.measureText(line1).width > maxDetW && dSize > 18) {
              dSize -= 2;
              c.font = `400 ${dSize}px "Segoe UI", Roboto, Arial, sans-serif`;
            }
            c.fillText(line1, colDetX, ry + rowH / 2 + 2);
          } else {
            while (c.measureText(line2).width > maxDetW && line2.length > 4) {
              line2 = line2.slice(0, -2) + '…';
            }
            c.fillText(line1, colDetX, ry + rowH / 2 - 14);
            c.fillText(line2, colDetX, ry + rowH / 2 + 16);
          }
        }
      }

      // Columna 3: Importe
      c.fillStyle = '#22252a';
      c.font = '400 38px "Segoe UI", Roboto, Arial, sans-serif';
      c.textAlign = 'right';
      if (rowImp > 0) {
        c.fillText(formatPesoAR(rowImp), colImpX, ry + rowH / 2 + 2);
      }
    });

    const divY = tblY + tblHeaderH + rowsTotalH + 8;
    c.strokeStyle = '#e5e7eb';
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(tblX, divY);
    c.lineTo(tblX + tblW, divY);
    c.stroke();

    const totalY = tblY + tblHeaderH + rowsTotalH + afterRowsGap;
    drawRoundedRectPath(c, tblX, totalY, tblW, totalBarH, 18, 18, 18, 18);
    c.fillStyle = colors.main;
    c.fill();

    c.fillStyle = '#ffffff';
    c.textBaseline = 'middle';
    c.font = '700 42px "Segoe UI", Roboto, Arial, sans-serif';
    c.textAlign = 'left';
    c.fillText('TOTAL', tblX + 36, totalY + totalBarH / 2 + 2);

    c.font = '700 46px "Segoe UI", Roboto, Arial, sans-serif';
    c.textAlign = 'right';
    if (total > 0) {
      c.fillText(formatPesoAR(total), tblX + tblW - 36, totalY + totalBarH / 2 + 2);
    }

    c.font = '400 32px "Segoe UI", Roboto, Arial, sans-serif';
    c.fillStyle = '#555b62';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(footerText, marginX + cardW / 2, totalY + totalBarH + footerAreaH / 2 + 2);
  }

  function getCurrentBoleta() {
    if (!boletaState.boletas.length) {
      boletaState.boletas.push(createEmptyBoleta());
      boletaState.activeIndex = 0;
    }
    if (boletaState.activeIndex >= boletaState.boletas.length) {
      boletaState.activeIndex = 0;
    }
    return boletaState.boletas[boletaState.activeIndex];
  }

  function setStatus(msg, type = 'info') {
    const pill = document.getElementById('boletaStatusPill');
    if (!pill) return;
    if (!msg) {
      pill.style.display = 'none';
      return;
    }
    pill.style.display = 'block';
    pill.className = 'boleta-status-pill' + (type === 'warn' ? ' warn' : (type === 'error' ? ' error' : ''));
    pill.textContent = msg;
  }

  function updatePreviewOnly() {
    const b = getCurrentBoleta();
    const total = b.items.reduce((acc, it) => acc + parseImporteNumber(it.importe), 0);
    const totalLbl = document.getElementById('boletaLiveTotalLabel');
    const canvasEl = document.getElementById('boletaPreviewCanvas');
    if (totalLbl) totalLbl.textContent = total > 0 ? `TOTAL: ${formatPesoAR(total)}` : 'TOTAL:';
    if (canvasEl) drawBoletaToCanvas(canvasEl, b);
  }

  function renderEditorUI() {
    const b = getCurrentBoleta();
    const tabsEl = document.getElementById('boletaClientTabs');
    const nameInput = document.getElementById('boletaClientName');
    const subInput = document.getElementById('boletaSubtitle');
    const footerInput = document.getElementById('boletaFooter');
    const rowsEl = document.getElementById('boletaRowsList');
    const colorBarEl = document.getElementById('boletaColorBar');

    if (tabsEl) {
      tabsEl.innerHTML = '';
      if (boletaState.boletas.length > 1) {
        boletaState.boletas.forEach((item, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'boleta-tab-btn' + (idx === boletaState.activeIndex ? ' active' : '');
          btn.textContent = `${idx + 1}. ${item.nombre || 'Sin nombre'}`;
          btn.addEventListener('click', () => {
            boletaState.activeIndex = idx;
            renderEditorUI();
          });
          tabsEl.appendChild(btn);
        });
      }
    }

    if (nameInput && nameInput.value !== (b.nombre || '')) nameInput.value = b.nombre || '';
    if (subInput && subInput.value !== (b.subtitulo || 'Mantenimiento de parque')) subInput.value = b.subtitulo || 'Mantenimiento de parque';
    if (footerInput && footerInput.value !== (b.pie || 'Gracias!')) footerInput.value = b.pie || 'Gracias!';

    if (colorBarEl) {
      const currentColor = (b.colorMain || '#095f27').toLowerCase();
      colorBarEl.innerHTML = '';
      BOLETA_COLOR_THEMES.forEach((theme) => {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.className = 'color-swatch' + (theme.main.toLowerCase() === currentColor ? ' active' : '');
        sw.style.background = theme.main;
        sw.title = theme.name;
        sw.setAttribute('aria-label', theme.name);
        sw.addEventListener('click', () => {
          b.colorMain = theme.main;
          renderEditorUI();
        });
        colorBarEl.appendChild(sw);
      });

      const customInp = document.createElement('input');
      customInp.type = 'color';
      customInp.className = 'color-custom-input';
      customInp.value = b.colorMain || '#095f27';
      customInp.title = 'Color personalizado';
      customInp.addEventListener('input', (e) => {
        b.colorMain = e.target.value;
        colorBarEl.querySelectorAll('.color-swatch').forEach((s) => s.classList.remove('active'));
        updatePreviewOnly();
      });
      colorBarEl.appendChild(customInp);
    }

    if (rowsEl) {
      rowsEl.innerHTML = '';
      b.items.forEach((row, idx) => {
        const div = document.createElement('div');
        div.className = 'boleta-row-item';

        const inpFecha = document.createElement('input');
        inpFecha.type = 'text';
        inpFecha.placeholder = '5/11';
        inpFecha.value = row.fecha || '';
        inpFecha.addEventListener('input', (e) => {
          row.fecha = e.target.value;
          updatePreviewOnly();
        });

        const inpDet = document.createElement('input');
        inpDet.type = 'text';
        inpDet.placeholder = 'Opcional';
        inpDet.value = row.detalle || '';
        inpDet.addEventListener('input', (e) => {
          row.detalle = e.target.value;
          updatePreviewOnly();
        });

        const inpImp = document.createElement('input');
        inpImp.type = 'text';
        inpImp.inputMode = 'numeric';
        inpImp.placeholder = '70000';
        inpImp.value = row.importe ? String(row.importe) : '';
        inpImp.addEventListener('input', (e) => {
          row.importe = parseImporteNumber(e.target.value);
          updatePreviewOnly();
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'boleta-row-del';
        delBtn.textContent = '✕';
        delBtn.setAttribute('aria-label', 'Quitar fila');
        delBtn.addEventListener('click', () => {
          if (b.items.length > 1) {
            b.items.splice(idx, 1);
          } else {
            b.items[0] = { fecha: '', detalle: '', importe: 0 };
          }
          renderEditorUI();
        });

        div.appendChild(inpFecha);
        div.appendChild(inpDet);
        div.appendChild(inpImp);
        div.appendChild(delBtn);
        rowsEl.appendChild(div);
      });
    }

    updatePreviewOnly();
  }

  // Compresión inteligente para fotos de cámaras Android (ahorra 4G/5G y acelera Gemini Vision)
  function compressImageForVision(file, maxSide = 1600, quality = 0.84) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Error leyendo imagen'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Imagen no válida'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxSide || height > maxSide) {
            const ratio = Math.min(maxSide / width, maxSide / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
          }
          const off = document.createElement('canvas');
          off.width = width;
          off.height = height;
          const octx = off.getContext('2d');
          octx.drawImage(img, 0, 0, width, height);
          const dataUrl = off.toDataURL('image/jpeg', quality);
          resolve({ base64: dataUrl.split(',')[1], mime: 'image/jpeg' });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  async function processPhotoFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      setStatus('Seleccione una foto válida (JPG, PNG o WEBP).', 'warn');
      return;
    }
    if (!state.apiKey) {
      setStatus('Configure primero su llave de Google Gemini en Ajustes para leer fotos.', 'error');
      return;
    }

    setStatus('⏳ Optimizando y leyendo la boleta con Viernes Vision...');

    try {
      const { base64, mime } = await compressImageForVision(file);

      const prompt = `Analiza esta foto de un cuaderno escrito a mano con cobros de mantenimiento de parque.
Extrae TODOS los clientes completos visibles en la hoja (pueden estar separados por líneas horizontales). Ignora fragmentos cortados arriba o abajo que no tengan nombre visible, salvo que toda la foto sea un solo cliente.
Para cada cliente devuelve:
- "nombre": el nombre del cliente con inicial mayúscula (ej: "German").
- "items": lista de objetos con:
  * "fecha": texto exacto como "5/11", "12/11".
  * "detalle": texto breve de cualquier aclaración, trabajo extra o nota escrita a mano junto a esa fila (ej: "poda", "veneno", "limpieza", "corte + bordeo"). Si NO hay ningún detalle escrito a mano en esa fila, devuelve cadena vacía "". No inventes detalles.
  * "importe": número entero sin signo $ ni puntos, ej: 70000 o 7000 según lo escrito.
- "totalEscrito": número entero del total escrito al pie si aparece, o null si no se ve.

Responde EXCLUSIVAMENTE con un JSON válido sin texto extra ni bloques de código, con este formato exacto:
{"boletas":[{"nombre":"German","items":[{"fecha":"5/11","detalle":"","importe":70000},{"fecha":"12/11","detalle":"poda","importe":85000}],"totalEscrito":155000}]}`;

      const modelToCall = state.model || 'gemini-3.5-flash-lite';
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${modelToCall}:generateContent?key=${state.apiKey}`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            role: 'user',
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mime, data: base64 } }
            ]
          }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json'
          }
        })
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      const json = await res.json();
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleanedJson = rawText.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();
      const parsed = JSON.parse(cleanedJson);

      const extracted = Array.isArray(parsed.boletas) ? parsed.boletas : [];
      if (extracted.length === 0) {
        setStatus('No se detectaron boletas legibles. Puede completar los campos abajo.', 'warn');
        return;
      }

      let mismatchWarning = false;
      const currentMainColor = getCurrentBoleta().colorMain || '#095f27';

      boletaState.boletas = extracted.map((b, idx) => {
        const cleanItems = (Array.isArray(b.items) ? b.items : []).map((it) => ({
          fecha: String(it.fecha || '').trim(),
          detalle: String(it.detalle || '').trim(),
          importe: parseImporteNumber(it.importe)
        }));
        if (cleanItems.length === 0) cleanItems.push({ fecha: '', detalle: '', importe: 0 });
        const calcSum = cleanItems.reduce((a, x) => a + x.importe, 0);
        if (b.totalEscrito && Math.abs(parseImporteNumber(b.totalEscrito) - calcSum) > 0) {
          mismatchWarning = true;
        }
        return {
          nombre: String(b.nombre || 'Cliente').trim(),
          subtitulo: 'Mantenimiento de parque',
          pie: 'Gracias!',
          colorMain: idx === 0 ? currentMainColor : BOLETA_COLOR_THEMES[idx % BOLETA_COLOR_THEMES.length].main,
          items: cleanItems
        };
      });
      boletaState.activeIndex = 0;
      renderEditorUI();

      if (mismatchWarning) {
        setStatus(`✓ ${extracted.length} boleta(s) leída(s). Revise los importes (puede usar «×10» si faltó un cero).`, 'warn');
      } else {
        setStatus(`✓ ${extracted.length} boleta(s) pasada(s) en limpio. Lista para compartir por WhatsApp.`);
      }
    } catch (err) {
      console.error('Error leyendo boleta:', err);
      setStatus(`No se pudo leer la foto (${err.message}). Verifique su conexión o edite manualmente.`, 'error');
    }
  }

  function getSuggestedFileName() {
    const b = getCurrentBoleta();
    const base = (b.nombre || '').trim()
      ? `Boleta_${b.nombre.trim().replace(/[<>:"/\\|?*]+/g, '_')}`
      : 'Boleta';
    return `${base}.png`;
  }

  function canvasToPngBlob(canvasEl) {
    return new Promise((resolve) => canvasEl.toBlob(resolve, 'image/png'));
  }

  async function shareBoletaToWhatsApp() {
    const canvasEl = document.getElementById('boletaPreviewCanvas');
    if (!canvasEl) return;

    const blob = await canvasToPngBlob(canvasEl);
    if (!blob) {
      setStatus('No se pudo generar la imagen de la boleta.', 'error');
      return;
    }

    const fileName = getSuggestedFileName();
    const file = new File([blob], fileName, { type: 'image/png' });
    const b = getCurrentBoleta();
    const title = b.nombre ? `Boleta ${b.nombre}` : 'Boleta Mantenimiento de parque';

    if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({
          files: [file],
          title,
          text: `${title} — Mantenimiento de parque`
        });
        setStatus('✓ Boleta lista para enviar en WhatsApp.');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }

    // Respaldo si el navegador (ej. HTTP local o PC) no habilita Web Share de archivos
    setStatus('El compartir directo requiere HTTPS en Android. Descargando PNG para enviar por WhatsApp...', 'warn');
    downloadBoletaPng(true);
  }

  function downloadBoletaPng(skipPrompt = false) {
    const canvasEl = document.getElementById('boletaPreviewCanvas');
    if (!canvasEl) return;
    const b = getCurrentBoleta();
    const defaultBase = (b.nombre || '').trim()
      ? `Boleta_${b.nombre.trim().replace(/[<>:"/\\|?*]+/g, '_')}`
      : 'Boleta';

    let finalName = `${defaultBase}.png`;
    if (!skipPrompt) {
      const chosen = prompt('¿Con qué nombre desea guardar esta boleta?', defaultBase);
      if (chosen === null) return;
      const clean = (chosen.trim() || defaultBase).replace(/[<>:"/\\|?*]+/g, '_');
      finalName = clean.toLowerCase().endsWith('.png') ? clean : `${clean}.png`;
    }

    const a = document.createElement('a');
    a.href = canvasEl.toDataURL('image/png');
    a.download = finalName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setStatus(`✓ Guardada como «${finalName}».`);
    V.showToast(`Boleta guardada: ${finalName}`);
  }

  async function copyBoletaToClipboard() {
    const canvasEl = document.getElementById('boletaPreviewCanvas');
    if (!canvasEl) return;
    try {
      const blob = await canvasToPngBlob(canvasEl);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      setStatus('✓ Boleta copiada al portapapeles.');
      V.showToast('Boleta copiada al portapapeles');
    } catch (_) {
      setStatus('Su navegador no permite copiar imágenes directo; utilice «Compartir» o «PNG».', 'warn');
    }
  }

  function openSheet() {
    const sheet = document.getElementById('boletaSheet');
    if (!sheet) return;
    // Campos vacíos al abrir (solo quedan fijos "Mantenimiento de parque" y "Gracias!")
    boletaState.boletas = [createEmptyBoleta()];
    boletaState.activeIndex = 0;
    setStatus('');
    sheet.classList.add('active');
    renderEditorUI();
  }

  function closeSheet() {
    const sheet = document.getElementById('boletaSheet');
    if (sheet) sheet.classList.remove('active');
  }

  function init() {
    const sheet = document.getElementById('boletaSheet');
    const btnClose = document.getElementById('btnCloseBoletaSheet');
    const btnCamera = document.getElementById('btnBoletaCamera');
    const btnGallery = document.getElementById('btnBoletaGallery');
    const inpCamera = document.getElementById('boletaCameraInput');
    const inpGallery = document.getElementById('boletaGalleryInput');

    const nameInput = document.getElementById('boletaClientName');
    const subInput = document.getElementById('boletaSubtitle');
    const footerInput = document.getElementById('boletaFooter');

    const btnAddRow = document.getElementById('btnBoletaAddRow');
    const btnMul10 = document.getElementById('btnBoletaMul10');
    const btnDiv10 = document.getElementById('btnBoletaDiv10');
    const btnNewClient = document.getElementById('btnBoletaNewClient');

    const btnShare = document.getElementById('btnBoletaShare');
    const btnDownload = document.getElementById('btnBoletaDownload');
    const btnCopy = document.getElementById('btnBoletaCopy');

    if (btnClose) btnClose.addEventListener('click', closeSheet);
    if (sheet) {
      sheet.addEventListener('click', (e) => {
        if (e.target === sheet) closeSheet();
      });
    }

    if (btnCamera && inpCamera) {
      btnCamera.addEventListener('click', () => inpCamera.click());
      inpCamera.addEventListener('change', (e) => {
        const f = e.target.files?.[0];
        if (f) processPhotoFile(f);
        inpCamera.value = '';
      });
    }

    if (btnGallery && inpGallery) {
      btnGallery.addEventListener('click', () => inpGallery.click());
      inpGallery.addEventListener('change', (e) => {
        const f = e.target.files?.[0];
        if (f) processPhotoFile(f);
        inpGallery.value = '';
      });
    }

    if (nameInput) {
      nameInput.addEventListener('input', (e) => {
        getCurrentBoleta().nombre = e.target.value;
        updatePreviewOnly();
      });
    }
    if (subInput) {
      subInput.addEventListener('input', (e) => {
        getCurrentBoleta().subtitulo = e.target.value;
        updatePreviewOnly();
      });
    }
    if (footerInput) {
      footerInput.addEventListener('input', (e) => {
        getCurrentBoleta().pie = e.target.value;
        updatePreviewOnly();
      });
    }

    if (btnAddRow) {
      btnAddRow.addEventListener('click', () => {
        const b = getCurrentBoleta();
        const lastImp = b.items.length ? b.items[b.items.length - 1].importe : 0;
        b.items.push({ fecha: '', detalle: '', importe: lastImp });
        renderEditorUI();
      });
    }
    if (btnMul10) {
      btnMul10.addEventListener('click', () => {
        const b = getCurrentBoleta();
        b.items.forEach((it) => { it.importe = parseImporteNumber(it.importe) * 10; });
        renderEditorUI();
      });
    }
    if (btnDiv10) {
      btnDiv10.addEventListener('click', () => {
        const b = getCurrentBoleta();
        b.items.forEach((it) => { it.importe = Math.round(parseImporteNumber(it.importe) / 10); });
        renderEditorUI();
      });
    }
    if (btnNewClient) {
      btnNewClient.addEventListener('click', () => {
        const nextTheme = BOLETA_COLOR_THEMES[boletaState.boletas.length % BOLETA_COLOR_THEMES.length];
        boletaState.boletas.push(createEmptyBoleta(nextTheme.main));
        boletaState.activeIndex = boletaState.boletas.length - 1;
        setStatus('');
        renderEditorUI();
      });
    }

    if (btnShare) btnShare.addEventListener('click', shareBoletaToWhatsApp);
    if (btnDownload) btnDownload.addEventListener('click', () => downloadBoletaPng(false));
    if (btnCopy) btnCopy.addEventListener('click', copyBoletaToClipboard);
  }

  window.Viernes.boletas = {
    init,
    open: openSheet,
    close: closeSheet,
    drawBoletaToCanvas
  };
})();
