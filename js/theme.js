/* ============================================================
   VIERNES MOBIL — Paleta Dinámica de Colores de la Interfaz
   8 presets calibrados + color libre con variables CSS --theme-*
   ============================================================ */
(function () {
  'use strict';

  const INTERFACE_COLOR_PRESETS = [
    { id: 'verde',   name: 'Verde Neón (Original)', hex: '#00ff66' },
    { id: 'violeta', name: 'Violeta Neón',          hex: '#a855f7' },
    { id: 'azul',    name: 'Azul Eléctrico',        hex: '#3b82f6' },
    { id: 'cian',    name: 'Cian Hielo',            hex: '#00e5ff' },
    { id: 'rosa',    name: 'Rosa Neón',             hex: '#ff2e93' },
    { id: 'dorado',  name: 'Ámbar Dorado',          hex: '#f59e0b' },
    { id: 'rojo',    name: 'Rojo Rubí',             hex: '#ff3b3b' },
    { id: 'platino', name: 'Blanco Platino',        hex: '#e2e8f0' }
  ];

  function hexToRgbTuple(hex) {
    const clean = String(hex || '#00ff66').replace('#', '').trim();
    if (clean.length !== 6) return [0, 255, 102];
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16)
    ];
  }

  function rgbToHexStr(r, g, b) {
    return '#' + [r, g, b]
      .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
      .join('');
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h = 0, s = 0;
    const l = (max + min) / 2;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        case b: h = (r - g) / d + 4; break;
      }
      h *= 60;
    }
    return { h, s, l };
  }

  function mixRgb(rgb, targetRgb, t) {
    return [
      Math.round(rgb[0] + (targetRgb[0] - rgb[0]) * t),
      Math.round(rgb[1] + (targetRgb[1] - rgb[1]) * t),
      Math.round(rgb[2] + (targetRgb[2] - rgb[2]) * t)
    ];
  }

  function computeInterfaceTheme(hex) {
    const safeHex = /^#[0-9a-fA-F]{6}$/.test(String(hex || '').trim())
      ? String(hex).trim().toLowerCase()
      : '#00ff66';
    const base = hexToRgbTuple(safeHex);
    const brightRgb = mixRgb(base, [255, 255, 255], 0.22);
    const softRgb = mixRgb(base, [255, 255, 255], 0.48);
    const lightRgb = mixRgb(base, [255, 255, 255], 0.72);
    const midRgb = mixRgb(base, [0, 0, 0], 0.20);
    const deepRgb = mixRgb(base, [0, 0, 0], 0.38);
    const darkRgb = mixRgb(base, [0, 0, 0], 0.68);
    const darkerRgb = mixRgb(base, [0, 0, 0], 0.85);
    const hsl = rgbToHsl(base[0], base[1], base[2]);
    const isDefaultGreen = safeHex === '#00ff66';
    const hueShiftDeg = isDefaultGreen ? 0 : Math.round(hsl.h - 144);
    const isAchromatic = hsl.s < 0.16;

    return {
      hex: safeHex,
      main: safeHex,
      rgb: `${base[0]}, ${base[1]}, ${base[2]}`,
      bright: rgbToHexStr(...brightRgb),
      brightRgb: `${brightRgb[0]}, ${brightRgb[1]}, ${brightRgb[2]}`,
      soft: rgbToHexStr(...softRgb),
      softRgb: `${softRgb[0]}, ${softRgb[1]}, ${softRgb[2]}`,
      light: rgbToHexStr(...lightRgb),
      lightRgb: `${lightRgb[0]}, ${lightRgb[1]}, ${lightRgb[2]}`,
      mid: rgbToHexStr(...midRgb),
      deep: rgbToHexStr(...deepRgb),
      deepRgb: `${deepRgb[0]}, ${deepRgb[1]}, ${deepRgb[2]}`,
      dark: rgbToHexStr(...darkRgb),
      darkRgb: `${darkRgb[0]}, ${darkRgb[1]}, ${darkRgb[2]}`,
      darker: rgbToHexStr(...darkerRgb),
      darkerRgb: `${darkerRgb[0]}, ${darkerRgb[1]}, ${darkerRgb[2]}`,
      hueShiftDeg,
      isAchromatic
    };
  }

  let currentTheme = computeInterfaceTheme(
    localStorage.getItem('viernes_interface_theme_color') || '#00ff66'
  );

  function applyInterfaceTheme(hex, save = true) {
    currentTheme = computeInterfaceTheme(hex);
    const t = currentTheme;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--theme-main', t.main);
    rootStyle.setProperty('--theme-rgb', t.rgb);
    rootStyle.setProperty('--theme-bright', t.bright);
    rootStyle.setProperty('--theme-bright-rgb', t.brightRgb);
    rootStyle.setProperty('--theme-soft', t.soft);
    rootStyle.setProperty('--theme-light', t.light);
    rootStyle.setProperty('--theme-deep', t.deep);
    rootStyle.setProperty('--theme-deep-rgb', t.deepRgb);

    if (save) {
      localStorage.setItem('viernes_interface_theme_color', t.hex);
    }
  }

  function renderInterfaceColorPalette() {
    const bar = document.getElementById('interfaceColorBar');
    const note = document.getElementById('interfaceColorNote');
    if (!bar) return;

    const activeHex = currentTheme.hex.toLowerCase();
    bar.innerHTML = '';

    INTERFACE_COLOR_PRESETS.forEach((preset) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch' + (preset.hex.toLowerCase() === activeHex ? ' active' : '');
      btn.style.background = preset.hex;
      btn.title = preset.name;
      btn.setAttribute('aria-label', preset.name);
      btn.addEventListener('click', () => {
        applyInterfaceTheme(preset.hex, true);
        renderInterfaceColorPalette();
      });
      bar.appendChild(btn);
    });

    const customInput = document.createElement('input');
    customInput.type = 'color';
    customInput.className = 'color-custom-input';
    customInput.value = currentTheme.hex;
    customInput.title = 'Elegir color personalizado';
    customInput.addEventListener('input', (e) => {
      applyInterfaceTheme(e.target.value, true);
      bar.querySelectorAll('.color-swatch').forEach((s) => s.classList.remove('active'));
      if (note) note.textContent = `Color personalizado (${e.target.value.toUpperCase()})`;
    });
    bar.appendChild(customInput);

    const matched = INTERFACE_COLOR_PRESETS.find((p) => p.hex.toLowerCase() === activeHex);
    if (note) {
      note.textContent = matched
        ? `Tema activo: ${matched.name}`
        : `Color personalizado (${activeHex.toUpperCase()})`;
    }
  }

  window.Viernes.theme = {
    PRESETS: INTERFACE_COLOR_PRESETS,
    get current() { return currentTheme; },
    computeInterfaceTheme,
    applyInterfaceTheme,
    renderInterfaceColorPalette
  };
})();
