/* ============================================================
   VIERNES MOBIL — Motor Facial Canvas Calibrado + Núcleo Atómico
   Coordenadas exactas de los 3 rostros + Ahorro de batería móvil
   ============================================================ */
(function () {
  'use strict';

  const V = window.Viernes;
  const state = V.state;

  const AVATAR_PROFILES = [
    {
      id: 'holograma_esmeralda',
      name: 'Holograma Esmeralda',
      subtitle: 'Rostro Holográfico',
      type: 'face',
      src: './avatares/09_Holograma_Particulas_Luz.jpg',
      landmarks: {
        leftEye:  { x: 0.415, y: 0.422, rx: 0.044, ry: 0.022 },
        rightEye: { x: 0.585, y: 0.422, rx: 0.044, ry: 0.022 },
        mouth:    { x: 0.500, y: 0.582, rx: 0.068, ry: 0.024 },
        forehead: { x: 0.500, y: 0.305 }
      }
    },
    {
      id: 'anime_scifi_esmeralda',
      name: 'Anime Esmeralda',
      subtitle: 'Ilustración Sci-Fi',
      type: 'face',
      preserveNaturalSkin: true,
      src: './avatares/08_Anime_SciFi_Esmeralda.jpg',
      landmarks: {
        leftEye:  { x: 0.415, y: 0.402, rx: 0.048, ry: 0.025 },
        rightEye: { x: 0.585, y: 0.402, rx: 0.048, ry: 0.025 },
        mouth:    { x: 0.500, y: 0.556, rx: 0.064, ry: 0.022 },
        forehead: { x: 0.500, y: 0.295 }
      }
    },
    {
      id: 'obsidiana_cibernetica_neon',
      name: 'Obsidiana Neón',
      subtitle: 'Escultura Cibernética',
      type: 'face',
      src: './avatares/10_Obsidiana_Cibernetica_Neon.jpg',
      landmarks: {
        leftEye:  { x: 0.422, y: 0.380, rx: 0.044, ry: 0.022 },
        rightEye: { x: 0.578, y: 0.380, rx: 0.044, ry: 0.022 },
        mouth:    { x: 0.500, y: 0.542, rx: 0.068, ry: 0.024 },
        forehead: { x: 0.500, y: 0.265 }
      }
    },
    {
      id: 'nucleo_atomico',
      name: 'Núcleo Atómico',
      subtitle: 'Núcleo Clásico',
      type: 'atom',
      src: null
    }
  ];

  const imageCache = {};
  function preloadImages() {
    AVATAR_PROFILES.forEach((p) => {
      if (p.type === 'face' && p.src && !imageCache[p.id]) {
        const img = new Image();
        img.src = p.src;
        imageCache[p.id] = img;
      }
    });
  }

  function getActiveProfile() {
    const found = AVATAR_PROFILES.find((p) => p.id === state.selectedAvatarId);
    if (!found) {
      state.selectedAvatarId = AVATAR_PROFILES[0].id;
      localStorage.setItem('viernes_selected_avatar', state.selectedAvatarId);
      return AVATAR_PROFILES[0];
    }
    return found;
  }

  // Partículas optimizadas para móvil (24 en vez de 36)
  const holoParticles = Array.from({ length: 24 }, (_, i) => ({
    angle: (i / 24) * Math.PI * 2 + Math.random() * 0.4,
    dist: 0.74 + Math.random() * 0.34,
    speed: 0.18 + Math.random() * 0.42,
    size: 1.0 + Math.random() * 1.9,
    phase: Math.random() * Math.PI * 2
  }));

  const orbits = [
    { baseRx: 135, baseRy: 48, tilt: -28 * Math.PI / 180, speed: 0.015, electrons: [{ pos: 0, trail: [] }] },
    { baseRx: 156, baseRy: 56, tilt: 36 * Math.PI / 180,  speed: 0.019, electrons: [{ pos: Math.PI * 0.75, trail: [] }] },
    { baseRx: 174, baseRy: 64, tilt: 84 * Math.PI / 180,  speed: 0.013, electrons: [{ pos: Math.PI * 1.45, trail: [] }] },
    { baseRx: 146, baseRy: 52, tilt: -66 * Math.PI / 180, speed: 0.017, electrons: [{ pos: Math.PI * 0.3,  trail: [] }] }
  ];

  const blinkState = {
    nextBlinkAt: performance.now() + 2600,
    phase: 0,
    amount: 0,
    sleepLerp: 0
  };

  let canvas = null;
  let ctx = null;
  let corePulse = 0;
  let currentSpeedMultiplier = 1.0;
  let rafId = null;
  let lastFrameMs = 0;

  // Caché offscreen del retrato ya escalado y teñido (evita ctx.filter en cada frame en Android)
  let faceCacheCanvas = null;
  let faceCacheKey = '';

  function getCachedFaceBitmap(img, profile, th, isSuspended) {
    const cacheSize = 420;
    const key = `${profile.id}|${th.hex}|${isSuspended ? 'S' : 'A'}`;
    if (faceCacheCanvas && faceCacheKey === key) {
      return faceCacheCanvas;
    }
    if (!faceCacheCanvas) {
      faceCacheCanvas = document.createElement('canvas');
      faceCacheCanvas.width = cacheSize;
      faceCacheCanvas.height = cacheSize;
    }
    const fctx = faceCacheCanvas.getContext('2d');
    fctx.clearRect(0, 0, cacheSize, cacheSize);
    fctx.save();

    const tintFilter = profile.preserveNaturalSkin
      ? ''
      : (th.isAchromatic
        ? ' saturate(0.14) brightness(1.06)'
        : (th.hueShiftDeg !== 0 ? ` hue-rotate(${th.hueShiftDeg}deg)` : ''));

    if (isSuspended) {
      fctx.filter = profile.preserveNaturalSkin
        ? 'brightness(0.52) saturate(0.45)'
        : 'brightness(0.52) saturate(0.45) hue-rotate(-135deg)';
    } else {
      fctx.filter = `contrast(1.03)${tintFilter}`;
    }
    fctx.drawImage(img, 0, 0, cacheSize, cacheSize);
    fctx.restore();

    faceCacheKey = key;
    return faceCacheCanvas;
  }

  function resizeCanvas() {
    if (!canvas || !ctx) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(48, rect.width || 184);
    const h = Math.max(48, rect.height || 184);
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // tope 2x para cuidar batería
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function updateBlinkAndSleep(nowMs) {
    const targetSleep = state.isSuspended ? 1 : 0;
    blinkState.sleepLerp += (targetSleep - blinkState.sleepLerp) * 0.1;

    if (state.isSuspended) {
      blinkState.amount = Math.max(blinkState.amount, blinkState.sleepLerp);
      return blinkState.sleepLerp;
    }

    if (blinkState.phase === 0 && nowMs >= blinkState.nextBlinkAt) {
      blinkState.phase = 1;
    }
    if (blinkState.phase === 1) {
      blinkState.amount += 0.24;
      if (blinkState.amount >= 1) {
        blinkState.amount = 1;
        blinkState.phase = 2;
      }
    } else if (blinkState.phase === 2) {
      blinkState.amount -= 0.16;
      if (blinkState.amount <= 0) {
        blinkState.amount = 0;
        blinkState.phase = 0;
        blinkState.nextBlinkAt = nowMs + 2500 + Math.random() * 3200;
      }
    }
    return Math.max(blinkState.amount, blinkState.sleepLerp);
  }

  function renderFaceAvatar(w, h, cx, cy, baseDim, scale, profile, nowMs) {
    const t = nowMs * 0.001;
    const th = V.theme.current;
    const isSuspended = state.isSuspended;
    const isSpeaking = state.isSpeaking && !isSuspended;
    const isThinking = (state.isThinking || state.isStreaming) && !isSuspended;
    const isListening = state.isListening && !isSuspended && !isSpeaking && !isThinking;

    const voiceEnergy = isSuspended ? 0 : V.voice.getLiveVoiceEnergy(t);
    const eyelidClosure = updateBlinkAndSleep(nowMs);

    const radius = baseDim * 0.43;
    const imgSize = radius * 2.02;

    const breathSpeed = isSuspended ? 0.85 : (isSpeaking ? 2.6 : (isThinking ? 1.9 : 1.35));
    const breathWave = Math.sin(t * breathSpeed);
    const floatY = breathWave * (isSuspended ? 1.2 : (isSpeaking ? 1.8 + voiceEnergy * 1.8 : 2.2)) * scale;
    const headScale = 1 + breathWave * 0.007 + (isSpeaking ? voiceEnergy * 0.015 : 0);
    const headTilt = isThinking
      ? Math.sin(t * 1.45) * 0.028
      : (isSpeaking ? Math.sin(t * 2.3) * 0.014 * (0.4 + voiceEnergy) : Math.sin(t * 0.7) * 0.006);

    // 1. Halo holográfico reactivo
    const auraR = radius * (isSpeaking ? 1.25 + voiceEnergy * 0.12 : (isThinking ? 1.23 : 1.18));
    const auraGrad = ctx.createRadialGradient(cx, cy + floatY, radius * 0.45, cx, cy + floatY, auraR);
    if (isSuspended) {
      auraGrad.addColorStop(0, 'rgba(255, 59, 92, 0.26)');
      auraGrad.addColorStop(0.65, 'rgba(190, 24, 60, 0.10)');
    } else if (isThinking) {
      auraGrad.addColorStop(0, 'rgba(251, 191, 36, 0.34)');
      auraGrad.addColorStop(0.55, `rgba(${th.rgb}, 0.22)`);
    } else if (isSpeaking) {
      auraGrad.addColorStop(0, `rgba(${th.rgb}, ${0.42 + voiceEnergy * 0.34})`);
      auraGrad.addColorStop(0.6, `rgba(${th.brightRgb}, ${0.18 + voiceEnergy * 0.18})`);
    } else {
      auraGrad.addColorStop(0, `rgba(${th.rgb}, ${isListening ? 0.38 : 0.26})`);
      auraGrad.addColorStop(0.65, `rgba(${th.deepRgb}, 0.10)`);
    }
    auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = auraGrad;
    ctx.beginPath();
    ctx.arc(cx, cy + floatY, auraR, 0, Math.PI * 2);
    ctx.fill();

    // 2. Retrato circular con animaciones faciales calibradas
    const img = imageCache[profile.id];
    const lm = profile.landmarks;

    ctx.save();
    ctx.translate(cx, cy + floatY);
    ctx.rotate(headTilt);
    ctx.scale(headScale, headScale);

    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();

    if (img && img.complete && img.naturalWidth > 0) {
      // Usar retrato pre-cacheado (cero ctx.filter por frame => cero tirones en audio/UI Android)
      const faceSrc = getCachedFaceBitmap(img, profile, th, isSuspended);
      ctx.drawImage(faceSrc, -imgSize / 2, -imgSize / 2, imgSize, imgSize);

      // Brillo reactivo ligero sin filtro de software
      if (isSpeaking && voiceEnergy > 0.05) {
        ctx.fillStyle = `rgba(${th.lightRgb}, ${voiceEnergy * 0.08})`;
        ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      } else if (isThinking) {
        ctx.fillStyle = `rgba(254, 240, 138, ${0.04 + Math.sin(t * 5) * 0.025})`;
        ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      }

      // A) Articulación labial holográfica al hablar
      if (isSpeaking && voiceEnergy > 0.025 && lm && lm.mouth) {
        const mx = (lm.mouth.x - 0.5) * imgSize;
        const my = (lm.mouth.y - 0.5) * imgSize;
        const mrx = lm.mouth.rx * imgSize;
        const mry = lm.mouth.ry * imgSize;
        const jawDrop = voiceEnergy * (radius * 0.036);

        const fw = faceSrc.width;
        const fh = faceSrc.height;
        const sx = fw * (lm.mouth.x - 0.105);
        const sy = fh * (lm.mouth.y + 0.002);
        const sw = fw * 0.21;
        const sh = fh * 0.12;
        const dx = mx - imgSize * 0.105;
        const dy = my + imgSize * 0.002 + jawDrop;
        const dw = imgSize * 0.21;
        const dh = imgSize * 0.12;

        ctx.save();
        ctx.beginPath();
        ctx.ellipse(mx, my + jawDrop * 0.8 + dh * 0.35, mrx * 1.45, dh * 0.55, 0, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(faceSrc, sx, sy, sw, sh, dx, dy, dw, dh);
        ctx.restore();

        const openH = Math.max(1.1, mry * (0.28 + voiceEnergy * 1.15));
        const mouthInner = ctx.createRadialGradient(mx, my + jawDrop * 0.45, 0.5, mx, my + jawDrop * 0.45, mrx * 0.95);
        mouthInner.addColorStop(0, `rgba(${th.lightRgb}, ${0.42 * voiceEnergy})`);
        mouthInner.addColorStop(0.5, `rgba(${th.rgb}, ${0.34 * voiceEnergy})`);
        mouthInner.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = mouthInner;
        ctx.beginPath();
        ctx.ellipse(mx, my + jawDrop * 0.45, mrx * (0.68 + voiceEnergy * 0.24), openH, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(${th.lightRgb}, ${0.35 + voiceEnergy * 0.45})`;
        ctx.lineWidth = 1.0;
        ctx.beginPath();
        ctx.ellipse(mx, my + jawDrop * 0.45, mrx * (0.65 + voiceEnergy * 0.18), openH * 0.62, 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      // B) Parpadeo natural y párpados carmesí en suspensión
      if (eyelidClosure > 0.02 && lm && lm.leftEye && lm.rightEye) {
        [lm.leftEye, lm.rightEye].forEach((eye) => {
          const ex = (eye.x - 0.5) * imgSize;
          const ey = (eye.y - 0.5) * imgSize;
          const erx = eye.rx * imgSize * 1.15;
          const ery = eye.ry * imgSize * 1.25;

          ctx.save();
          ctx.beginPath();
          ctx.ellipse(ex, ey, erx, ery, 0, 0, Math.PI * 2);
          ctx.clip();

          const lidH = ery * 2.15 * eyelidClosure;
          const lidGrad = ctx.createLinearGradient(ex, ey - ery, ex, ey - ery + lidH);
          if (isSuspended) {
            lidGrad.addColorStop(0, 'rgba(28, 8, 16, 0.94)');
            lidGrad.addColorStop(0.8, 'rgba(42, 12, 24, 0.90)');
            lidGrad.addColorStop(1, 'rgba(255, 59, 92, 0.42)');
          } else {
            lidGrad.addColorStop(0, `rgba(${th.darkerRgb}, 0.92)`);
            lidGrad.addColorStop(0.82, `rgba(${th.darkRgb}, 0.88)`);
            lidGrad.addColorStop(1, `rgba(${th.rgb}, 0.48)`);
          }
          ctx.fillStyle = lidGrad;
          ctx.fillRect(ex - erx, ey - ery, erx * 2, lidH);

          ctx.strokeStyle = isSuspended
            ? `rgba(255, 92, 122, ${0.55 * eyelidClosure})`
            : `rgba(${th.lightRgb}, ${0.65 * eyelidClosure})`;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.moveTo(ex - erx * 0.82, ey - ery + lidH - 1);
          ctx.quadraticCurveTo(ex, ey - ery + lidH + (isSuspended ? 3.2 : 1.8), ex + erx * 0.82, ey - ery + lidH - 1);
          ctx.stroke();
          ctx.restore();
        });
      }

      // C) Brillo cognitivo al pensar
      if (isThinking && lm && lm.forehead) {
        const fx = (lm.forehead.x - 0.5) * imgSize;
        const fy = (lm.forehead.y - 0.5) * imgSize;
        const thinkPulse = 0.5 + 0.5 * Math.sin(t * 6.5);
        const fGrad = ctx.createRadialGradient(fx, fy, 2, fx, fy, radius * 0.44);
        fGrad.addColorStop(0, `rgba(254, 240, 138, ${0.22 + thinkPulse * 0.16})`);
        fGrad.addColorStop(0.5, `rgba(${th.rgb}, ${0.10 + thinkPulse * 0.08})`);
        fGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = fGrad;
        ctx.beginPath();
        ctx.arc(fx, fy, radius * 0.44, 0, Math.PI * 2);
        ctx.fill();
      }

      // D) Línea de escaneo holográfica
      const scanY = ((t * (isThinking ? 72 : (isSpeaking ? 48 : 22))) % (radius * 2.4)) - radius * 1.2;
      const scanGrad = ctx.createLinearGradient(0, scanY - 12, 0, scanY + 12);
      const scanRgb = isSuspended ? '255, 59, 92' : (isThinking ? '251, 191, 36' : th.rgb);
      scanGrad.addColorStop(0, `rgba(${scanRgb}, 0)`);
      scanGrad.addColorStop(0.5, `rgba(${scanRgb}, ${isSuspended ? 0.07 : (isSpeaking ? 0.16 : 0.09)})`);
      scanGrad.addColorStop(1, `rgba(${scanRgb}, 0)`);
      ctx.fillStyle = scanGrad;
      ctx.fillRect(-radius, scanY - 12, radius * 2, 24);

      if (isSuspended) {
        ctx.fillStyle = 'rgba(255, 32, 82, 0.18)';
        ctx.fillRect(-radius, -radius, radius * 2, radius * 2);
      }
    }

    // Viñeta radial para fundir en OLED oscuro
    const vig = ctx.createRadialGradient(0, 0, radius * 0.78, 0, 0, radius);
    vig.addColorStop(0, 'rgba(5, 6, 9, 0)');
    vig.addColorStop(0.84, 'rgba(5, 6, 9, 0.25)');
    vig.addColorStop(1, 'rgba(5, 6, 9, 0.96)');
    ctx.fillStyle = vig;
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 3. Anillos HUD exteriores
    ctx.save();
    ctx.translate(cx, cy + floatY);
    const ringR = radius * 1.035;

    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = isSuspended
      ? 'rgba(255, 59, 92, 0.45)'
      : (isThinking
        ? 'rgba(251, 191, 36, 0.55)'
        : (isSpeaking
          ? `rgba(${th.rgb}, ${0.52 + voiceEnergy * 0.42})`
          : `rgba(${th.rgb}, ${isListening ? 0.45 + Math.sin(t * 3.5) * 0.14 : 0.28})`));
    ctx.lineWidth = isSpeaking ? 1.8 + voiceEnergy * 1.2 : 1.4;
    ctx.stroke();

    const rotSpeed = isSuspended ? 0.12 : (isThinking ? 2.4 : (isSpeaking ? 1.15 : 0.35));
    const arcAngle = t * rotSpeed;
    ctx.lineWidth = isThinking ? 2.4 : 1.6;
    ctx.lineCap = 'round';
    ctx.strokeStyle = isSuspended
      ? 'rgba(255, 59, 92, 0.55)'
      : (isThinking ? 'rgba(254, 240, 138, 0.85)' : `rgba(${th.brightRgb}, 0.65)`);

    ctx.beginPath();
    ctx.arc(0, 0, ringR + 4, arcAngle, arcAngle + Math.PI * (isThinking ? 0.55 : 0.32));
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, ringR + 4, arcAngle + Math.PI, arcAngle + Math.PI + Math.PI * (isThinking ? 0.55 : 0.32));
    ctx.stroke();

    // 4. Ecualizador vocal semicircular inferior al hablar
    if (isSpeaking && voiceEnergy > 0.02 && baseDim > 90) {
      const bars = 22;
      const startA = Math.PI * 0.22;
      const endA = Math.PI * 0.78;
      for (let i = 0; i < bars; i++) {
        const frac = i / (bars - 1);
        const a = startA + frac * (endA - startA);
        const bell = Math.sin(frac * Math.PI);
        const wave = 0.45 + 0.55 * Math.abs(Math.sin(t * 14 + i * 0.65));
        const barLen = (2.5 + voiceEnergy * 15 * bell * wave) * scale;
        ctx.strokeStyle = `rgba(${th.rgb}, ${0.45 + bell * 0.5})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * (ringR + 2), Math.sin(a) * (ringR + 2));
        ctx.lineTo(Math.cos(a) * (ringR + 2 + barLen), Math.sin(a) * (ringR + 2 + barLen));
        ctx.stroke();
      }
    }

    // 5. Partículas holográficas (omitir en modo mini compact de 54px)
    if (baseDim > 90) {
      holoParticles.forEach((p) => {
        const pSpeed = p.speed * (isSuspended ? 0.25 : (isThinking ? 2.1 : (isSpeaking ? 1.5 : 0.75)));
        p.angle += 0.004 * pSpeed;
        const px = Math.cos(p.angle) * radius * p.dist;
        const py = Math.sin(p.angle) * radius * p.dist - ((t * 14 * pSpeed + p.phase * 20) % 24) + 12;
        const alpha = (0.28 + 0.5 * (0.5 + 0.5 * Math.sin(t * 2.5 + p.phase))) * (isSuspended ? 0.5 : 1);

        ctx.fillStyle = isSuspended
          ? `rgba(255, 75, 110, ${alpha})`
          : (isThinking ? `rgba(254, 240, 138, ${alpha})` : `rgba(${th.softRgb}, ${alpha})`);
        ctx.beginPath();
        ctx.arc(px, py, p.size * (isSpeaking ? 1 + voiceEnergy * 0.35 : 1), 0, Math.PI * 2);
        ctx.fill();
      });
    }

    ctx.restore();
  }

  function renderAtomCore(w, h, cx, cy, baseDim, scale) {
    const th = V.theme.current;
    const isSuspended = state.isSuspended;
    const isSpeaking = state.isSpeaking && !isSuspended;
    const isThinking = (state.isThinking || state.isStreaming) && !isSuspended;
    const isActive = isThinking || isSpeaking;

    const targetSpeed = isSuspended ? 0.2 : (isThinking ? 4.4 : (isSpeaking ? 2.8 : 1.0));
    currentSpeedMultiplier += (targetSpeed - currentSpeedMultiplier) * 0.1;

    corePulse += isSpeaking ? 0.035 : (isActive ? 0.01 : 0.003);
    let breath = Math.sin(corePulse);
    if (isSpeaking) {
      breath = Math.sin(corePulse * 2.5) * 0.7 + Math.cos(corePulse * 4.5) * 0.5;
    }

    const coreBaseR = baseDim * (isSpeaking ? 0.1 : (isActive ? 0.106 : 0.092));
    const coreR = coreBaseR + breath * (isSpeaking ? 4.2 : 2.2) * scale;

    // Aura
    const auraR = coreR * 2.8;
    const auraGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, auraR);
    if (isSuspended) {
      auraGrad.addColorStop(0, 'rgba(255, 59, 92, 0.36)');
      auraGrad.addColorStop(0.6, 'rgba(190, 24, 60, 0.12)');
    } else if (isThinking) {
      auraGrad.addColorStop(0, 'rgba(251, 191, 36, 0.45)');
      auraGrad.addColorStop(0.5, 'rgba(245, 158, 11, 0.16)');
    } else {
      auraGrad.addColorStop(0, `rgba(${th.rgb}, ${isSpeaking ? 0.62 : 0.42})`);
      auraGrad.addColorStop(0.5, `rgba(${th.deepRgb}, 0.16)`);
    }
    auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = auraGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, auraR, 0, Math.PI * 2);
    ctx.fill();

    // Órbitas
    const atomScale = baseDim / 380;
    orbits.forEach((orbit) => {
      const rx = orbit.baseRx * atomScale;
      const ry = orbit.baseRy * atomScale;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(orbit.tilt);

      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = isSuspended
        ? 'rgba(255, 59, 92, 0.28)'
        : (isThinking ? 'rgba(254, 240, 138, 0.42)' : `rgba(${th.lightRgb}, 0.32)`);
      ctx.lineWidth = isActive ? 1.4 : 1.0;
      ctx.stroke();

      orbit.electrons.forEach((el) => {
        el.pos += orbit.speed * currentSpeedMultiplier;
        const ex = Math.cos(el.pos) * rx;
        const ey = Math.sin(el.pos) * ry;
        el.trail.push({ x: ex, y: ey });
        const maxTrail = isActive ? 14 : 8;
        if (el.trail.length > maxTrail) el.trail.shift();

        el.trail.forEach((pt, ti) => {
          const f = (ti + 1) / el.trail.length;
          ctx.fillStyle = isSuspended
            ? `rgba(255, 59, 92, ${f * 0.5})`
            : (isThinking ? `rgba(251, 191, 36, ${f * 0.5})` : `rgba(${th.rgb}, ${f * 0.65})`);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, (isActive ? 2.6 : 2.0) * f, 0, Math.PI * 2);
          ctx.fill();
        });

        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(ex, ey, isActive ? 3.8 : 3.0, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.restore();
    });

    // Núcleo central
    const coreGrad = ctx.createRadialGradient(cx, cy, 1, cx, cy, coreR);
    if (isSuspended) {
      coreGrad.addColorStop(0, '#ffe4e6');
      coreGrad.addColorStop(0.45, '#ff3b5c');
      coreGrad.addColorStop(1, '#4c0519');
    } else if (isThinking) {
      coreGrad.addColorStop(0, '#ffffff');
      coreGrad.addColorStop(0.3, '#fef08a');
      coreGrad.addColorStop(0.7, '#f59e0b');
      coreGrad.addColorStop(1, '#9a3412');
    } else {
      coreGrad.addColorStop(0, '#ffffff');
      coreGrad.addColorStop(0.22, th.light);
      coreGrad.addColorStop(0.48, th.main);
      coreGrad.addColorStop(0.8, th.dark);
      coreGrad.addColorStop(1, th.darker);
    }
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();
  }

  function renderFrame(nowMs) {
    rafId = requestAnimationFrame(renderFrame);
    if (document.hidden || !canvas || !ctx) return;

    // Ahorro de batería y fluidez de audio: 24 FPS en reposo, ~36 FPS activo (suave sin ahogar TTS en Android)
    const isBusy = state.isSpeaking || state.isThinking || state.isStreaming || state.isListening;
    const minInterval = isBusy ? 26 : (state.batterySaver ? 42 : 26);
    if (nowMs - lastFrameMs < minInterval) return;
    lastFrameMs = nowMs;

    resizeCanvas();
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 184;
    const h = rect.height || 184;
    const cx = w / 2;
    const cy = h / 2;
    const baseDim = Math.min(w, h);
    const scale = Math.max(0.45, baseDim / 260);

    ctx.clearRect(0, 0, w, h);
    const active = getActiveProfile();
    if (active.type === 'face') {
      renderFaceAvatar(w, h, cx, cy, baseDim, scale, active, nowMs);
    } else {
      renderAtomCore(w, h, cx, cy, baseDim, scale);
    }
  }

  function updateAvatarLabels() {
    const active = getActiveProfile();
    const lbl = document.getElementById('activeAvatarLabel');
    if (lbl) lbl.textContent = active.name;
    renderAvatarPickerGrid();
  }

  function selectAvatar(id) {
    const found = AVATAR_PROFILES.find((p) => p.id === id);
    if (!found) return;
    state.selectedAvatarId = found.id;
    localStorage.setItem('viernes_selected_avatar', found.id);
    updateAvatarLabels();
  }

  function cycleAvatar() {
    const idx = AVATAR_PROFILES.findIndex((p) => p.id === state.selectedAvatarId);
    const next = AVATAR_PROFILES[(idx + 1) % AVATAR_PROFILES.length];
    selectAvatar(next.id);
    V.showToast(`Avatar: ${next.name}`);
  }

  function renderAvatarPickerGrid() {
    const grid = document.getElementById('avatarPickerGrid');
    if (!grid) return;
    const active = getActiveProfile();
    grid.innerHTML = '';

    AVATAR_PROFILES.forEach((p) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'avatar-option-card' + (p.id === active.id ? ' active' : '');
      card.innerHTML = p.src
        ? `<img src="${p.src}" alt="${p.name}" class="avatar-thumb"><div class="avatar-option-name">${p.name}</div><div class="avatar-option-sub">${p.subtitle}</div>`
        : `<div class="avatar-thumb-atom">⚛</div><div class="avatar-option-name">${p.name}</div><div class="avatar-option-sub">${p.subtitle}</div>`;
      card.addEventListener('click', () => {
        selectAvatar(p.id);
      });
      grid.appendChild(card);
    });
  }

  function init() {
    canvas = document.getElementById('coreCanvas');
    if (!canvas) return;
    ctx = canvas.getContext('2d');
    preloadImages();
    resizeCanvas();
    updateAvatarLabels();

    window.addEventListener('resize', resizeCanvas);
    if (!rafId) {
      rafId = requestAnimationFrame(renderFrame);
    }
  }

  window.Viernes.avatar = {
    PROFILES: AVATAR_PROFILES,
    init,
    selectAvatar,
    cycleAvatar,
    getActiveProfile,
    renderAvatarPickerGrid,
    resizeCanvas
  };
})();
