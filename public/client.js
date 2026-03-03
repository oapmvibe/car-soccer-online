(() => {
  // --- DOM
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  const menu = document.getElementById('menu');
  const statusEl = document.getElementById('status');
  const bannerEl = document.getElementById('banner');
  const scoreEl = document.getElementById('score');
  const timeEl = document.getElementById('time');

  const serverInput = document.getElementById('serverUrl');
  const saveServerBtn = document.getElementById('saveServer');

  const stick = document.getElementById('stick');
  const stickKnob = document.getElementById('stickKnob');
  const boostBtn = document.getElementById('boost');

  // --- Canvas sizing
  function resize() {
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  window.addEventListener('resize', resize);
  resize();

  // --- Config
  const STORAGE_KEY = 'carSoccerServerUrl';
  const saved = localStorage.getItem(STORAGE_KEY) || '';
  serverInput.value = saved;

  saveServerBtn.addEventListener('click', () => {
    localStorage.setItem(STORAGE_KEY, serverInput.value.trim());
    flash('Saved server URL');
  });

  // --- Game state
  let socket = null;
  let joined = null;
  let modeWanted = 1;

  // snapshots for interpolation
  const snapshots = [];
  const MAX_SNAPS = 30;
  const INTERP_DELAY = 120; // ms

  let field = { w: 1600, h: 900, goalY1: 330, goalY2: 570 };

  // input
  const input = { throttle: 0, steer: 0, boost: false };
  let keys = { up:false, down:false, left:false, right:false };

  // Touch joystick
  let stickActiveId = null;
  let stickCenter = { x: 0, y: 0 };
  let stickVec = { x: 0, y: 0 };

  function clamp(v,a,b){ return Math.max(a, Math.min(b, v)); }

  function flash(msg){
    bannerEl.textContent = msg;
  }

  function setStatus(msg){
    statusEl.textContent = msg;
  }

  function fmtTime(sec, overtime){
    if (overtime) return 'OT';
    sec = Math.max(0, Math.floor(sec));
    const m = String(Math.floor(sec/60)).padStart(2,'0');
    const s = String(sec%60).padStart(2,'0');
    return `${m}:${s}`;
  }

  // --- Connection
  function ensureServerUrl() {
    let url = (serverInput.value || '').trim();
    if (!url) url = (localStorage.getItem(STORAGE_KEY) || '').trim();
    return url;
  }

  function connectAndJoin(mode){
    modeWanted = mode;
    const url = ensureServerUrl();
    if (!url) {
      setStatus('Enter your Render server URL, then press Save.');
      return;
    }

    setStatus('Connecting…');

    // Tear down
    if (socket) {
      try { socket.disconnect(); } catch(e) {}
      socket = null;
    }

    socket = io(url, {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 2000,
      timeout: 10000
    });

    socket.on('connect', () => {
      setStatus('Connected. Joining match…');
      socket.emit('join', mode);
    });

    socket.on('connect_error', (err) => {
      setStatus('Connection error. Check server URL / CORS.');
      console.error(err);
    });

    socket.on('joined', (info) => {
      joined = info;
      menu.style.display = 'none';
      flash(`Joined ${info.mode}v${info.mode} as ${info.team.toUpperCase()}. Waiting for players…`);
    });

    socket.on('roster', (r) => {
      if (r.phase === 'waiting') {
        flash(`Waiting for players: ${r.count}/${r.capacity}`);
      } else if (r.phase === 'playing') {
        flash('GO!');
      } else if (r.phase === 'ended') {
        flash('Match ended');
      }
    });

    socket.on('state', (snap) => {
      field = snap.field;
      snapshots.push({ t: performance.now(), snap });
      while (snapshots.length > MAX_SNAPS) snapshots.shift();

      scoreEl.textContent = `${snap.score.red} - ${snap.score.blue}`;
      timeEl.textContent = fmtTime(snap.timeLeft, snap.overtime);

      if (snap.phase === 'ended') {
        if (snap.winner === 'draw') flash('Match ended: DRAW');
        else flash(`Match ended: ${String(snap.winner).toUpperCase()} wins`);
        menu.style.display = 'grid';
      }
    });
  }

  // Mode buttons
  for (const btn of document.querySelectorAll('.modes button')) {
    btn.addEventListener('click', () => connectAndJoin(Number(btn.dataset.mode)));
  }

  // --- Keyboard controls
  window.addEventListener('keydown', (e) => {
    if (e.code === 'ArrowUp' || e.code === 'KeyW') keys.up = true;
    if (e.code === 'ArrowDown' || e.code === 'KeyS') keys.down = true;
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = true;
    if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = true;
    if (e.code === 'Space') input.boost = true;
  });

  window.addEventListener('keyup', (e) => {
    if (e.code === 'ArrowUp' || e.code === 'KeyW') keys.up = false;
    if (e.code === 'ArrowDown' || e.code === 'KeyS') keys.down = false;
    if (e.code === 'ArrowLeft' || e.code === 'KeyA') keys.left = false;
    if (e.code === 'ArrowRight' || e.code === 'KeyD') keys.right = false;
    if (e.code === 'Space') input.boost = false;
  });

  function updateInputFromKeys(){
    const throttle = (keys.up ? 1 : 0) + (keys.down ? -1 : 0);
    const steer = (keys.right ? 1 : 0) + (keys.left ? -1 : 0);
    input.throttle = clamp(throttle, -1, 1);
    input.steer = clamp(steer, -1, 1);
  }

  // --- Touch joystick
  function setKnob(nx, ny){
    // nx,ny in [-1,1]
    const max = 50;
    const x = nx * max;
    const y = ny * max;
    stickKnob.style.transform = `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`;
  }

  stick.addEventListener('pointerdown', (e) => {
    stick.setPointerCapture(e.pointerId);
    stickActiveId = e.pointerId;
    const rect = stick.getBoundingClientRect();
    stickCenter.x = rect.left + rect.width/2;
    stickCenter.y = rect.top + rect.height/2;
    stickVec.x = 0; stickVec.y = 0;
    setKnob(0,0);
  });

  stick.addEventListener('pointermove', (e) => {
    if (stickActiveId !== e.pointerId) return;
    const dx = e.clientX - stickCenter.x;
    const dy = e.clientY - stickCenter.y;
    const max = 60;
    const nx = clamp(dx / max, -1, 1);
    const ny = clamp(dy / max, -1, 1);
    stickVec.x = nx;
    stickVec.y = ny;
    setKnob(nx, ny);
  });

  function endStick(e){
    if (stickActiveId !== e.pointerId) return;
    stickActiveId = null;
    stickVec.x = 0; stickVec.y = 0;
    setKnob(0,0);
  }

  stick.addEventListener('pointerup', endStick);
  stick.addEventListener('pointercancel', endStick);

  boostBtn.addEventListener('pointerdown', (e) => {
    boostBtn.setPointerCapture(e.pointerId);
    input.boost = true;
    boostBtn.style.background = 'rgba(255,255,255,0.35)';
  });
  boostBtn.addEventListener('pointerup', () => {
    input.boost = false;
    boostBtn.style.background = 'rgba(255,255,255,0.22)';
  });
  boostBtn.addEventListener('pointercancel', () => {
    input.boost = false;
    boostBtn.style.background = 'rgba(255,255,255,0.22)';
  });

  function updateInputFromStick(){
    // throttle = -y, steer = x
    if (stickActiveId !== null) {
      input.throttle = clamp(-stickVec.y, -1, 1);
      input.steer = clamp(stickVec.x, -1, 1);
    }
  }

  // --- Networking send loop
  setInterval(() => {
    if (!socket || !socket.connected) return;
    updateInputFromKeys();
    updateInputFromStick();
    socket.emit('input', input);
  }, 33); // ~30Hz

  // --- Rendering
  function lerp(a,b,t){ return a + (b-a)*t; }
  function lerpAngle(a,b,t){
    // shortest path
    let d = b - a;
    while (d > Math.PI) d -= Math.PI*2;
    while (d < -Math.PI) d += Math.PI*2;
    return a + d*t;
  }

  function getInterpolatedState(){
    if (snapshots.length === 0) return null;
    const now = performance.now();
    const target = now - INTERP_DELAY;

    // find two snapshots around target
    let a = null, b = null;
    for (let i=snapshots.length-1;i>=0;i--){
      if (snapshots[i].t <= target){
        a = snapshots[i];
        b = snapshots[i+1] || snapshots[i];
        break;
      }
    }
    if (!a) { a = snapshots[0]; b = snapshots[1] || snapshots[0]; }

    const t = (b.t - a.t) > 0 ? clamp((target - a.t) / (b.t - a.t), 0, 1) : 0;

    const sa = a.snap;
    const sb = b.snap;

    const out = {
      field: sa.field,
      score: sa.score,
      timeLeft: sa.timeLeft,
      overtime: sa.overtime,
      phase: sa.phase,
      winner: sa.winner,
      ball: {
        x: lerp(sa.ball.x, sb.ball.x, t),
        y: lerp(sa.ball.y, sb.ball.y, t)
      },
      players: []
    };

    const mapB = new Map(sb.players.map(p => [p.id, p]));
    for (const pa of sa.players){
      const pb = mapB.get(pa.id) || pa;
      out.players.push({
        id: pa.id,
        team: pa.team,
        x: lerp(pa.x, pb.x, t),
        y: lerp(pa.y, pb.y, t),
        angle: lerpAngle(pa.angle, pb.angle, t)
      });
    }

    return out;
  }

  function worldToScreenTransform(){
    const w = field.w;
    const h = field.h;

    const screenW = window.innerWidth;
    const screenH = window.innerHeight;

    const scale = Math.min(screenW / w, screenH / h);
    const offsetX = (screenW - w*scale)/2;
    const offsetY = (screenH - h*scale)/2;

    return { scale, offsetX, offsetY };
  }

  function drawField(tr){
    const { scale, offsetX, offsetY } = tr;

    // background already green via canvas, draw lines
    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    // outer bounds
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 6;
    ctx.strokeRect(0, 0, field.w, field.h);

    // mid line
    ctx.beginPath();
    ctx.moveTo(field.w/2, 0);
    ctx.lineTo(field.w/2, field.h);
    ctx.stroke();

    // center circle
    ctx.beginPath();
    ctx.arc(field.w/2, field.h/2, 120, 0, Math.PI*2);
    ctx.stroke();

    // goals
    const y1 = field.goalY1;
    const y2 = field.goalY2;

    ctx.lineWidth = 10;

    // left goal frame
    ctx.strokeStyle = 'rgba(77,163,255,0.9)';
    ctx.beginPath();
    ctx.moveTo(0, y1);
    ctx.lineTo(0, y2);
    ctx.stroke();

    // right goal frame
    ctx.strokeStyle = 'rgba(255,77,77,0.9)';
    ctx.beginPath();
    ctx.moveTo(field.w, y1);
    ctx.lineTo(field.w, y2);
    ctx.stroke();

    ctx.restore();
  }

  function drawCar(p, tr){
    const { scale, offsetX, offsetY } = tr;
    const x = offsetX + p.x*scale;
    const y = offsetY + p.y*scale;

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(p.angle);

    const w = 58*scale;
    const h = 36*scale;

    ctx.fillStyle = (p.team === 'red') ? 'rgba(255,77,77,0.95)' : 'rgba(77,163,255,0.95)';
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 2;

    roundRect(ctx, -w/2, -h/2, w, h, 10*scale);
    ctx.fill();
    ctx.stroke();

    // nose
    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    roundRect(ctx, w*0.08, -h*0.18, w*0.25, h*0.36, 6*scale);
    ctx.fill();

    ctx.restore();
  }

  function roundRect(ctx, x, y, w, h, r){
    const rr = Math.min(r, w/2, h/2);
    ctx.beginPath();
    ctx.moveTo(x+rr, y);
    ctx.arcTo(x+w, y, x+w, y+h, rr);
    ctx.arcTo(x+w, y+h, x, y+h, rr);
    ctx.arcTo(x, y+h, x, y, rr);
    ctx.arcTo(x, y, x+w, y, rr);
    ctx.closePath();
  }

  function drawBall(b, tr){
    const { scale, offsetX, offsetY } = tr;
    const x = offsetX + b.x*scale;
    const y = offsetY + b.y*scale;

    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 18*scale, 0, Math.PI*2);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function render(){
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    const tr = worldToScreenTransform();
    drawField(tr);

    const state = getInterpolatedState();
    if (!state){
      // show hints
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.font = '18px Arial';
      ctx.fillText('Set server URL and choose a mode to start.', 22, 28);
      requestAnimationFrame(render);
      return;
    }

    drawBall(state.ball, tr);
    for (const p of state.players) drawCar(p, tr);

    requestAnimationFrame(render);
  }

  render();
})();
