/**
 * TREASURE GRID — Illinois map + signal targets + GPS (Leaflet 2D)
 */

(function () {
  const STORAGE_KEY = 'treasure-grid-completed';
  /** Progression: XP per completed signal; XP required per level tier (linear) */
  const XP_PER_SIGNAL = 100;
  const XP_PER_LEVEL = 500;
  const MEMENTO_SKIP_KEY = 'treasure-memento-skip';
  const MEMENTO_LOCAL_KEY = 'treasure-memento-local-uploaded';
  const FIRST_REVIEW_SKIP_KEY = 'treasure-first-review-skip';
  /** User must be within [min, max] m (or closer than min) to get the completion prompt */
  const PROXIMITY_PROMPT_MIN_M = 10;
  const PROXIMITY_PROMPT_MAX_M = 100;

  /** Illinois bounds (fallback if not using Zathura Chicago board) */
  const REGION_VIEW = {
    lat: 41.8781,
    lng: -87.6298,
    latMin: 36.95,
    latMax: 42.55,
    lngMin: -91.55,
    lngMax: -86.95
  };

  /** Zathura-style game board: framed map, numbered spaces, Chicago focus */
  const ZATHURA_BOARD = true;
  /** SW / NE corners — expanded Chicago board so all current markers fit (incl. Beverly) */
  const ZATHURA_SW = [41.7, -87.71];
  const ZATHURA_NE = [41.93, -87.59];

  let mementoPreviewObjectUrl = null;

  // State
  let illinoisMap = null;
  let mapLayerSignals = null;
  let mapLayerCities = null;
  let mapRefreshRaf = null;
  /** Prevents map background click from closing clue right after marker click */
  let pointJustClicked = false;

  function markMapInteraction() {
    pointJustClicked = true;
    setTimeout(() => {
      pointJustClicked = false;
    }, 250);
  }

  let signals = [];
  let playerPos = null;
  let foundSignalIds = new Set();
  let nearestDistance = null;
  let watchId = null;
  /** Dismissed "NOT YET" for a signal — cleared when user moves beyond max range */
  let proximityPromptDismissedIds = new Set();

  function isMobile() {
    return window.innerWidth <= 768 || 'ontouchstart' in window;
  }

  /** Smaller markers on phones */
  function isPhoneView() {
    return window.innerWidth <= 768;
  }

  function loadCompletedIds() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const ids = JSON.parse(stored);
        if (Array.isArray(ids)) foundSignalIds = new Set(ids);
      }
    } catch (_) {}
  }

  function saveCompletedIds() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...foundSignalIds]));
    } catch (_) {}
  }

  function getRankTitle(level) {
    if (level <= 1) return 'INITIATE';
    if (level <= 2) return 'PATHFINDER';
    if (level <= 4) return 'SCOUT';
    if (level <= 6) return 'VOYAGER';
    if (level <= 9) return 'EXPLORER';
    if (level <= 12) return 'RANGER';
    return 'MASTER SEEKER';
  }

  function getProgressionStats() {
    const completedCount = foundSignalIds.size;
    const totalXp = completedCount * XP_PER_SIGNAL;
    const level = Math.max(1, 1 + Math.floor(totalXp / XP_PER_LEVEL));
    const xpIntoLevel = totalXp % XP_PER_LEVEL;
    const pctInLevel = XP_PER_LEVEL > 0 ? (xpIntoLevel / XP_PER_LEVEL) * 100 : 0;
    const rankTitle = getRankTitle(level);
    return {
      completedCount,
      totalXp,
      level,
      xpIntoLevel,
      xpToNextLevel: XP_PER_LEVEL - xpIntoLevel,
      pctInLevel,
      rankTitle
    };
  }

  function updateProgressionDisplay() {
    const p = getProgressionStats();
    const rankEl = document.getElementById('player-rank');
    const lvlEl = document.getElementById('player-level');
    const barEl = document.getElementById('xp-bar-fill');
    const segEl = document.getElementById('xp-segment-label');
    const totEl = document.getElementById('progression-total-xp');
    const cntEl = document.getElementById('progression-completed-count');
    const summaryEl = document.getElementById('progression-summary');

    if (rankEl) rankEl.textContent = p.rankTitle;
    if (lvlEl) lvlEl.textContent = String(p.level);
    if (barEl) barEl.style.width = `${Math.min(100, Math.max(0, p.pctInLevel))}%`;
    if (segEl) segEl.textContent = `${p.xpIntoLevel} / ${XP_PER_LEVEL} XP`;
    if (totEl) totEl.textContent = String(p.totalXp);
    if (cntEl) cntEl.textContent = String(p.completedCount);

    if (summaryEl) {
      summaryEl.innerHTML = `
        <div class="progression-summary-rank">${escapeHtml(p.rankTitle)} <span class="progression-summary-lvl">LVL ${p.level}</span></div>
        <div class="progression-summary-meta">${p.totalXp} XP total • ${p.completedCount} signal${p.completedCount === 1 ? '' : 's'} found</div>
        <div class="progression-summary-bar" aria-hidden="true"><span style="width:${Math.min(100, Math.max(0, p.pctInLevel))}%"></span></div>
      `;
    }
  }

  // DOM refs
  const elCount = document.getElementById('signal-count');
  const elPlayerStatus = document.getElementById('player-status');
  const elNearest = document.getElementById('nearest-distance');
  const elScanStatus = document.getElementById('scan-status');
  const elSystemStatus = document.getElementById('system-status');
  const captureNotification = document.getElementById('capture-notification');
  const captureClue = document.getElementById('capture-clue');
  const clueTooltip = document.getElementById('clue-tooltip');
  const clueBody = document.getElementById('clue-body');
  const proximityModal = document.getElementById('proximity-complete-modal');
  const proximityModalDistance = document.getElementById('proximity-modal-distance');
  const proximityModalBody = document.getElementById('proximity-modal-body');
  const proximityCompleteBtn = document.getElementById('proximity-complete-btn');
  const proximityDismissBtn = document.getElementById('proximity-dismiss-btn');
  const proximityModalBackdrop = document.getElementById('proximity-modal-backdrop');
  const mementoModal = document.getElementById('memento-modal');
  const mementoModalBackdrop = document.getElementById('memento-modal-backdrop');
  const mementoFileInput = document.getElementById('memento-file-input');
  const mementoChooseBtn = document.getElementById('memento-choose-btn');
  const mementoCameraBtn = document.getElementById('memento-camera-btn');
  const mementoUploadBtn = document.getElementById('memento-upload-btn');
  const mementoSkipBtn = document.getElementById('memento-skip-btn');
  const mementoError = document.getElementById('memento-error');
  const mementoPreviewWrap = document.getElementById('memento-preview-wrap');
  const mementoPreview = document.getElementById('memento-preview');
  const firstReviewModal = document.getElementById('first-review-modal');
  const firstReviewBackdrop = document.getElementById('first-review-modal-backdrop');
  const firstReviewSubmitBtn = document.getElementById('first-review-submit-btn');
  const firstReviewSkipBtn = document.getElementById('first-review-skip-btn');
  const firstReviewError = document.getElementById('first-review-error');
  const firstReviewStarsWrap = document.getElementById('first-review-stars');
  const firstReviewHint = document.getElementById('first-review-hint');

  let firstReviewSelectedStars = 0;

  // ============== HAVERSINE DISTANCE ==============
  function toNum(v) {
    if (v === null || v === undefined) return NaN;
    const n = typeof v === 'number' ? v : parseFloat(String(v).trim());
    return Number.isFinite(n) ? n : NaN;
  }

  function getDistanceMeters(lat1, lon1, lat2, lon2) {
    const a1 = toNum(lat1);
    const o1 = toNum(lon1);
    const a2 = toNum(lat2);
    const o2 = toNum(lon2);
    if (![a1, o1, a2, o2].every(Number.isFinite)) return NaN;
    const R = 6371e3;
    const φ1 = (a1 * Math.PI) / 180;
    const φ2 = (a2 * Math.PI) / 180;
    const Δφ = ((a2 - a1) * Math.PI) / 180;
    const Δλ = ((o2 - o1) * Math.PI) / 180;
    const a =
      Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
      Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  /** Same logical spot (handles float noise + identical test coords) */
  function coordinatesMatch(playerPos, signal, epsDeg = 1e-7) {
    if (!playerPos || !signal) return false;
    const plat = toNum(playerPos.lat);
    const plng = toNum(playerPos.lng);
    const slat = toNum(signal.latitude);
    const slng = toNum(signal.longitude);
    if (![plat, plng, slat, slng].every(Number.isFinite)) return false;
    return Math.abs(plat - slat) < epsDeg && Math.abs(plng - slng) < epsDeg;
  }

  function getDistanceToSignalMeters(playerPos, signal) {
    if (!playerPos || !signal) return NaN;
    return getDistanceMeters(playerPos.lat, playerPos.lng, signal.latitude, signal.longitude);
  }

  /** World major cities for globe labels (lat/lng ~ city center) */
  const MAJOR_CITIES = [
    { name: 'New York', lat: 40.7128, lng: -74.006 },
    { name: 'Los Angeles', lat: 34.0522, lng: -118.2437 },
    { name: 'Chicago', lat: 41.8781, lng: -87.6298 },
    { name: 'Mexico City', lat: 19.4326, lng: -99.1332 },
    { name: 'Toronto', lat: 43.6532, lng: -79.3832 },
    { name: 'Miami', lat: 25.7617, lng: -80.1918 },
    { name: 'San Francisco', lat: 37.7749, lng: -122.4194 },
    { name: 'Seattle', lat: 47.6062, lng: -122.3321 },
    { name: 'Houston', lat: 29.7604, lng: -95.3698 },
    { name: 'Vancouver', lat: 49.2827, lng: -123.1207 },
    { name: 'Montreal', lat: 45.5017, lng: -73.5673 },
    { name: 'São Paulo', lat: -23.5505, lng: -46.6333 },
    { name: 'Rio de Janeiro', lat: -22.9068, lng: -43.1729 },
    { name: 'Buenos Aires', lat: -34.6037, lng: -58.3816 },
    { name: 'Lima', lat: -12.0464, lng: -77.0428 },
    { name: 'Bogotá', lat: 4.711, lng: -74.0721 },
    { name: 'Santiago', lat: -33.4489, lng: -70.6693 },
    { name: 'London', lat: 51.5074, lng: -0.1278 },
    { name: 'Paris', lat: 48.8566, lng: 2.3522 },
    { name: 'Berlin', lat: 52.52, lng: 13.405 },
    { name: 'Rome', lat: 41.9028, lng: 12.4964 },
    { name: 'Madrid', lat: 40.4168, lng: -3.7038 },
    { name: 'Amsterdam', lat: 52.3676, lng: 4.9041 },
    { name: 'Moscow', lat: 55.7558, lng: 37.6173 },
    { name: 'Istanbul', lat: 41.0082, lng: 28.9784 },
    { name: 'Vienna', lat: 48.2082, lng: 16.3738 },
    { name: 'Warsaw', lat: 52.2297, lng: 21.0122 },
    { name: 'Stockholm', lat: 59.3293, lng: 18.0686 },
    { name: 'Athens', lat: 37.9838, lng: 23.7275 },
    { name: 'Dublin', lat: 53.3498, lng: -6.2603 },
    { name: 'Brussels', lat: 50.8503, lng: 4.3517 },
    { name: 'Lisbon', lat: 38.7223, lng: -9.1393 },
    { name: 'Barcelona', lat: 41.3851, lng: 2.1734 },
    { name: 'Manchester', lat: 53.4808, lng: -2.2426 },
    { name: 'Cairo', lat: 30.0444, lng: 31.2357 },
    { name: 'Lagos', lat: 6.5244, lng: 3.3792 },
    { name: 'Johannesburg', lat: -26.2041, lng: 28.0473 },
    { name: 'Nairobi', lat: -1.2921, lng: 36.8219 },
    { name: 'Casablanca', lat: 33.5731, lng: -7.5898 },
    { name: 'Dubai', lat: 25.2048, lng: 55.2708 },
    { name: 'Tel Aviv', lat: 32.0853, lng: 34.7818 },
    { name: 'Riyadh', lat: 24.7136, lng: 46.6753 },
    { name: 'Tokyo', lat: 35.6762, lng: 139.6503 },
    { name: 'Beijing', lat: 39.9042, lng: 116.4074 },
    { name: 'Shanghai', lat: 31.2304, lng: 121.4737 },
    { name: 'Hong Kong', lat: 22.3193, lng: 114.1694 },
    { name: 'Singapore', lat: 1.3521, lng: 103.8198 },
    { name: 'Mumbai', lat: 19.076, lng: 72.8777 },
    { name: 'Delhi', lat: 28.6139, lng: 77.209 },
    { name: 'Seoul', lat: 37.5665, lng: 126.978 },
    { name: 'Bangkok', lat: 13.7563, lng: 100.5018 },
    { name: 'Jakarta', lat: -6.2088, lng: 106.8456 },
    { name: 'Manila', lat: 14.5995, lng: 120.9842 },
    { name: 'Ho Chi Minh City', lat: 10.8231, lng: 106.6297 },
    { name: 'Taipei', lat: 25.033, lng: 121.5654 },
    { name: 'Kuala Lumpur', lat: 3.139, lng: 101.6869 },
    { name: 'Karachi', lat: 24.8607, lng: 67.0011 },
    { name: 'Sydney', lat: -33.8688, lng: 151.2093 },
    { name: 'Melbourne', lat: -37.8136, lng: 144.9631 },
    { name: 'Auckland', lat: -36.8485, lng: 174.7633 }
  ];

  /** Illinois / Chicagoland reference dots on the Leaflet map */
  const ILLINOIS_CITY_LABELS = [
    { name: 'Chicago', lat: 41.8781, lng: -87.6298 },
    { name: 'Aurora', lat: 41.7606, lng: -88.3201 },
    { name: 'Rockford', lat: 42.2711, lng: -89.094 },
    { name: 'Joliet', lat: 41.525, lng: -88.0817 },
    { name: 'Naperville', lat: 41.7508, lng: -88.1535 },
    { name: 'Springfield', lat: 39.7817, lng: -89.6501 },
    { name: 'Peoria', lat: 40.6936, lng: -89.589 },
    { name: 'Elgin', lat: 42.0354, lng: -88.2826 },
    { name: 'Champaign', lat: 40.1164, lng: -88.2434 },
    { name: 'Waukegan', lat: 42.3636, lng: -87.8448 },
    { name: 'Evanston', lat: 42.0451, lng: -87.6877 },
    { name: 'Bloomington', lat: 40.4842, lng: -88.9937 }
  ];

  /** Illinois city dots on the Leaflet map (hidden on Zathura board for a cleaner “game space”) */
  function applyCityLabels() {
    if (!illinoisMap || !mapLayerCities) return;
    if (ZATHURA_BOARD) {
      mapLayerCities.clearLayers();
      return;
    }
    mapLayerCities.clearLayers();
    ILLINOIS_CITY_LABELS.forEach(c => {
      L.circleMarker([c.lat, c.lng], {
        radius: isPhoneView() ? 3 : 4,
        color: 'rgba(0, 255, 65, 0.75)',
        weight: 1,
        fillColor: '#00ff41',
        fillOpacity: 0.35,
        interactive: false
      })
        .bindTooltip(c.name, {
          direction: 'top',
          offset: [0, -4],
          className: 'map-city-tooltip',
          opacity: 0.95
        })
        .addTo(mapLayerCities);
    });
  }

  // ============== API ==============
  async function fetchSignals() {
    const res = await fetch('/signals');
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  }

  async function createSignal(lat, lng, clue, notes, radius) {
    const res = await fetch('/signals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitude: lat, longitude: lng, clue, notes, radius })
    });
    return res.json();
  }

  async function verifyPosition(lat, lng, accuracy = null) {
    const res = await fetch('/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitude: lat, longitude: lng, accuracy })
    });
    return res.json();
  }

  function loadIdSet(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return new Set();
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? new Set(arr) : new Set();
    } catch (_) {
      return new Set();
    }
  }

  function saveIdSet(key, set) {
    try {
      localStorage.setItem(key, JSON.stringify([...set]));
    } catch (_) {}
  }

  /** Only same-origin momento paths from our upload folder */
  function sanitizeMementoUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const u = url.trim();
    if (!u.startsWith('/uploads/mementos/')) return null;
    if (u.includes('..')) return null;
    return u;
  }

  function mergeSignalUpdate(updated) {
    if (!updated || updated.id === undefined) return;
    const i = signals.findIndex(s => String(s.id) === String(updated.id));
    if (i >= 0) signals[i] = { ...signals[i], ...updated };
    else signals.push(updated);
  }

  function formatStarRating(n) {
    const x = Math.min(5, Math.max(0, Math.round(Number(n) || 0)));
    return `${'★'.repeat(x)}${'☆'.repeat(5 - x)}`;
  }

  function hideFirstReviewModal() {
    if (!firstReviewModal) return;
    firstReviewModal.classList.add('hidden');
    firstReviewModal.removeAttribute('data-signal-id');
    firstReviewModal.removeAttribute('data-token');
    firstReviewSelectedStars = 0;
    if (firstReviewError) {
      firstReviewError.textContent = '';
      firstReviewError.classList.add('hidden');
    }
    if (firstReviewSubmitBtn) firstReviewSubmitBtn.disabled = true;
    syncFirstReviewStarButtons();
  }

  function syncFirstReviewStarButtons() {
    if (!firstReviewStarsWrap) return;
    const btns = firstReviewStarsWrap.querySelectorAll('.review-star-btn');
    btns.forEach((btn) => {
      const v = parseInt(btn.getAttribute('data-stars'), 10);
      btn.classList.toggle('is-lit', Number.isFinite(v) && v <= firstReviewSelectedStars && v > 0);
    });
    if (firstReviewSubmitBtn) firstReviewSubmitBtn.disabled = firstReviewSelectedStars < 1;
    if (firstReviewHint) {
      firstReviewHint.textContent =
        firstReviewSelectedStars < 1 ? 'Select a rating to submit.' : `${firstReviewSelectedStars} / 5 selected.`;
    }
  }

  function showFirstReviewModal(signalId, token) {
    if (!firstReviewModal) {
      queueMementoOffer(signalId);
      return;
    }
    const sid = String(signalId);
    const sig = signals.find(s => String(s.id) === sid);
    if (sig && sig.firstReviewStars != null && sig.firstReviewStars >= 1) {
      queueMementoOffer(signalId);
      return;
    }
    if (loadIdSet(FIRST_REVIEW_SKIP_KEY).has(sid)) {
      queueMementoOffer(signalId);
      return;
    }
    firstReviewModal.dataset.signalId = sid;
    firstReviewModal.dataset.token = token;
    firstReviewSelectedStars = 0;
    syncFirstReviewStarButtons();
    firstReviewModal.classList.remove('hidden');
  }

  async function afterFirstCompletionFlow(signal) {
    if (!signal || !signal.id) return;
    if (!playerPos) {
      queueMementoOffer(signal.id);
      return;
    }
    if (loadIdSet(FIRST_REVIEW_SKIP_KEY).has(String(signal.id))) {
      queueMementoOffer(signal.id);
      return;
    }
    const sig = signals.find(s => String(s.id) === String(signal.id));
    if (sig && sig.firstReviewStars != null && sig.firstReviewStars >= 1) {
      queueMementoOffer(signal.id);
      return;
    }
    try {
      const res = await fetch(`/signals/${encodeURIComponent(signal.id)}/claim-first-completion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          latitude: playerPos.lat,
          longitude: playerPos.lng,
          accuracy: 0
        })
      });
      const data = await res.json().catch(() => ({}));
      if (data.signal) mergeSignalUpdate(data.signal);
      if (!res.ok) {
        queueMementoOffer(signal.id);
        return;
      }
      if (data.claimed && data.token) {
        try {
          localStorage.setItem(`treasure-review-token-${signal.id}`, data.token);
        } catch (_) {}
        showFirstReviewModal(signal.id, data.token);
      } else {
        queueMementoOffer(signal.id);
      }
    } catch (e) {
      console.warn('claim-first-completion failed', e);
      queueMementoOffer(signal.id);
    }
  }

  function initFirstReviewModal() {
    if (!firstReviewModal || !firstReviewStarsWrap) return;

    firstReviewStarsWrap.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('.review-star-btn');
      if (!btn) return;
      const v = parseInt(btn.getAttribute('data-stars'), 10);
      if (!Number.isFinite(v) || v < 1 || v > 5) return;
      firstReviewSelectedStars = v;
      syncFirstReviewStarButtons();
    });

    if (firstReviewSubmitBtn) {
      firstReviewSubmitBtn.addEventListener('click', async () => {
        const sid = firstReviewModal.dataset.signalId;
        const token = firstReviewModal.dataset.token;
        if (!sid || !token || firstReviewSelectedStars < 1) return;
        firstReviewSubmitBtn.disabled = true;
        if (firstReviewError) firstReviewError.classList.add('hidden');
        try {
          const res = await fetch(`/signals/${encodeURIComponent(sid)}/first-review`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stars: firstReviewSelectedStars, token })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || 'Could not save review');
          }
          if (data.signal) mergeSignalUpdate(data.signal);
          hideFirstReviewModal();
          updateTargetsData();
          updateCompletedPanel();
          updateHUD();
          queueMementoOffer(sid);
        } catch (e) {
          if (firstReviewError) {
            firstReviewError.textContent = e.message || 'Save failed';
            firstReviewError.classList.remove('hidden');
          }
        } finally {
          if (firstReviewSubmitBtn) firstReviewSubmitBtn.disabled = firstReviewSelectedStars < 1;
        }
      });
    }

    function skipFirstReview() {
      const sid = firstReviewModal && firstReviewModal.dataset.signalId;
      if (sid) {
        const set = loadIdSet(FIRST_REVIEW_SKIP_KEY);
        set.add(sid);
        saveIdSet(FIRST_REVIEW_SKIP_KEY, set);
      }
      hideFirstReviewModal();
      if (sid) queueMementoOffer(sid);
    }

    if (firstReviewSkipBtn) firstReviewSkipBtn.addEventListener('click', skipFirstReview);
    if (firstReviewBackdrop) firstReviewBackdrop.addEventListener('click', skipFirstReview);
  }

  function hideMementoModal() {
    if (!mementoModal) return;
    mementoModal.classList.add('hidden');
    if (mementoPreviewObjectUrl) {
      URL.revokeObjectURL(mementoPreviewObjectUrl);
      mementoPreviewObjectUrl = null;
    }
    if (mementoPreview) {
      mementoPreview.removeAttribute('src');
      mementoPreview.onload = null;
      mementoPreview.onerror = null;
    }
    if (mementoFileInput) mementoFileInput.value = '';
    if (mementoUploadBtn) mementoUploadBtn.disabled = true;
    if (mementoPreviewWrap) mementoPreviewWrap.classList.add('hidden');
  }

  function showMementoModal(signalId) {
    if (!mementoModal) return;
    if (mementoPreviewObjectUrl) {
      URL.revokeObjectURL(mementoPreviewObjectUrl);
      mementoPreviewObjectUrl = null;
    }
    if (mementoFileInput) mementoFileInput.value = '';
    if (mementoPreview) {
      mementoPreview.removeAttribute('src');
    }
    mementoModal.dataset.signalId = signalId;
    mementoModal.classList.remove('hidden');
    if (mementoError) {
      mementoError.textContent = '';
      mementoError.classList.add('hidden');
    }
    if (mementoPreviewWrap) mementoPreviewWrap.classList.add('hidden');
    if (mementoUploadBtn) mementoUploadBtn.disabled = true;
  }

  function queueMementoOffer(signalId) {
    setTimeout(() => {
      const sid = String(signalId);
      const sig = signals.find(s => String(s.id) === sid);
      if (!sig || sanitizeMementoUrl(sig.mementoUrl)) return;
      if (loadIdSet(MEMENTO_SKIP_KEY).has(sid)) return;
      if (loadIdSet(MEMENTO_LOCAL_KEY).has(sid)) return;
      if (!mementoModal) return;
      showMementoModal(sid);
    }, 650);
  }

  function initMementoModal() {
    if (!mementoModal || !mementoFileInput || !mementoUploadBtn || !mementoSkipBtn) return;

    let heic2anyLoadPromise = null;
    function loadHeic2Any() {
      if (typeof window !== 'undefined' && window.heic2any) {
        return Promise.resolve(window.heic2any);
      }
      if (heic2anyLoadPromise) return heic2anyLoadPromise;
      heic2anyLoadPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://unpkg.com/heic2any@0.0.4/dist/heic2any.min.js';
        s.async = true;
        s.onload = () => {
          if (window.heic2any) resolve(window.heic2any);
          else reject(new Error('heic2any missing'));
        };
        s.onerror = () => reject(new Error('Could not load HEIC preview'));
        document.head.appendChild(s);
      });
      return heic2anyLoadPromise;
    }

    function isHeicLike(f) {
      if (!f) return false;
      const n = (f.name || '').toLowerCase();
      const t = (f.type || '').toLowerCase();
      return n.endsWith('.heic') || n.endsWith('.heif') || t.includes('heic') || t.includes('heif');
    }

    async function onFileSelected() {
      const f = mementoFileInput.files && mementoFileInput.files[0];
      if (!f) return;
      if (mementoPreviewObjectUrl) {
        URL.revokeObjectURL(mementoPreviewObjectUrl);
        mementoPreviewObjectUrl = null;
      }
      if (mementoError) mementoError.classList.add('hidden');

      const showPreview = (src) => {
        if (!mementoPreview || !mementoPreviewWrap) return;
        mementoPreview.onload = () => {
          mementoPreviewWrap.classList.remove('hidden');
        };
        mementoPreview.onerror = () => {
          if (mementoError) {
            mementoError.textContent = 'Could not preview this image format. You can still try uploading.';
            mementoError.classList.remove('hidden');
          }
          mementoPreviewWrap.classList.remove('hidden');
        };
        mementoPreview.src = src;
        if (mementoPreview.complete && mementoPreview.naturalWidth > 0) {
          mementoPreviewWrap.classList.remove('hidden');
        }
        mementoUploadBtn.disabled = false;
      };

      if (isHeicLike(f) && typeof window !== 'undefined') {
        try {
          const heic2any = await loadHeic2Any();
          const out = await heic2any({ blob: f, toType: 'image/jpeg', quality: 0.92 });
          const blob = Array.isArray(out) ? out[0] : out;
          mementoPreviewObjectUrl = URL.createObjectURL(blob);
          showPreview(mementoPreviewObjectUrl);
          return;
        } catch (_) {
          /* fall through to FileReader */
        }
      }

      // Data URL previews work more reliably for camera captures than blob URLs in several mobile browsers.
      const reader = new FileReader();
      reader.onload = () => showPreview(reader.result);
      reader.onerror = () => {
        mementoPreviewObjectUrl = URL.createObjectURL(f);
        showPreview(mementoPreviewObjectUrl);
      };
      try {
        reader.readAsDataURL(f);
      } catch (_) {
        mementoPreviewObjectUrl = URL.createObjectURL(f);
        showPreview(mementoPreviewObjectUrl);
      }
    }

    mementoFileInput.addEventListener('change', onFileSelected);

    if (mementoChooseBtn) {
      mementoChooseBtn.addEventListener('click', () => {
        mementoFileInput.removeAttribute('capture');
        mementoFileInput.click();
      });
    }
    if (mementoCameraBtn) {
      mementoCameraBtn.addEventListener('click', () => {
        mementoFileInput.setAttribute('capture', 'environment');
        mementoFileInput.click();
      });
    }

    mementoUploadBtn.addEventListener('click', async () => {
      const id = mementoModal.dataset.signalId;
      const f = mementoFileInput.files && mementoFileInput.files[0];
      if (!id || !f) return;
      mementoUploadBtn.disabled = true;
      if (mementoError) mementoError.classList.add('hidden');
      try {
        const fd = new FormData();
        fd.append('memento', f);
        const res = await fetch(`/signals/${encodeURIComponent(id)}/memento`, { method: 'POST', body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (res.status === 409 && data.signal) {
            mergeSignalUpdate(data.signal);
            hideMementoModal();
            updateTargetsData();
            updateCompletedPanel();
            updateHUD();
            return;
          }
          throw new Error(data.error || 'Upload failed');
        }
        if (data.signal) mergeSignalUpdate(data.signal);
        const set = loadIdSet(MEMENTO_LOCAL_KEY);
        set.add(id);
        saveIdSet(MEMENTO_LOCAL_KEY, set);
        hideMementoModal();
        updateTargetsData();
        updateCompletedPanel();
        updateHUD();
      } catch (e) {
        if (mementoError) {
          mementoError.textContent = e.message || 'Upload failed';
          mementoError.classList.remove('hidden');
        }
      } finally {
        const hasFile = !!(mementoFileInput.files && mementoFileInput.files[0]);
        mementoUploadBtn.disabled = !hasFile;
      }
    });

    mementoSkipBtn.addEventListener('click', () => {
      const id = mementoModal.dataset.signalId;
      if (id) {
        const set = loadIdSet(MEMENTO_SKIP_KEY);
        set.add(id);
        saveIdSet(MEMENTO_SKIP_KEY, set);
      }
      hideMementoModal();
    });

    if (mementoModalBackdrop) {
      mementoModalBackdrop.addEventListener('click', hideMementoModal);
    }
  }

  // ============== SIGNAL STATE HELPERS ==============
  function getSignalState(signal) {
    if (!playerPos) return 'undiscovered';
    if (foundSignalIds.has(signal.id)) return 'found';
    const d = getDistanceToSignalMeters(playerPos, signal);
    if (Number.isFinite(d) && d <= 500) return 'nearby';
    return 'undiscovered';
  }

  function shouldOfferProximityComplete(distanceMeters, playerPos, signal) {
    if (playerPos && signal && coordinatesMatch(playerPos, signal)) return true;
    if (!Number.isFinite(distanceMeters)) return false;
    if (distanceMeters > PROXIMITY_PROMPT_MAX_M) return false;
    if (distanceMeters < PROXIMITY_PROMPT_MIN_M) return true;
    return distanceMeters >= PROXIMITY_PROMPT_MIN_M && distanceMeters <= PROXIMITY_PROMPT_MAX_M;
  }

  function hasIncompleteSignalInProximityRange() {
    if (!playerPos) return false;
    for (const s of signals) {
      if (foundSignalIds.has(s.id)) continue;
      const d = getDistanceToSignalMeters(playerPos, s);
      if (shouldOfferProximityComplete(d, playerPos, s)) return true;
    }
    return false;
  }

  function findNearestProximityPromptableSignal() {
    if (!playerPos || signals.length === 0) return null;
    let best = null;
    let bestDistance = Infinity;
    for (const s of signals) {
      if (foundSignalIds.has(s.id)) continue;
      if (proximityPromptDismissedIds.has(s.id)) continue;
      const d = getDistanceToSignalMeters(playerPos, s);
      if (!shouldOfferProximityComplete(d, playerPos, s)) continue;
      const sortD = Number.isFinite(d) ? d : 0;
      if (sortD < bestDistance) {
        best = s;
        bestDistance = sortD;
      }
    }
    return best ? { signal: best, distance: bestDistance } : null;
  }

  function hideProximityModal() {
    if (!proximityModal) return;
    proximityModal.classList.add('hidden');
  }

  function renderProximityModalBody(signal) {
    if (!proximityModalBody) return;
    const parts = [];
    if (signal.clue) {
      parts.push(
        `<div class="proximity-section"><strong>CLUE</strong><br>${escapeHtml(signal.clue)}</div>`
      );
    }
    if (signal.notes) {
      parts.push(
        `<div class="proximity-section"><strong>NOTES</strong><br>${escapeHtml(signal.notes)}</div>`
      );
    }
    proximityModalBody.innerHTML = parts.length ? parts.join('') : '';
  }

  function showOrUpdateProximityModal(signal, distanceMeters) {
    if (!proximityModal || !proximityModalDistance) return;
    closeClueTooltipIfOpen();
    proximityModal.classList.remove('hidden');
    const rounded = Math.round(distanceMeters);
    proximityModalDistance.innerHTML = `DISTANCE: <strong>${rounded}</strong> M (range ${PROXIMITY_PROMPT_MIN_M}–${PROXIMITY_PROMPT_MAX_M} m)`;
    renderProximityModalBody(signal);
    proximityModal.dataset.signalId = signal.id;
  }

  function syncProximityModalWithPosition() {
    const best = findNearestProximityPromptableSignal();
    if (!best) {
      hideProximityModal();
      return;
    }
    showOrUpdateProximityModal(best.signal, best.distance);
  }

  function clearProximityDismissalsWhenFar() {
    if (!playerPos) return;
    for (const s of signals) {
      const d = getDistanceToSignalMeters(playerPos, s);
      if (Number.isFinite(d) && d > PROXIMITY_PROMPT_MAX_M) proximityPromptDismissedIds.delete(s.id);
    }
  }

  function initProximityModal() {
    if (!proximityModal || !proximityCompleteBtn || !proximityDismissBtn) return;

    function dismissProximityPrompt() {
      const id = proximityModal.dataset.signalId;
      if (id) proximityPromptDismissedIds.add(id);
      hideProximityModal();
    }

    proximityCompleteBtn.addEventListener('click', () => {
      const id = proximityModal.dataset.signalId;
      if (!id) return;
      const signal = signals.find(s => String(s.id) === String(id));
      if (!signal) return;
      const d = playerPos ? getDistanceToSignalMeters(playerPos, signal) : NaN;
      if (!shouldOfferProximityComplete(d, playerPos, signal)) return;
      markSignalFound(signal, d);
      proximityPromptDismissedIds.delete(id);
      syncProximityModalWithPosition();
    });

    proximityDismissBtn.addEventListener('click', dismissProximityPrompt);
    if (proximityModalBackdrop) {
      proximityModalBackdrop.addEventListener('click', dismissProximityPrompt);
    }
  }

  function getSignalColorByState(state) {
    if (state === 'found') return '#ff3344';
    if (state === 'nearby') return '#00ff66';
    return '#00aa44';
  }

  /** Cyan — distinct from signal greens / completed red */
  const PLAYER_MARKER_COLOR = '#00d4ff';

  function getPlayerMarkerSvg() {
    return `
      <svg viewBox="0 0 40 44" width="100%" height="100%" aria-hidden="true">
        <defs>
          <filter id="player-glow" x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="1.2" result="b" />
            <feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
          </filter>
        </defs>
        <path filter="url(#player-glow)" fill="${PLAYER_MARKER_COLOR}" stroke="#ffffff" stroke-width="1.2" opacity="0.95"
          d="M20 4 L34 32 Q20 38 20 38 Q20 38 6 32 Z" />
        <circle cx="20" cy="18" r="5" fill="#001018" opacity="0.85" />
      </svg>
    `;
  }

  function closeClueTooltipIfOpen() {
    if (clueTooltip && !clueTooltip.classList.contains('hidden')) {
      clueTooltip.classList.add('hidden');
      clearTimeout(window._clueTooltipTimer);
    }
  }

  /**
   * Signal marker click / point click: proximity modal when in range and incomplete, else clue tooltip.
   */
  function openSignalFromGlobeInteraction(d, setPointJustClicked) {
    if (!d || d.type === 'player') return;
    if (typeof setPointJustClicked === 'function') setPointJustClicked();
    const signal = signals.find(s => String(s.id) === String(d.id)) || d;
    if (foundSignalIds.has(signal.id)) {
      closeClueTooltipIfOpen();
      showClueTooltip(signal);
      return;
    }
    if (playerPos) {
      const dM = getDistanceToSignalMeters(playerPos, signal);
      if (shouldOfferProximityComplete(dM, playerPos, signal)) {
        closeClueTooltipIfOpen();
        showOrUpdateProximityModal(signal, Number.isFinite(dM) ? dM : 0);
        return;
      }
    }
    showClueTooltip(signal);
  }

  function getLocationTheme(lat) {
    const absLat = Math.abs(lat);
    if (absLat >= 60) return 'arctic';
    if (absLat >= 45) return 'cold';
    if (absLat >= 30) return 'temperate';
    if (absLat >= 20) return 'subtropical';
    return 'tropical';
  }

  function getEffectMarkup(theme) {
    const effects = {
      arctic: Array(25).fill(0).map((_, i) =>
        `<span class="flake" style="--delay:${i * 0.15}s;--x:${5 + (i % 90)}%;--size:${4 + (i % 6)}px"></span>`
      ).join(''),
      cold: Array(18).fill(0).map((_, i) =>
        `<span class="flake" style="--delay:${i * 0.2}s;--x:${(i * 11) % 95}%;--size:${3 + (i % 4)}px"></span>`
      ).join(''),
      temperate: Array(15).fill(0).map((_, i) =>
        `<span class="leaf" style="--delay:${i * 0.25}s;--x:${(i * 13) % 92}%;--rot:${(i % 5) * 36}deg"></span>`
      ).join(''),
      subtropical: Array(8).fill(0).map((_, i) =>
        `<span class="petal" style="--delay:${i * 0.4}s;--x:${10 + (i * 12)}%"></span>`
      ).join(''),
      tropical: Array(20).fill(0).map((_, i) =>
        `<span class="drop" style="--delay:${i * 0.08}s;--x:${(i * 7) % 95}%"></span>`
      ).join('')
    };
    return effects[theme] || '';
  }

  // ============== UI ==============
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function showClueTooltip(d) {
    if (d.type === 'player') return;

    const parts = [];
    if (d.clue) parts.push(`<div class="clue-section"><strong>CLUE</strong><br>${escapeHtml(d.clue)}</div>`);
    if (d.notes) parts.push(`<div class="clue-section"><strong>NOTES</strong><br>${escapeHtml(d.notes)}</div>`);
    const full = signals.find(s => String(s.id) === String(d.id)) || d;
    const fr = full.firstReviewStars;
    if (fr != null && fr >= 1 && fr <= 5) {
      parts.push(
        `<div class="clue-section clue-review"><strong>FIRST REVIEW</strong><br>${formatStarRating(fr)}</div>`
      );
    }
    clueBody.innerHTML = parts.length ? parts.join('') : '<div class="clue-section">No data</div>';

    const theme = getLocationTheme(d.latitude ?? d.lat);
    const effectEl = document.getElementById('clue-effect');
    if (effectEl) {
      clueTooltip.classList.remove('arctic', 'cold', 'temperate', 'subtropical', 'tropical');
      clueTooltip.classList.add(theme);
      effectEl.innerHTML = getEffectMarkup(theme);
    }

    clueTooltip.classList.remove('hidden');
    clueTooltip.classList.add('visible');
    clearTimeout(window._clueTooltipTimer);
    window._clueTooltipTimer = setTimeout(() => {
      clueTooltip.classList.add('hidden');
      clueTooltip.classList.remove('visible');
    }, 8000);
  }

  function showCaptureNotification(clue, progressionOpts) {
    captureClue.textContent = clue || 'Signal acquired.';
    const xpEl = document.getElementById('capture-xp');
    if (xpEl) {
      if (progressionOpts && progressionOpts.xpGained) {
        xpEl.classList.remove('hidden');
        if (progressionOpts.levelUp) {
          xpEl.classList.add('capture-xp-levelup');
          xpEl.textContent = `LEVEL UP • ${progressionOpts.rankTitle} • LVL ${progressionOpts.newLevel} • +${progressionOpts.xpGained} XP`;
        } else {
          xpEl.classList.remove('capture-xp-levelup');
          xpEl.textContent = `+${progressionOpts.xpGained} XP`;
        }
      } else {
        xpEl.classList.add('hidden');
        xpEl.classList.remove('capture-xp-levelup');
        xpEl.textContent = '';
      }
    }
    captureNotification.classList.remove('hidden');
    setTimeout(() => {
      captureNotification.classList.add('hidden');
      if (xpEl) {
        xpEl.classList.add('hidden');
        xpEl.classList.remove('capture-xp-levelup');
      }
    }, 5000);
  }

  function updateCompletedPanel() {
    const list = document.getElementById('completed-list');
    const empty = document.getElementById('completed-empty');
    const countEl = document.getElementById('completed-count');
    if (!list || !empty) return;

    const completed = signals.filter(s => foundSignalIds.has(s.id));
    if (countEl) countEl.textContent = completed.length;

    if (completed.length === 0) {
      list.classList.add('hidden');
      empty.classList.remove('hidden');
      return;
    }
    list.classList.remove('hidden');
    empty.classList.add('hidden');

    list.innerHTML = completed
      .map(s => {
        const sections = [];
        if (s.clue) {
          sections.push(
            `<div class="completed-section"><strong>CLUE</strong><div class="section-content">${escapeHtml(s.clue)}</div></div>`
          );
        }
        if (s.notes) {
          sections.push(
            `<div class="completed-section notes"><strong>NOTES</strong><div class="section-content">${escapeHtml(s.notes)}</div></div>`
          );
        }
        if (sections.length === 0) {
          sections.push(`<div class="completed-section"><strong>CLUE</strong><div class="section-content">Signal captured</div></div>`);
        }
        const fr = s.firstReviewStars;
        if (fr != null && fr >= 1 && fr <= 5) {
          sections.push(
            `<div class="completed-review-stars" aria-label="First review rating">${formatStarRating(fr)} <span class="completed-review-label">first review</span></div>`
          );
        }
        return `<div class="completed-item">${sections.join('')}</div>`;
      })
      .join('');
  }

  function updateHUD() {
    elCount.textContent = signals.length;
    elSystemStatus.textContent = 'TREASURE GRID ONLINE';
    if (playerPos) {
      elPlayerStatus.textContent = 'VERIFIED';
      elNearest.textContent = nearestDistance !== null ? nearestDistance : '--';
      elScanStatus.textContent = hasIncompleteSignalInProximityRange()
        ? 'TARGET IN RANGE'
        : 'SCANNING...';
    } else {
      elPlayerStatus.textContent = 'ACQUIRING...';
      elNearest.textContent = '--';
      elScanStatus.textContent = 'SCANNING...';
    }
    updateProgressionDisplay();
  }

  function markSignalFound(signal, distanceMeters) {
    if (!signal || !signal.id) return;
    if (foundSignalIds.has(signal.id)) return;

    const progBefore = getProgressionStats();
    foundSignalIds.add(signal.id);
    saveCompletedIds();
    updateCompletedPanel();
    nearestDistance = Math.round(distanceMeters);
    const progAfter = getProgressionStats();
    showCaptureNotification(signal.clue, {
      xpGained: XP_PER_SIGNAL,
      levelUp: progAfter.level > progBefore.level,
      newLevel: progAfter.level,
      rankTitle: progAfter.rankTitle
    });
    updateHUD();
    updatePlayerPointData();
    updateTargetsData();
    void afterFirstCompletionFlow(signal);
  }

  // ============== TARGET MARKERS (memento photo or default map pin) ==============
  function buildZathuraBoardMarkerHtml(d, boardOrder) {
    const state = d.state || 'undiscovered';
    const size = isPhoneView() ? 42 : 50;
    const cls =
      state === 'found' ? 'is-found' : state === 'nearby' ? 'is-nearby' : '';
    return {
      html: `<div class="zathura-space-token ${cls}" role="img" aria-label="Board space ${boardOrder}"><span class="zathura-space-num">${boardOrder}</span></div>`,
      iconW: size,
      iconH: size,
      anchorH: size / 2
    };
  }

  function buildSignalMarkerHtml(d) {
    const state = d.state || 'undiscovered';
    const color = getSignalColorByState(state);
    const mementoUrl = d.mementoUrl;
    const bo = d.boardOrder;
    if (ZATHURA_BOARD && typeof bo === 'number' && bo > 0 && !mementoUrl) {
      return buildZathuraBoardMarkerHtml(d, bo);
    }
    const base = isPhoneView() ? 19 : 26;
    const bumpFound = isPhoneView() ? 2 : 4;
    const bumpNear = isPhoneView() ? 1 : 2;
    let pinW = state === 'found' ? base + bumpFound : state === 'nearby' ? base + bumpNear : base;
    if (mementoUrl) pinW = Math.round(pinW * (isPhoneView() ? 1.06 : 1.1));
    const pinH = Math.round(pinW * (56 / 40));
    const mementoClass = mementoUrl ? ' has-memento' : ' signal-map-pin';

    if (mementoUrl) {
      const absSrc =
        mementoUrl.startsWith('/') && typeof window.location !== 'undefined'
          ? `${window.location.origin}${encodeURI(mementoUrl)}`
          : encodeURI(mementoUrl);
      return {
        html: `<div class="target-marker state-${state}${mementoClass}" style="width:${pinW}px;height:${pinW}px"><div class="memento-marker-frame"><img src="${absSrc}" alt="" loading="lazy" decoding="async" /></div></div>`,
        iconW: pinW,
        iconH: pinW,
        anchorH: pinW
      };
    }
    return {
      html: `<div class="target-marker state-${state}${mementoClass}" style="width:${pinW}px;height:${pinH}px">${getMapPinSvg(state, color, d.id)}</div>`,
      iconW: pinW,
      iconH: pinH,
      anchorH: pinH
    };
  }

  function scheduleMapRefresh() {
    if (!illinoisMap) return;
    cancelAnimationFrame(mapRefreshRaf);
    mapRefreshRaf = requestAnimationFrame(() => {
      mapRefreshRaf = null;
      refreshIllinoisMapLayers();
    });
  }

  function refreshIllinoisMapLayers() {
    if (!illinoisMap || !mapLayerSignals) return;
    mapLayerSignals.clearLayers();

    for (const s of signals) {
      const state = getSignalState(s);
      const mementoUrl = sanitizeMementoUrl(s.mementoUrl) || null;
      const d = {
        id: s.id,
        type: 'signal',
        lat: s.latitude,
        lng: s.longitude,
        latitude: s.latitude,
        longitude: s.longitude,
        clue: s.clue,
        notes: s.notes,
        radius: s.radius,
        state,
        mementoUrl,
        boardOrder: s.boardOrder
      };
      const built = buildSignalMarkerHtml(d);
      const icon = L.divIcon({
        className: 'leaflet-signal-marker-wrap',
        html: built.html,
        iconSize: [built.iconW, built.iconH],
        iconAnchor: [built.iconW / 2, built.anchorH]
      });
      const m = L.marker([s.latitude, s.longitude], { icon });
      let label =
        typeof s.boardOrder === 'number'
          ? `${s.boardOrder}. ${s.clue}${s.notes ? ` — ${s.notes}` : ''}`
          : s.clue;
      if (s.firstReviewStars != null && s.firstReviewStars >= 1 && s.firstReviewStars <= 5) {
        label += ` • ${formatStarRating(s.firstReviewStars)}`;
      }
      m.bindTooltip(label, {
        direction: 'top',
        className: 'zathura-map-tooltip',
        opacity: 0.95
      });
      m.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        openSignalFromGlobeInteraction(d, markMapInteraction);
      });
      m.on('add', function () {
        const el = this.getElement();
        const img = el && el.querySelector && el.querySelector('img');
        if (img) {
          const color = getSignalColorByState(state);
          const pinW = built.iconW;
          const pinH = mementoUrl ? Math.round(built.iconW * (56 / 40)) : built.iconH;
          img.onerror = () => {
            const wrap = img.closest('.target-marker');
            if (wrap) {
              wrap.className = `target-marker state-${state} signal-map-pin`;
              wrap.style.width = `${pinW}px`;
              wrap.style.height = `${pinH}px`;
              wrap.innerHTML = getMapPinSvg(state, color, s.id);
            }
          };
        }
      });
      m.addTo(mapLayerSignals);
    }

    if (playerPos) {
      L.circle([playerPos.lat, playerPos.lng], {
        color: ZATHURA_BOARD ? '#f59e0b' : '#00ff41',
        weight: 2,
        fillColor: ZATHURA_BOARD ? '#f59e0b' : '#00ff41',
        fillOpacity: ZATHURA_BOARD ? 0.12 : 0.1,
        radius: 90,
        interactive: false
      }).addTo(mapLayerSignals);

      const w = isPhoneView() ? 28 : 36;
      const h = Math.round(w * 1.1);
      const playerIcon = L.divIcon({
        className: 'leaflet-player-marker-wrap' + (ZATHURA_BOARD ? ' zathura-player-wrap' : ''),
        html: `<div class="player-marker${ZATHURA_BOARD ? ' zathura-player' : ''}">${getPlayerMarkerSvg()}</div>`,
        iconSize: [w, h],
        iconAnchor: [w / 2, h]
      });
      const pm = L.marker([playerPos.lat, playerPos.lng], {
        icon: playerIcon,
        zIndexOffset: 1000
      });
      pm.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
      });
      pm.addTo(mapLayerSignals);
    }
  }

  function updatePlayerPointData() {
    scheduleMapRefresh();
  }

  function updateTargetsData() {
    scheduleMapRefresh();
  }

  function onIllinoisMapResize() {
    if (illinoisMap) illinoisMap.invalidateSize();
  }

  function getBoardMinZoom() {
    if (!ZATHURA_BOARD) return 6;
    return isPhoneView() ? 10 : 12;
  }

  function initIllinoisMap() {
    const el = document.getElementById('illinois-map');
    if (!el || typeof L === 'undefined') {
      console.error('Illinois map requires Leaflet and #illinois-map');
      return;
    }

    if (ZATHURA_BOARD) {
      document.body.classList.add('zathura-board-game');
    }

    const illinoisBounds = L.latLngBounds(
      [REGION_VIEW.latMin, REGION_VIEW.lngMin],
      [REGION_VIEW.latMax, REGION_VIEW.lngMax]
    );

    const boardBounds = L.latLngBounds(ZATHURA_SW, ZATHURA_NE);
    const bounds = ZATHURA_BOARD ? boardBounds : illinoisBounds;

    illinoisMap = L.map('illinois-map', {
      maxBounds: ZATHURA_BOARD ? boardBounds.pad(0.18) : illinoisBounds.pad(0.12),
      maxBoundsViscosity: 0.92,
      minZoom: getBoardMinZoom(),
      maxZoom: 18,
      zoomControl: true
    });

    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
      maxZoom: 20
    }).addTo(illinoisMap);

    illinoisMap.fitBounds(ZATHURA_BOARD ? boardBounds.pad(0.1) : illinoisBounds);

    mapLayerCities = L.layerGroup().addTo(illinoisMap);
    mapLayerSignals = L.layerGroup().addTo(illinoisMap);

    applyCityLabels();
    scheduleMapRefresh();

    illinoisMap.on('click', () => {
      if (pointJustClicked) {
        pointJustClicked = false;
        return;
      }
      if (clueTooltip && !clueTooltip.classList.contains('hidden')) {
        clueTooltip.classList.add('hidden');
        clearTimeout(window._clueTooltipTimer);
      }
    });

    window.addEventListener('resize', onIllinoisMapResize);
    setTimeout(onIllinoisMapResize, 0);
    setTimeout(onIllinoisMapResize, 350);
  }

  /** Classic map pin; tip at bottom center of viewBox (anchored on lat/lng via CSS) */
  function getMapPinSvg(state, color, idSuffix) {
    const uid = String(idSuffix || 'pin').replace(/[^a-zA-Z0-9_-]/g, '');
    const inner = state === 'found' ? '#140206' : '#001208';
    return `
      <svg viewBox="0 0 40 56" width="100%" height="100%" class="map-pin-svg" aria-hidden="true">
        <defs>
          <filter id="pf-${uid}" x="-35%" y="-35%" width="170%" height="170%">
            <feGaussianBlur stdDeviation="1.1" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>
        <path class="map-pin-path" filter="url(#pf-${uid})" d="M20 4 C10.5 4 6 10.5 6 18 C6 27 20 50 20 50 C20 50 34 27 34 18 C34 10.5 29.5 4 20 4 Z" fill="${color}" stroke="rgba(255,255,255,0.4)" stroke-width="0.9"/>
        <circle cx="20" cy="18" r="5" fill="${inner}" opacity="0.4"/>
      </svg>
    `;
  }

  // ============== GEOLOCATION ==============
  function initGeolocation() {
    if (!navigator.geolocation) {
      elPlayerStatus.textContent = 'UNAVAILABLE';
      return;
    }

    watchId = navigator.geolocation.watchPosition(
      async pos => {
        playerPos = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        const accuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 0;

        // Compute nearest distance client-side for HUD
        if (signals.length > 0) {
          const dists = signals
            .map(s => getDistanceToSignalMeters(playerPos, s))
            .filter(Number.isFinite);
          nearestDistance = dists.length ? Math.round(Math.min(...dists)) : null;
        }

        clearProximityDismissalsWhenFar();
        syncProximityModalWithPosition();

        // Server verify for nearest distance only (completion is explicit via proximity modal).
        try {
          const result = await verifyPosition(playerPos.lat, playerPos.lng, accuracy);
          if (result.nearestDistance !== null) {
            nearestDistance = result.nearestDistance;
          }
        } catch (err) {
          console.warn('Verify request failed:', err);
        }

        updateHUD();
        updatePlayerPointData();
        updateTargetsData();
      },
      (err) => {
        if (err && err.code === 1) elPlayerStatus.textContent = 'DENIED';
        else if (err && err.code === 2) elPlayerStatus.textContent = 'UNAVAILABLE';
        else if (err && err.code === 3) elPlayerStatus.textContent = 'TIMEOUT';
        else elPlayerStatus.textContent = 'GPS ERROR';
        updateHUD();
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
    );
  }

  // ============== MOBILE NAV + CREATE FORM ==============
  function initMobileNav() {
    const nav = document.getElementById('mobile-nav');
    const terminal = document.getElementById('terminal-panel');
    const create = document.getElementById('create-panel');
    const completed = document.getElementById('completed-panel');
    const tabs = document.querySelectorAll('.mobile-tab');

    if (!nav || !terminal || !create || !completed) return;

    function setView(view) {
      if (!isMobile()) return;
      tabs.forEach(t => t.classList.toggle('active', t.dataset.view === view));
      terminal.classList.toggle('mobile-hidden', view !== 'globe');
      create.classList.toggle('mobile-hidden', view !== 'create');
      completed.classList.toggle('hidden', view !== 'completed');
      if (view === 'globe' && illinoisMap) {
        setTimeout(() => illinoisMap.invalidateSize(), 0);
        setTimeout(() => illinoisMap.invalidateSize(), 220);
      }
    }

    tabs.forEach(t => {
      t.addEventListener('click', () => setView(t.dataset.view));
    });

    const returnBtn = document.getElementById('return-globe-btn');
    if (returnBtn) {
      returnBtn.addEventListener('click', () => setView('globe'));
    }

    if (isMobile()) {
      setView('globe');
    }
  }

  function initCreateForm() {
    document.getElementById('create-signal-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const lat = parseFloat(document.getElementById('signal-lat').value);
      const lng = parseFloat(document.getElementById('signal-lng').value);
      const clue = document.getElementById('signal-clue').value.trim();
      const notes = document.getElementById('signal-notes').value.trim();
      const radius = parseFloat(document.getElementById('signal-radius').value) || 20;

      if (isNaN(lat) || isNaN(lng) || !clue) return;

      try {
        const signal = await createSignal(lat, lng, clue, notes, radius);
        signals.push(signal);
        updateTargetsData();
        updateHUD();
        e.target.reset();
      } catch (err) {
        console.error('Failed to create signal:', err);
      }
    });
  }

  // ============== LOAD & START ==============
  async function loadSignals() {
    signals = await fetchSignals();
    updateTargetsData();
    updatePlayerPointData();
    updateHUD();
    updateCompletedPanel();
  }

  function main() {
    loadCompletedIds();
    initIllinoisMap();
    initGeolocation();
    initProximityModal();
    initFirstReviewModal();
    initMementoModal();
    initCreateForm();
    initMobileNav();
    loadSignals();
    setInterval(loadSignals, 10000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', main);
  } else {
    main();
  }
})();
