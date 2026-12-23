/* ============================================================================
   VIRTUAL LIBRARY — PHASE (a): STUDY TIMER & DATABASE (IST + Server Heartbeats)
   Uses existing Supabase project (sroldouekdiskqvswsaf) & Sid/Vin switcher.
   Video is strictly local-only for camera-on gating — NEVER recorded/uploaded.
   ============================================================================ */
(function () {
  'use strict';

  const SUPABASE_URL = 'https://sroldouekdiskqvswsaf.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_yZLEi4MTty9S63BUv3NvVg_uuigMjQr';
  const ROOM_ID = 'sid-vin-sfg-2027';
  const HEARTBEAT_MS = 20000;
  const STATE_POLL_MS = 25000;
  const TAB_LOCK_KEY = 'VL_TIMER_LEADER_TAB_V1';
  const TAB_ID = 'vl_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now();
  const USER_LABELS = { siddharth: 'Siddharth', vinayak: 'Vinayak' };
  const SUBJECTS = [
    'Polity', 'Economy', 'Modern History', 'Ancient History',
    'Medieval History', 'Art & Culture', 'Geography', 'Environment',
    'Science & Tech', 'Current Affairs', 'CSAT', 'Essay / Ethics',
    'Optional', 'Revision / PYQs'
  ];
  const MODES = [
    { id: 'stopwatch', label: 'Open Focus', target: null, desc: 'Counts up — tree grows at 5, 15, 30 & 60m' },
    { id: 'pomo_25_5', label: 'Pomodoro 25/5', target: 1500, breakTarget: 300, desc: '25m focus · 5m break' },
    { id: 'pomo_50_10', label: 'Pomodoro 50/10', target: 3000, breakTarget: 600, desc: '50m focus · 10m break' }
  ];

  let rootEl = null;
  let activeSubtab = 'timer';
  let serverOffsetMs = 0;
  let serverState = {
    today_ist: '',
    active: [],
    today_totals: { siddharth: 0, vinayak: 0 },
    goals: { siddharth: 21600, vinayak: 21600 },
    recent_sessions: []
  };
  let localStream = null;
  let localCameraOn = false;
  let selectedSubject = 'Polity';
  let selectedMode = 'pomo_25_5';
  let lastTreeResult = null; // { state: 'grown'|'withered', studySec, subject }
  let tabConflict = false;
  let isBusy = false;
  let tickHandle = null;
  let heartbeatHandle = null;
  let pollHandle = null;
  let camWatchHandle = null;
  let pomoAlertedKey = '';
  let lastUserId = null;
  let initialized = false;
  let bc = null;

  function activeUid() {
    if (typeof window.getActiveUserId === 'function') {
      const u = window.getActiveUserId();
      if (u === 'vinayak' || u === 'siddharth') return u;
    }
    try {
      const s = localStorage.getItem('UPSC_ACTIVE_USER_V1');
      if (s === 'vinayak' || s === 'siddharth') return s;
    } catch (e) {}
    return 'siddharth';
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  }

  function confirmModal(title, body, onYes) {
    if (typeof window.openConfirmModal === 'function') {
      window.openConfirmModal(title, body, onYes);
    }
  }

  function serverNowMs() {
    return Date.now() + serverOffsetMs;
  }

  function syncServerClock(serverNowIso) {
    if (!serverNowIso) return;
    const ms = Date.parse(serverNowIso);
    if (!Number.isNaN(ms)) {
      serverOffsetMs = ms - Date.now();
    }
  }

  function fmtHMS(totalSec) {
    const s = Math.max(0, Math.floor(Number(totalSec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  function fmtShort(totalSec) {
    const s = Math.max(0, Math.floor(Number(totalSec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h}h`;
    return `${m}m`;
  }

  function fmtISTTime(iso) {
    if (!iso) return '—';
    try {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit', minute: '2-digit', hour12: true
      }).format(new Date(iso));
    } catch (e) {
      return String(iso).slice(11, 16);
    }
  }

  function fmtISTDate(dateStr) {
    if (!dateStr) return '—';
    try {
      const d = new Date(dateStr + 'T12:00:00+05:30');
      return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: 'numeric', month: 'short'
      }).format(d);
    } catch (e) {
      return dateStr;
    }
  }

  function sbHeaders() {
    return {
      apikey: SUPABASE_ANON_KEY,
      'Content-Type': 'application/json'
    };
  }

  async function callRpc(fnName, params, opts) {
    const url = `${SUPABASE_URL}/rest/v1/rpc/${fnName}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: sbHeaders(),
      body: JSON.stringify(params || {}),
      keepalive: !!(opts && opts.keepalive)
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j && j.message) msg = j.message;
      } catch (e) {}
      throw new Error(msg);
    }
    const data = await res.json();
    if (data && data.server_now) syncServerClock(data.server_now);
    return data;
  }

  function getActiveFor(uid) {
    const arr = serverState.active || [];
    return arr.find(a => a && a.user_id === uid) || null;
  }

  function myActive() {
    return getActiveFor(activeUid());
  }

  function liveElapsed(sess) {
    if (!sess) return { studySec: 0, breakSec: 0 };
    let study = Number(sess.study_seconds) || 0;
    let brk = Number(sess.break_seconds) || 0;
    const hbMs = Date.parse(sess.last_heartbeat_at || sess.updated_at || '');
    const rawDt = Number.isNaN(hbMs) ? 0 : Math.floor((serverNowMs() - hbMs) / 1000);
    // Cap optimistic local display at 90s past last server heartbeat so stale sessions never show fake hours
    const dt = Math.max(0, Math.min(rawDt, 90));
    if (sess.status === 'studying' && sess.camera_on) study += dt;
    else if (sess.status === 'break') brk += dt;
    return { studySec: study, breakSec: brk, staleGapSec: rawDt };
  }

  function modeMeta(modeId) {
    return MODES.find(m => m.id === modeId) || MODES[0];
  }

  function isTrackLive() {
    if (!localStream) return false;
    const tracks = localStream.getVideoTracks();
    if (!tracks.length) return false;
    const t = tracks[0];
    return t.readyState === 'live' && t.enabled && !t.muted;
  }

  /* ---- Multi-Tab Leader Lock ---- */
  function claimTabLock() {
    try {
      localStorage.setItem(TAB_LOCK_KEY, JSON.stringify({
        tabId: TAB_ID,
        userId: activeUid(),
        ts: Date.now()
      }));
    } catch (e) {}
    if (bc) {
      try { bc.postMessage({ type: 'claim', tabId: TAB_ID, userId: activeUid() }); } catch (e) {}
    }
    tabConflict = false;
  }

  function isAnotherTabLeader() {
    try {
      const raw = localStorage.getItem(TAB_LOCK_KEY);
      if (!raw) return false;
      const info = JSON.parse(raw);
      return info && info.tabId !== TAB_ID && info.userId === activeUid() && (Date.now() - info.ts) < 35000;
    } catch (e) {
      return false;
    }
  }

  function releaseTabLock() {
    try {
      const raw = localStorage.getItem(TAB_LOCK_KEY);
      if (raw) {
        const info = JSON.parse(raw);
        if (info && info.tabId === TAB_ID) localStorage.removeItem(TAB_LOCK_KEY);
      }
    } catch (e) {}
  }

  function setupTabCoordination() {
    try {
      if ('BroadcastChannel' in window && !bc) {
        bc = new BroadcastChannel('vl_timer_channel_v1');
        bc.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || msg.tabId === TAB_ID) return;
          if (msg.type === 'claim' && msg.userId === activeUid()) {
            const sess = myActive();
            if (sess) {
              tabConflict = true;
              renderPanel();
            }
          } else if (msg.type === 'state_changed') {
            refreshState(true);
          }
        };
      }
    } catch (e) {}
  }

  function broadcastStateChange() {
    if (bc) {
      try { bc.postMessage({ type: 'state_changed', tabId: TAB_ID }); } catch (e) {}
    }
  }

  /* ---- Gentle Web Audio Chime (no external files) ---- */
  function playChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(528, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(660, ctx.currentTime + 0.18);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.58);
    } catch (e) {}
  }

  /* ---- Local Camera Gate (Video NEVER Recorded or Sent Anywhere) ---- */
  async function enableCamera() {
    if (isTrackLive()) {
      localCameraOn = true;
      attachPreviewStream();
      return true;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('Camera API unavailable in this browser. Please allow HTTPS camera access.', 'error');
      return false;
    }
    try {
      if (localStream) {
        localStream.getTracks().forEach(t => t.stop());
        localStream = null;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false
      });
      localStream = stream;
      localCameraOn = true;
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.onended = () => handleCameraLost();
        vTrack.onmute = () => handleCameraLost();
      }
      attachPreviewStream();
      updateCameraUI();
      return true;
    } catch (err) {
      localCameraOn = false;
      toast('Camera permission is required while the study timer runs (video is never recorded).', 'error');
      return false;
    }
  }

  function disableCamera(silent) {
    if (localStream) {
      localStream.getTracks().forEach(t => {
        try { t.stop(); } catch (e) {}
      });
      localStream = null;
    }
    localCameraOn = false;
    if (!silent) {
      const sess = myActive();
      if (sess && sess.status === 'studying') {
        transitionStatus('paused_camera');
        toast('Camera turned off — timer auto-paused.', 'info');
      }
    }
    attachPreviewStream();
    updateCameraUI();
  }

  function handleCameraLost() {
    if (!localCameraOn) return;
    localCameraOn = false;
    const sess = myActive();
    if (sess && sess.status === 'studying') {
      transitionStatus('paused_camera');
      toast('Camera disconnected — study timer auto-paused.', 'info');
    }
    updateCameraUI();
  }

  function attachPreviewStream() {
    const vid = rootEl && rootEl.querySelector('#vl-local-video');
    if (!vid) return;
    if (localStream && localCameraOn) {
      if (vid.srcObject !== localStream) vid.srcObject = localStream;
      vid.play().catch(() => {});
    } else {
      vid.srcObject = null;
    }
  }

  function updateCameraUI() {
    const ph = rootEl && rootEl.querySelector('#vl-camera-placeholder');
    const dot = rootEl && rootEl.querySelector('#vl-cam-dot');
    const txt = rootEl && rootEl.querySelector('#vl-cam-status-text');
    const btn = rootEl && rootEl.querySelector('#vl-btn-cam');
    const live = isTrackLive() && localCameraOn;
    if (ph) ph.classList.toggle('hidden', live);
    if (dot) dot.className = 'vl-status-dot ' + (live ? 'vl-dot-studying' : 'vl-dot-paused');
    if (txt) txt.textContent = live ? 'Camera ON · Local only' : 'Camera OFF';
    if (btn) btn.textContent = live ? '📷 Turn Off Camera' : '📷 Turn On Camera';
  }

  /* ---- Growing / Withering Focus Tree SVG ---- */
  function computeTreeStage(studySec, targetSec, stateOverride) {
    if (stateOverride === 'withered') return 'withered';
    if (stateOverride === 'grown') return 'grown';
    const pct = targetSec ? (studySec / targetSec) : Math.min(1, studySec / 3600);
    if (pct >= 1) return 'grown';
    if (pct >= 0.65) return 'young';
    if (pct >= 0.35) return 'sapling';
    if (pct >= 0.12) return 'sprout';
    return 'seed';
  }

  function treeSvg(stage) {
    const soil = `<ellipse cx="80" cy="132" rx="44" ry="9" fill="#8b6b4f" opacity="0.55"/>`;
    if (stage === 'withered') {
      return `<svg viewBox="0 0 160 150" class="vl-tree-svg" aria-label="Withered tree">
        ${soil}
        <path d="M80 130 C79 110 74 96 70 78 C64 70 55 68 48 73" fill="none" stroke="#6b442a" stroke-width="6" stroke-linecap="round"/>
        <path d="M75 94 C86 86 96 86 105 93" fill="none" stroke="#6b442a" stroke-width="4.5" stroke-linecap="round"/>
        <path d="M70 78 C69 66 75 58 84 62" fill="none" stroke="#6b442a" stroke-width="4" stroke-linecap="round"/>
        <ellipse cx="47" cy="76" rx="7" ry="4" fill="#8c5a3c" opacity="0.7" transform="rotate(28 47 76)"/>
        <ellipse cx="106" cy="97" rx="7" ry="4" fill="#8c5a3c" opacity="0.65" transform="rotate(-24 106 97)"/>
        <ellipse cx="52" cy="134" rx="6" ry="2.5" fill="#8c5a3c" opacity="0.6" transform="rotate(14 52 134)"/>
        <ellipse cx="108" cy="135" rx="5.5" ry="2.5" fill="#7c4f33" opacity="0.55" transform="rotate(-18 108 135)"/>
      </svg>`;
    }
    if (stage === 'seed') {
      return `<svg viewBox="0 0 160 150" class="vl-tree-svg" aria-label="Seed planted">
        ${soil}
        <path d="M80 124 C73 116 74 108 80 104 C86 108 87 116 80 124 Z" fill="#5c3a21"/>
        <path d="M80 104 C82 97 86 95 90 96" fill="none" stroke="#2f6b43" stroke-width="2.5" stroke-linecap="round"/>
      </svg>`;
    }
    if (stage === 'sprout') {
      return `<svg viewBox="0 0 160 150" class="vl-tree-svg" aria-label="Sprout">
        ${soil}
        <path d="M80 130 C80 112 79 98 80 86" fill="none" stroke="#3c7a4e" stroke-width="4.5" stroke-linecap="round"/>
        <ellipse cx="66" cy="90" rx="14" ry="7.5" fill="#3a8b55" transform="rotate(-28 66 90)"/>
        <ellipse cx="94" cy="88" rx="14" ry="7.5" fill="#2d6e43" transform="rotate(24 94 88)"/>
      </svg>`;
    }
    if (stage === 'sapling') {
      return `<svg viewBox="0 0 160 150" class="vl-tree-svg" aria-label="Sapling">
        ${soil}
        <path d="M80 130 L80 74" stroke="#5c3a21" stroke-width="6.5" stroke-linecap="round"/>
        <circle cx="80" cy="64" r="21" fill="#2d6e43"/>
        <circle cx="65" cy="72" r="14" fill="#3a8b55"/>
        <circle cx="95" cy="72" r="14" fill="#225534"/>
      </svg>`;
    }
    if (stage === 'young') {
      return `<svg viewBox="0 0 160 150" class="vl-tree-svg" aria-label="Young tree">
        ${soil}
        <path d="M80 130 L80 62" stroke="#5c3a21" stroke-width="9" stroke-linecap="round"/>
        <path d="M80 94 L62 78" stroke="#5c3a21" stroke-width="4.5" stroke-linecap="round"/>
        <path d="M80 90 L98 76" stroke="#5c3a21" stroke-width="4.5" stroke-linecap="round"/>
        <circle cx="80" cy="54" r="27" fill="#2d6e43"/>
        <circle cx="57" cy="69" r="19" fill="#3a8b55"/>
        <circle cx="103" cy="69" r="19" fill="#225534"/>
        <circle cx="72" cy="46" r="14" fill="#4aa066" opacity="0.65"/>
      </svg>`;
    }
    return `<svg viewBox="0 0 160 150" class="vl-tree-svg" aria-label="Full blooming tree">
      ${soil}
      <path d="M80 131 L80 60" stroke="#5c3a21" stroke-width="11" stroke-linecap="round"/>
      <path d="M80 98 L56 76" stroke="#5c3a21" stroke-width="5.5" stroke-linecap="round"/>
      <path d="M80 94 L104 74" stroke="#5c3a21" stroke-width="5.5" stroke-linecap="round"/>
      <circle cx="80" cy="48" r="31" fill="#1f5a35"/>
      <circle cx="52" cy="68" r="23" fill="#2d6e43"/>
      <circle cx="108" cy="68" r="23" fill="#1c4d2e"/>
      <circle cx="67" cy="41" r="17" fill="#3f915b"/>
      <circle cx="96" cy="44" r="15" fill="#49a066" opacity="0.8"/>
      <circle cx="60" cy="60" r="3.6" fill="#fde68a"/>
      <circle cx="98" cy="56" r="3.6" fill="#fde68a"/>
      <circle cx="80" cy="34" r="3.6" fill="#fef3c7"/>
      <circle cx="114" cy="70" r="3.2" fill="#fde68a"/>
      <circle cx="46" cy="72" r="3.2" fill="#fef3c7"/>
    </svg>`;
  }

  /* ---- Server Actions ---- */
  async function refreshState(silent) {
    try {
      const data = await callRpc('vl_timer_get_state', { p_room_id: ROOM_ID });
      serverState = {
        today_ist: data.today_ist || '',
        active: Array.isArray(data.active) ? data.active : [],
        today_totals: data.today_totals || { siddharth: 0, vinayak: 0 },
        goals: data.goals || { siddharth: 21600, vinayak: 21600 },
        recent_sessions: Array.isArray(data.recent_sessions) ? data.recent_sessions : []
      };
      const sess = myActive();
      if (sess) {
        selectedSubject = sess.subject || selectedSubject;
        selectedMode = sess.mode || selectedMode;
        tabConflict = isAnotherTabLeader() && sess.leader_tab_id !== TAB_ID;
      } else {
        tabConflict = false;
      }
      renderPanel();
    } catch (err) {
      if (!silent) toast('Could not reach Virtual Library server: ' + err.message, 'error');
    }
  }

  function replaceActiveRow(newRow) {
    if (!newRow) return;
    const arr = (serverState.active || []).filter(a => a.user_id !== newRow.user_id);
    arr.push(newRow);
    serverState.active = arr;
  }

  async function startSession() {
    if (isBusy) return;
    isBusy = true;
    lastTreeResult = null;
    pomoAlertedKey = '';
    try {
      const camOk = await enableCamera();
      if (!camOk) { isBusy = false; return; }
      claimTabLock();
      const meta = modeMeta(selectedMode);
      const data = await callRpc('vl_timer_start', {
        p_room_id: ROOM_ID,
        p_user_id: activeUid(),
        p_subject: selectedSubject,
        p_mode: selectedMode,
        p_target_seconds: meta.target,
        p_tab_id: TAB_ID,
        p_camera_on: true
      });
      if (data && data.session) replaceActiveRow(data.session);
      broadcastStateChange();
      renderPanel();
      toast(`Started ${selectedSubject} focus session (${USER_LABELS[activeUid()]}).`, 'success');
    } catch (err) {
      toast('Start failed: ' + err.message, 'error');
    } finally {
      isBusy = false;
    }
  }

  async function transitionStatus(newStatus, extra) {
    if (isBusy) return;
    const sess = myActive();
    if (!sess) return;
    isBusy = true;
    try {
      let camOn = isTrackLive() && localCameraOn;
      if (newStatus === 'studying' && !camOn) {
        isBusy = false;
        const ok = await enableCamera();
        if (!ok) return;
        isBusy = true;
        camOn = true;
      }
      claimTabLock();
      const data = await callRpc('vl_timer_transition', {
        p_room_id: ROOM_ID,
        p_user_id: activeUid(),
        p_tab_id: TAB_ID,
        p_new_status: newStatus,
        p_camera_on: camOn,
        p_pomo_phase: (extra && extra.pomo_phase) || null,
        p_inc_cycle: !!(extra && extra.inc_cycle)
      });
      if (data && data.session) replaceActiveRow(data.session);
      broadcastStateChange();
      renderPanel();
    } catch (err) {
      toast('Status update failed: ' + err.message, 'error');
    } finally {
      isBusy = false;
    }
  }

  async function sendHeartbeat(takeOver) {
    const sess = myActive();
    if (!sess) return;
    if (!takeOver && tabConflict) return;
    const camOn = isTrackLive() && localCameraOn;
    if (sess.status === 'studying' && !camOn) {
      // Enforce camera-on rule before heartbeating
      await transitionStatus('paused_camera');
      return;
    }
    try {
      if (takeOver || !isAnotherTabLeader()) claimTabLock();
      const data = await callRpc('vl_timer_heartbeat', {
        p_room_id: ROOM_ID,
        p_user_id: activeUid(),
        p_tab_id: TAB_ID,
        p_camera_on: camOn,
        p_take_over: !!takeOver
      });
      if (data && data.conflict) {
        tabConflict = true;
        renderPanel();
        return;
      }
      if (data && data.session) {
        tabConflict = false;
        replaceActiveRow(data.session);
      }
    } catch (err) {
      // Offline — keep showing capped local elapsed time until internet returns
    }
  }

  async function stopSession(abandoned) {
    if (isBusy) return;
    const sess = myActive();
    if (!sess) return;
    isBusy = true;
    try {
      const data = await callRpc('vl_timer_stop', {
        p_room_id: ROOM_ID,
        p_user_id: activeUid(),
        p_tab_id: TAB_ID,
        p_abandoned: !!abandoned
      });
      lastTreeResult = {
        state: data.tree_state || (abandoned ? 'withered' : 'grown'),
        studySec: Number(data.total_study_seconds) || 0,
        subject: sess.subject,
        split: !!data.split_from_midnight
      };
      serverState.active = (serverState.active || []).filter(a => a.user_id !== activeUid());
      releaseTabLock();
      disableCamera(true);
      broadcastStateChange();
      await refreshState(true);
      if (lastTreeResult.state === 'grown') {
        playChime();
        toast(`Saved ${fmtShort(lastTreeResult.studySec)} of ${sess.subject}${lastTreeResult.split ? ' (split across midnight IST)' : ''} — your tree grew! 🌳`, 'success');
      } else {
        toast(`Session ended (${fmtShort(lastTreeResult.studySec)} saved) — tree withered.`, 'info');
      }
    } catch (err) {
      toast('Could not stop session: ' + err.message, 'error');
    } finally {
      isBusy = false;
    }
  }

  /* ---- Live 1-Second Display Tick ---- */
  function onTick() {
    const sess = myActive();
    const curUser = activeUid();
    if (curUser !== lastUserId) {
      lastUserId = curUser;
      tabConflict = false;
      refreshState(true);
      return;
    }
    if (sess && sess.status === 'studying' && !isTrackLive()) {
      handleCameraLost();
      return;
    }
    updateLiveNodes();
  }

  function updateLiveNodes() {
    if (!rootEl) return;
    const uid = activeUid();
    const sess = myActive();
    const mainDisp = rootEl.querySelector('#vl-main-clock');
    const brkDisp = rootEl.querySelector('#vl-break-clock');
    const treeWrap = rootEl.querySelector('#vl-tree-wrap');
    const treeLbl = rootEl.querySelector('#vl-tree-label');

    if (sess) {
      const { studySec, breakSec } = liveElapsed(sess);
      const meta = modeMeta(sess.mode);
      if (mainDisp) {
        if (meta.target && sess.status !== 'break') {
          const rem = Math.max(0, meta.target - studySec);
          mainDisp.textContent = fmtHMS(rem);
          if (rem === 0 && sess.status === 'studying') {
            const key = `${sess.started_at}_${sess.pomo_cycles}`;
            if (pomoAlertedKey !== key) {
              pomoAlertedKey = key;
              playChime();
              toast(`🎉 ${meta.label} focus complete! Click Stop to plant your tree or take a break.`, 'success');
            }
          }
        } else {
          mainDisp.textContent = fmtHMS(studySec);
        }
      }
      if (brkDisp) brkDisp.textContent = fmtHMS(breakSec);
      if (treeWrap) {
        const stage = computeTreeStage(studySec, meta.target, null);
        if (treeWrap.dataset.stage !== stage) {
          treeWrap.dataset.stage = stage;
          treeWrap.innerHTML = treeSvg(stage);
        }
        treeWrap.classList.toggle('vl-tree-growing', sess.status === 'studying');
        treeWrap.classList.remove('vl-withered');
      }
      if (treeLbl) {
        const pct = meta.target ? Math.min(100, Math.round((studySec / meta.target) * 100)) : Math.min(100, Math.round((studySec / 3600) * 100));
        treeLbl.textContent = sess.status === 'studying'
          ? `Growing · ${pct}% (${fmtShort(studySec)} studied)`
          : sess.status === 'break'
            ? `Resting on break · Study time paused`
            : `Paused (camera off) · Turn camera on to resume`;
      }
    }

    // Update both partner cards' live totals
    ['siddharth', 'vinayak'].forEach(pId => {
      const pSess = getActiveFor(pId);
      const base = Number((serverState.today_totals || {})[pId]) || 0;
      const goal = Number((serverState.goals || {})[pId]) || 21600;
      const elTotal = rootEl.querySelector(`#vl-partner-total-${pId}`);
      const elBar = rootEl.querySelector(`#vl-partner-bar-${pId}`);
      const elSub = rootEl.querySelector(`#vl-partner-sub-${pId}`);
      let liveAdd = 0;
      if (pSess) {
        liveAdd = liveElapsed(pSess).studySec;
      }
      const totalNow = base + liveAdd;
      if (elTotal) elTotal.textContent = fmtHMS(totalNow);
      if (elBar) elBar.style.width = `${Math.min(100, Math.round((totalNow / Math.max(1, goal)) * 100))}%`;
      if (elSub && pSess) {
        const label = pSess.status === 'studying' ? 'Studying' : pSess.status === 'break' ? 'On break' : 'Paused (cam off)';
        elSub.textContent = `${label} · ${pSess.subject} · ${fmtHMS(liveAdd)}`;
      }
    });
  }

  /* ---- Render Panel ---- */
  function renderPartnerCard(pId) {
    const isMe = pId === activeUid();
    const sess = getActiveFor(pId);
    const base = Number((serverState.today_totals || {})[pId]) || 0;
    const goal = Number((serverState.goals || {})[pId]) || 21600;
    const add = sess ? liveElapsed(sess).studySec : 0;
    const total = base + add;
    const pct = Math.min(100, Math.round((total / Math.max(1, goal)) * 100));
    const statusCls = !sess ? 'vl-dot-offline' : sess.status === 'studying' ? 'vl-dot-studying' : sess.status === 'break' ? 'vl-dot-break' : 'vl-dot-paused';
    const statusTxt = !sess ? 'Offline' : sess.status === 'studying' ? `Studying · ${sess.subject}` : sess.status === 'break' ? `On break · ${sess.subject}` : `Paused (cam off) · ${sess.subject}`;

    return `
      <div class="elevated-surface rounded-2xl p-4 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="vl-status-dot ${statusCls}"></span>
            <span class="font-extrabold text-sm truncate">${esc(USER_LABELS[pId])}${isMe ? ' <span class="text-[10px] font-semibold text-muted">(You)</span>' : ''}</span>
          </div>
          <span id="vl-partner-total-${pId}" class="font-mono text-sm font-extrabold">${fmtHMS(total)}</span>
        </div>
        <div id="vl-partner-sub-${pId}" class="text-[11px] text-muted truncate">${esc(sess ? `${statusTxt} · ${fmtHMS(add)}` : 'Offline · Ready to study')}</div>
        <div class="w-full h-2 rounded-full bg-[#d8cbb8] dark:bg-[#3a2d22] overflow-hidden">
          <div id="vl-partner-bar-${pId}" class="h-full rounded-full ${pId === 'vinayak' ? 'bg-[#1c4d2e]' : 'bg-[#5c3a21]'} transition-all" style="width:${pct}%"></div>
        </div>
        <div class="flex items-center justify-between text-[10px] text-muted font-mono">
          <span>Today (IST)</span>
          <span>Goal: ${fmtShort(goal)} (${pct}%)</span>
        </div>
      </div>
    `;
  }

  function renderTimerView() {
    const uid = activeUid();
    const sess = myActive();
    const meta = modeMeta(sess ? sess.mode : selectedMode);
    const live = sess ? liveElapsed(sess) : { studySec: 0, breakSec: 0 };
    const stage = sess
      ? computeTreeStage(live.studySec, meta.target, null)
      : (lastTreeResult ? (lastTreeResult.state === 'withered' ? 'withered' : 'grown') : 'seed');
    const displayClock = sess
      ? (meta.target && sess.status !== 'break' ? fmtHMS(Math.max(0, meta.target - live.studySec)) : fmtHMS(live.studySec))
      : (meta.target ? fmtHMS(meta.target) : '00:00');
    const camLive = isTrackLive() && localCameraOn;
    const recent = (serverState.recent_sessions || []).slice(0, 8);

    return `
      ${tabConflict ? `
        <div class="rounded-2xl px-4 py-3 border border-[#b45309]/50 bg-[#fef3c7] dark:bg-[#3b2611] text-[#78350f] dark:text-[#fde68a] flex flex-wrap items-center justify-between gap-2 text-xs">
          <span class="font-bold">⚠ This timer is already running in another tab. Heartbeats are paused here to prevent double counting.</span>
          <button type="button" id="vl-btn-takeover" class="px-3 py-1 rounded-xl font-bold bg-[#5c3a21] text-white">Take Over Here</button>
        </div>
      ` : ''}

      <div class="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <!-- Main Timer & Tree Card -->
        <div class="lg:col-span-8 card-surface rounded-2xl p-5 space-y-5">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#ccbba4]/70 dark:border-[#47382b]/70 pb-3">
            <div>
              <h2 class="text-base font-extrabold">Focus Timer · <span class="text-[#5c3a21] dark:text-[#e6c39c]">${esc(USER_LABELS[uid])}</span></h2>
              <p class="text-[11px] text-muted">Timer counts only study time while your camera is ON. Heartbeats save every 20s using server time (IST).</p>
            </div>
            <span class="px-2.5 py-1 rounded-full text-[11px] font-bold elevated-surface">
              ${sess ? (sess.status === 'studying' ? '🟢 Studying' : sess.status === 'break' ? '🟠 On Break' : '🔴 Paused (Cam Off)') : '⚪ Ready'}
            </span>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
            <!-- Growing Focus Tree -->
            <div class="vl-tree-stage ${stage === 'withered' ? 'vl-withered' : ''} p-4">
              <div id="vl-tree-wrap" data-stage="${stage}" class="${sess && sess.status === 'studying' ? 'vl-tree-growing' : ''}">
                ${treeSvg(stage)}
              </div>
              <div id="vl-tree-label" class="text-[11px] font-semibold text-muted text-center mt-1">
                ${sess
                  ? (sess.status === 'studying' ? 'Tree is growing as you study…' : sess.status === 'break' ? 'Resting on break · Study time paused' : 'Paused — turn camera on to resume')
                  : (lastTreeResult
                      ? (lastTreeResult.state === 'grown' ? `Last tree grew! (${fmtShort(lastTreeResult.studySec)} ${esc(lastTreeResult.subject)})` : `Last tree withered (${fmtShort(lastTreeResult.studySec)})`)
                      : 'Choose a subject and press Start to plant your tree')}
              </div>
            </div>

            <!-- Clock & Metrics -->
            <div class="text-center space-y-3">
              <div class="text-[11px] font-bold uppercase tracking-wider text-muted">${esc(sess ? sess.subject : selectedSubject)} · ${esc(meta.label)}</div>
              <div id="vl-main-clock" class="vl-timer-display text-5xl font-mono font-extrabold">${displayClock}</div>
              <div class="flex items-center justify-center gap-4 text-xs text-muted font-mono">
                <span>Break: <strong id="vl-break-clock">${fmtHMS(live.breakSec)}</strong></span>
                <span>•</span>
                <span>IST: <strong>${esc(serverState.today_ist || '—')}</strong></span>
              </div>
              ${sess ? `
                <div class="flex flex-wrap items-center justify-center gap-2 pt-2">
                  ${sess.status === 'studying'
                    ? `<button type="button" id="vl-btn-break" class="px-4 py-2 rounded-xl text-xs font-bold btn-secondary">☕ Break</button>`
                    : `<button type="button" id="vl-btn-resume" class="px-4 py-2 rounded-xl text-xs font-bold btn-primary">▶ Resume</button>`}
                  <button type="button" id="vl-btn-stop" class="px-4 py-2 rounded-xl text-xs font-bold bg-[#1c4d2e] text-white hover:opacity-90">✓ Stop &amp; Save</button>
                  <button type="button" id="vl-btn-abandon" class="px-3 py-2 rounded-xl text-xs font-bold text-[#8c2323] dark:text-[#eb9494] hover:underline">Abandon</button>
                </div>
              ` : `
                <div class="pt-2">
                  <button type="button" id="vl-btn-start" class="w-full sm:w-auto px-7 py-3 rounded-xl text-sm font-extrabold btn-primary">▶ Start Studying (Camera On)</button>
                </div>
              `}
            </div>
          </div>

          ${!sess ? `
            <!-- Setup Selectors -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#ccbba4]/60 dark:border-[#47382b]/60">
              <div>
                <label class="block text-[11px] font-semibold text-muted mb-1">Subject</label>
                <select id="vl-subject-sel" class="w-full px-3 py-2 rounded-xl elevated-surface text-xs font-bold">
                  ${SUBJECTS.map(s => `<option value="${esc(s)}" ${s === selectedSubject ? 'selected' : ''}>${esc(s)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="block text-[11px] font-semibold text-muted mb-1">Timer Mode</label>
                <select id="vl-mode-sel" class="w-full px-3 py-2 rounded-xl elevated-surface text-xs font-bold">
                  ${MODES.map(m => `<option value="${m.id}" ${m.id === selectedMode ? 'selected' : ''}>${esc(m.label)} — ${esc(m.desc)}</option>`).join('')}
                </select>
              </div>
            </div>
          ` : ''}
        </div>

        <!-- Right Sidebar: Local Camera + Both Partners -->
        <div class="lg:col-span-4 space-y-4">
          <div class="card-surface rounded-2xl p-4 space-y-3">
            <div class="flex items-center justify-between">
              <h3 class="text-xs font-extrabold">Camera Gate (Study Check)</h3>
              <span class="text-[10px] font-bold text-[#1c4d2e] dark:text-[#86efac]">Never Recorded</span>
            </div>
            <div class="vl-camera-wrap">
              <video id="vl-local-video" autoplay playsinline muted></video>
              <div id="vl-camera-placeholder" class="vl-camera-placeholder ${camLive ? 'hidden' : ''}">
                <div class="text-2xl mb-1">📷</div>
                <div class="text-xs font-bold">Camera is off</div>
                <div class="text-[10px] opacity-75 mt-0.5">Turns on when you start studying. Video stays strictly inside your browser.</div>
              </div>
              <div class="vl-camera-badge">
                <span class="inline-flex items-center gap-1.5">
                  <span id="vl-cam-dot" class="vl-status-dot ${camLive ? 'vl-dot-studying' : 'vl-dot-paused'}"></span>
                  <span id="vl-cam-status-text">${camLive ? 'Camera ON · Local only' : 'Camera OFF'}</span>
                </span>
              </div>
            </div>
            <button type="button" id="vl-btn-cam" class="w-full py-2 rounded-xl text-xs font-bold btn-secondary">
              ${camLive ? '📷 Turn Off Camera' : '📷 Turn On Camera'}
            </button>
          </div>

          <div class="card-surface rounded-2xl p-4 space-y-3">
            <div class="flex items-center justify-between">
              <h3 class="text-xs font-extrabold">Study Partners · Today (IST)</h3>
              <button type="button" id="vl-btn-refresh" class="text-[11px] font-semibold text-muted hover:underline">↻ Refresh</button>
            </div>
            ${renderPartnerCard('siddharth')}
            ${renderPartnerCard('vinayak')}
          </div>
        </div>
      </div>

      <!-- Recent Completed Sessions -->
      <div class="card-surface rounded-2xl p-5 space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm font-extrabold">Recent Saved Sessions (IST)</h3>
          <span class="text-[11px] text-muted">Full analytics, heatmap &amp; CSV export arrive in Phase (b).</span>
        </div>
        ${recent.length ? `
          <div class="overflow-x-auto">
            <table class="w-full text-xs text-left">
              <thead>
                <tr class="border-b border-[#ccbba4] dark:border-[#47382b] text-[11px] text-muted">
                  <th class="py-2 pr-3">User</th>
                  <th class="py-2 pr-3">Date (IST)</th>
                  <th class="py-2 pr-3">Day</th>
                  <th class="py-2 pr-3">Subject</th>
                  <th class="py-2 pr-3">Start → End</th>
                  <th class="py-2 pr-3">Study</th>
                  <th class="py-2 pr-3">Break</th>
                  <th class="py-2 text-right">Tree</th>
                </tr>
              </thead>
              <tbody>
                ${recent.map(r => `
                  <tr class="border-b border-[#ccbba4]/40 dark:border-[#47382b]/40">
                    <td class="py-2 pr-3 font-bold">${esc(USER_LABELS[r.user_id] || r.user_id)}</td>
                    <td class="py-2 pr-3 font-mono">${esc(fmtISTDate(r.date_ist))}${r.split_from_midnight ? ' <span class="text-[10px] px-1 rounded elevated-surface" title="Split across IST midnight">midnight</span>' : ''}</td>
                    <td class="py-2 pr-3">${esc((r.day_of_week || '').slice(0, 3))}</td>
                    <td class="py-2 pr-3 font-semibold">${esc(r.subject)}</td>
                    <td class="py-2 pr-3 font-mono text-muted">${esc(fmtISTTime(r.started_at))} → ${esc(fmtISTTime(r.ended_at))}</td>
                    <td class="py-2 pr-3 font-mono font-bold text-[#1c4d2e] dark:text-[#86efac]">${fmtShort(r.study_seconds)}</td>
                    <td class="py-2 pr-3 font-mono text-muted">${fmtShort(r.break_seconds)}</td>
                    <td class="py-2 text-right">${r.tree_state === 'grown' ? '🌳 Grown' : '🥀 Withered'}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        ` : `<div class="text-xs text-muted py-4 text-center">No completed sessions yet. Start your first focus session above!</div>`}
      </div>
    `;
  }

  function renderComingSoon(title, phaseLabel, bullets) {
    return `
      <div class="card-surface rounded-2xl p-6 space-y-3 text-center max-w-xl mx-auto">
        <div class="text-2xl">🚧</div>
        <h3 class="text-base font-extrabold">${esc(title)} (${esc(phaseLabel)})</h3>
        <p class="text-xs text-muted">Scheduled right after you test and approve Phase (a):</p>
        <ul class="text-xs text-left inline-block space-y-1 text-muted mt-1">
          ${bullets.map(b => `<li>• ${esc(b)}</li>`).join('')}
        </ul>
      </div>
    `;
  }

  function renderPanel() {
    if (!rootEl) return;
    const tabs = [
      { id: 'timer', label: '⏱ Focus Timer' },
      { id: 'analysis', label: '📊 Analysis (Phase b)', locked: true },
      { id: 'room', label: '🎥 Video Room (Phase c)', locked: true },
      { id: 'repo', label: '📚 Repository (Phase d)', locked: true }
    ];

    let bodyHtml = '';
    if (activeSubtab === 'timer') {
      bodyHtml = renderTimerView();
    } else if (activeSubtab === 'analysis') {
      bodyHtml = renderComingSoon('Study Analysis Dashboard', 'Phase b', [
        'Daily, weekly & monthly totals in IST',
        'Subject breakdown, calendar heatmap, streaks & daily goal',
        'Siddharth vs. Vinayak comparison, filters & CSV export'
      ]);
    } else if (activeSubtab === 'room') {
      bodyHtml = renderComingSoon('Live Video Study Room', 'Phase c', [
        'Private 2-person WebRTC P2P room with STUN + TURN',
        'Camera/mic toggles (muted by default), auto-reconnect',
        'Side-by-side live video tiles, status & ticking timers'
      ]);
    } else {
      bodyHtml = renderComingSoon('Shared Study Repository', 'Phase d', [
        'Upload PDFs, images, notes & links (Supabase Storage, free 1 GB)',
        'Subject & topic folders, search, preview & download',
        'Shows uploader & timestamp; only uploader can delete'
      ]);
    }

    rootEl.innerHTML = `
      <div class="vl-root">
        <div class="card-surface rounded-2xl p-4 sm:p-5 space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="flex flex-wrap items-center gap-2">
                <h1 class="text-lg sm:text-xl font-extrabold tracking-tight">Virtual Library</h1>
                <span class="px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-[#ece2d2] dark:bg-[#2b2119] border border-[#ccbba4] dark:border-[#47382b]">Phase (a) · Timer &amp; DB</span>
              </div>
              <p class="text-[11px] text-muted mt-0.5">Active profile: <strong>${esc(USER_LABELS[activeUid()])}</strong> · IST server-synced focus timer (camera required, never recorded).</p>
            </div>
          </div>
          <div class="vl-subnav">
            ${tabs.map(t => `<button type="button" data-vl-tab="${t.id}" class="vl-subtab ${activeSubtab === t.id ? 'vl-active' : ''} ${t.locked ? 'vl-locked' : ''}">${t.label}</button>`).join('')}
          </div>
        </div>
        ${bodyHtml}
      </div>
    `;

    rootEl.querySelectorAll('[data-vl-tab]').forEach(btn => {
      btn.onclick = () => { activeSubtab = btn.dataset.vlTab; renderPanel(); };
    });

    const subSel = rootEl.querySelector('#vl-subject-sel');
    if (subSel) subSel.onchange = () => { selectedSubject = subSel.value; };
    const modeSel = rootEl.querySelector('#vl-mode-sel');
    if (modeSel) modeSel.onchange = () => { selectedMode = modeSel.value; renderPanel(); };

    const bStart = rootEl.querySelector('#vl-btn-start');
    if (bStart) bStart.onclick = startSession;
    const bBreak = rootEl.querySelector('#vl-btn-break');
    if (bBreak) bBreak.onclick = () => transitionStatus('break');
    const bResume = rootEl.querySelector('#vl-btn-resume');
    if (bResume) bResume.onclick = () => transitionStatus('studying');
    const bStop = rootEl.querySelector('#vl-btn-stop');
    if (bStop) bStop.onclick = () => {
      const sess = myActive();
      const meta = modeMeta(sess && sess.mode);
      const studied = sess ? liveElapsed(sess).studySec : 0;
      const early = meta.target && studied < meta.target;
      confirmModal(
        early ? 'Stop Before Pomodoro Ends?' : 'Save Study Session?',
        early
          ? `Only ${fmtShort(studied)} of ${fmtShort(meta.target)} completed. Stopping now saves your time, but the tree will wither.`
          : `Save ${fmtShort(studied)} of ${sess ? sess.subject : ''} to your Virtual Library log?`,
        () => stopSession(false)
      );
    };
    const bAbandon = rootEl.querySelector('#vl-btn-abandon');
    if (bAbandon) bAbandon.onclick = () => {
      confirmModal(
        'Abandon This Session?',
        'Your tree will wither, and only confirmed study time so far will be logged.',
        () => stopSession(true)
      );
    };
    const bCam = rootEl.querySelector('#vl-btn-cam');
    if (bCam) bCam.onclick = async () => {
      if (isTrackLive() && localCameraOn) disableCamera(false);
      else await enableCamera();
    };
    const bRef = rootEl.querySelector('#vl-btn-refresh');
    if (bRef) bRef.onclick = () => refreshState(false);
    const bTake = rootEl.querySelector('#vl-btn-takeover');
    if (bTake) bTake.onclick = async () => {
      claimTabLock();
      tabConflict = false;
      await sendHeartbeat(true);
      renderPanel();
      toast('Timer moved to this tab.', 'success');
    };

    attachPreviewStream();
    updateCameraUI();
  }

  function startLoops() {
    if (tickHandle) clearInterval(tickHandle);
    if (heartbeatHandle) clearInterval(heartbeatHandle);
    if (pollHandle) clearInterval(pollHandle);
    if (camWatchHandle) clearInterval(camWatchHandle);

    tickHandle = setInterval(onTick, 1000);
    heartbeatHandle = setInterval(() => {
      const sess = myActive();
      if (sess && !tabConflict) sendHeartbeat(false);
    }, HEARTBEAT_MS);
    pollHandle = setInterval(() => refreshState(true), STATE_POLL_MS);
    camWatchHandle = setInterval(() => {
      if (localCameraOn && !isTrackLive()) handleCameraLost();
    }, 1500);

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        refreshState(true);
      } else if (myActive() && !tabConflict) {
        sendHeartbeat(false);
      }
    });
    window.addEventListener('pagehide', () => {
      const sess = myActive();
      if (sess && !tabConflict) {
        try {
          fetch(`${SUPABASE_URL}/rest/v1/rpc/vl_timer_heartbeat`, {
            method: 'POST',
            headers: sbHeaders(),
            keepalive: true,
            body: JSON.stringify({
              p_room_id: ROOM_ID,
              p_user_id: activeUid(),
              p_tab_id: TAB_ID,
              p_camera_on: isTrackLive() && localCameraOn,
              p_take_over: false
            })
          }).catch(() => {});
        } catch (e) {}
      }
      releaseTabLock();
    });
  }

  function init() {
    rootEl = document.getElementById('vl-app-root');
    if (!rootEl) return;
    lastUserId = activeUid();
    if (!initialized) {
      initialized = true;
      setupTabCoordination();
      startLoops();
    }
    renderPanel();
    refreshState(true);
  }

  window.VIRTUAL_LIBRARY = {
    init,
    refresh: () => refreshState(false),
    onUserSwitch: () => {
      lastUserId = activeUid();
      tabConflict = false;
      refreshState(true);
    },
    // Exposed for automated verification & later phases
    _debug: { computeTreeStage, fmtHMS, fmtShort, liveElapsed }
  };
})();
