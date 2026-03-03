const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*', methods: ['GET','POST'] }
});

// Serve the client for local testing
app.use(express.static('public'));
app.get('/health', (req,res)=>res.json({ok:true}));

const PORT = process.env.PORT || 3000;

// --- Game constants
const FIELD_W = 1600;
const FIELD_H = 900;
const GOAL_W = 240; // opening height
const GOAL_Y1 = (FIELD_H - GOAL_W)/2;
const GOAL_Y2 = (FIELD_H + GOAL_W)/2;

const CAR_R = 26;
const BALL_R = 18;

const TICK_HZ = 60;
const SNAPSHOT_HZ = 20;

const CAR_ACCEL = 900;        // px/s^2
const CAR_TURN_RATE = 3.2;    // rad/s at steer=1
const CAR_FRICTION = 2.2;     // 1/s
const CAR_MAX_SPEED = 520;    // px/s
const BOOST_ACCEL = 1400;
const BOOST_MAX_SPEED = 760;

const BALL_FRICTION = 0.35;   // 1/s
const BALL_RESTITUTION = 0.92;

const MATCH_TIME = 300; // 5 min

// --- Rooms
const rooms = new Map();

function rid() {
  return Math.random().toString(36).slice(2, 10);
}

function clamp(v, a, b){ return Math.max(a, Math.min(b, v)); }

function vecLen(x,y){ return Math.hypot(x,y); }
function norm(x,y){
  const l = Math.hypot(x,y) || 1;
  return [x/l, y/l];
}

function createRoom(mode) {
  const id = rid();
  const room = {
    id,
    mode, // 1,2,3
    capacity: mode*2,
    phase: 'waiting', // waiting|playing|ended
    overtime: false,
    winner: null,
    timeLeft: MATCH_TIME,
    score: { red: 0, blue: 0 },
    players: new Map(), // socketId -> player
    order: [],
    ball: { x: FIELD_W/2, y: FIELD_H/2, vx: 0, vy: 0 },
    lastSnapshotAt: 0,
    lastTickAt: Date.now(),
    tick: 0,
  };
  rooms.set(id, room);
  return room;
}

function findOrCreateRoom(mode) {
  for (const room of rooms.values()) {
    if (room.mode === mode && room.phase !== 'ended' && room.players.size < room.capacity) return room;
  }
  return createRoom(mode);
}

function teamForIndex(i){
  // alternate assignment: 0 red,1 blue,2 red...
  return (i % 2 === 0) ? 'red' : 'blue';
}

function kickoffPositions(room){
  const reds = [];
  const blues = [];
  for (let i=0;i<room.order.length;i++){
    const id = room.order[i];
    const p = room.players.get(id);
    if (!p) continue;
    if (p.team==='red') reds.push(p);
    else blues.push(p);
  }

  function placeSide(list, side){
    const n = list.length;
    for (let i=0;i<n;i++){
      const p = list[i];
      const y = FIELD_H*(0.25 + (i+1)/(n+1)*0.5);
      const x = side==='left' ? FIELD_W*0.25 : FIELD_W*0.75;
      p.x = x;
      p.y = y;
      p.vx = 0;
      p.vy = 0;
      p.angle = side==='left' ? 0 : Math.PI;
    }
  }

  placeSide(reds, 'left');
  placeSide(blues, 'right');

  room.ball.x = FIELD_W/2;
  room.ball.y = FIELD_H/2;
  room.ball.vx = 0;
  room.ball.vy = 0;
}

function startMatch(room){
  room.phase = 'playing';
  room.overtime = false;
  room.winner = null;
  room.timeLeft = MATCH_TIME;
  room.score.red = 0;
  room.score.blue = 0;
  kickoffPositions(room);
}

function endMatch(room, winner){
  room.phase = 'ended';
  room.winner = winner; // 'red'|'blue'|'draw'
}

// --- Collision helpers
function resolveCircleCollision(a, ar, b, br, restitution=0.9){
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx,dy) || 0.0001;
  const minDist = ar + br;
  if (dist >= minDist) return false;

  const nx = dx / dist;
  const ny = dy / dist;
  const overlap = (minDist - dist);

  // push apart equally
  a.x -= nx * overlap * 0.5;
  a.y -= ny * overlap * 0.5;
  b.x += nx * overlap * 0.5;
  b.y += ny * overlap * 0.5;

  // relative velocity
  const rvx = (b.vx||0) - (a.vx||0);
  const rvy = (b.vy||0) - (a.vy||0);
  const velAlongNormal = rvx*nx + rvy*ny;
  if (velAlongNormal > 0) return true;

  const j = -(1 + restitution) * velAlongNormal;

  // masses: car heavier than ball
  const am = a.mass || 3.0;
  const bm = b.mass || 1.0;
  const invMassSum = (1/am) + (1/bm);
  const impulse = j / invMassSum;

  const ix = impulse * nx;
  const iy = impulse * ny;
  a.vx = (a.vx||0) - ix / am;
  a.vy = (a.vy||0) - iy / am;
  b.vx = (b.vx||0) + ix / bm;
  b.vy = (b.vy||0) + iy / bm;

  return true;
}

function bounceOffWallsCircle(obj, r, restitution=0.9){
  // Top/bottom always solid
  if (obj.y - r < 0){ obj.y = r; obj.vy = Math.abs(obj.vy) * restitution; }
  if (obj.y + r > FIELD_H){ obj.y = FIELD_H - r; obj.vy = -Math.abs(obj.vy) * restitution; }

  // Left and right are solid except goal opening
  const inGoalY = (obj.y > GOAL_Y1 && obj.y < GOAL_Y2);

  if (!inGoalY){
    if (obj.x - r < 0){ obj.x = r; obj.vx = Math.abs(obj.vx) * restitution; }
    if (obj.x + r > FIELD_W){ obj.x = FIELD_W - r; obj.vx = -Math.abs(obj.vx) * restitution; }
  } else {
    // In goal opening: allow passage
    // But keep cars from leaving the field completely (soft clamp later)
  }
}

function clampCarInsideField(car){
  // Cars should stay inside (no entering goal mouth to avoid weirdness)
  // Allow slight entry into goal opening but not out of bounds
  car.x = clamp(car.x, CAR_R, FIELD_W - CAR_R);
  car.y = clamp(car.y, CAR_R, FIELD_H - CAR_R);
}

function checkGoal(room){
  const b = room.ball;
  const inGoalY = (b.y > GOAL_Y1 && b.y < GOAL_Y2);
  if (!inGoalY) return null;

  if (b.x + BALL_R < 0){
    // ball exited left side -> goal for BLUE (red defended left)
    return 'blue';
  }
  if (b.x - BALL_R > FIELD_W){
    // ball exited right side -> goal for RED
    return 'red';
  }
  return null;
}

// --- Game loop
function stepRoom(room, dt){
  if (room.phase !== 'playing') return;

  // clock
  room.timeLeft -= dt;

  if (room.timeLeft <= 0 && !room.overtime){
    // end of regulation
    if (room.score.red === room.score.blue){
      room.overtime = true;
      room.timeLeft = 0;
    } else {
      endMatch(room, room.score.red > room.score.blue ? 'red' : 'blue');
      return;
    }
  }

  // update cars
  for (const id of room.order){
    const p = room.players.get(id);
    if (!p) continue;

    const input = p.input;
    const throttle = clamp(input.throttle || 0, -1, 1);
    const steer = clamp(input.steer || 0, -1, 1);
    const boosting = !!input.boost;

    // rotate
    p.angle += steer * CAR_TURN_RATE * dt;

    // forward vector
    const fx = Math.cos(p.angle);
    const fy = Math.sin(p.angle);

    // accel
    const accel = boosting ? BOOST_ACCEL : CAR_ACCEL;
    p.vx += fx * throttle * accel * dt;
    p.vy += fy * throttle * accel * dt;

    // friction
    p.vx *= Math.max(0, 1 - CAR_FRICTION * dt);
    p.vy *= Math.max(0, 1 - CAR_FRICTION * dt);

    // speed cap
    const maxSpd = boosting ? BOOST_MAX_SPEED : CAR_MAX_SPEED;
    const spd = Math.hypot(p.vx, p.vy);
    if (spd > maxSpd){
      const k = maxSpd / spd;
      p.vx *= k;
      p.vy *= k;
    }

    // integrate
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    clampCarInsideField(p);
  }

  // update ball
  const b = room.ball;
  b.vx *= Math.max(0, 1 - BALL_FRICTION * dt);
  b.vy *= Math.max(0, 1 - BALL_FRICTION * dt);
  b.x += b.vx * dt;
  b.y += b.vy * dt;

  // collisions: car-ball
  for (const id of room.order){
    const p = room.players.get(id);
    if (!p) continue;
    resolveCircleCollision(p, CAR_R, b, BALL_R, 0.85);
  }

  // collisions: car-car
  for (let i=0;i<room.order.length;i++){
    const a = room.players.get(room.order[i]);
    if (!a) continue;
    for (let j=i+1;j<room.order.length;j++){
      const c = room.players.get(room.order[j]);
      if (!c) continue;
      resolveCircleCollision(a, CAR_R, c, CAR_R, 0.2);
    }
  }

  // wall bounce for ball
  bounceOffWallsCircle(b, BALL_R, BALL_RESTITUTION);

  // goal check
  const goal = checkGoal(room);
  if (goal){
    if (room.overtime){
      // sudden death
      room.score[goal] += 1;
      endMatch(room, goal);
      return;
    } else {
      room.score[goal] += 1;
      kickoffPositions(room);
    }
  }

  room.tick++;
}

function roomSnapshot(room){
  return {
    id: room.id,
    mode: room.mode,
    phase: room.phase,
    overtime: room.overtime,
    winner: room.winner,
    timeLeft: Math.max(0, room.timeLeft),
    score: room.score,
    tick: room.tick,
    field: { w: FIELD_W, h: FIELD_H, goalY1: GOAL_Y1, goalY2: GOAL_Y2 },
    ball: { x: room.ball.x, y: room.ball.y, vx: room.ball.vx, vy: room.ball.vy },
    players: room.order.map(id => {
      const p = room.players.get(id);
      if (!p) return null;
      return { id, team: p.team, x: p.x, y: p.y, vx: p.vx, vy: p.vy, angle: p.angle };
    }).filter(Boolean)
  };
}

// Global tick loop
setInterval(() => {
  const now = Date.now();
  const dt = 1 / TICK_HZ;
  for (const room of rooms.values()){
    // cleanup empty rooms
    if (room.players.size === 0){
      rooms.delete(room.id);
      continue;
    }
    stepRoom(room, dt);
  }
}, 1000 / TICK_HZ);

// Snapshot loop
setInterval(() => {
  for (const room of rooms.values()){
    if (room.players.size === 0) continue;
    const snap = roomSnapshot(room);
    io.to(room.id).emit('state', snap);
  }
}, 1000 / SNAPSHOT_HZ);

io.on('connection', (socket) => {
  let currentRoom = null;

  socket.on('join', (mode) => {
    mode = Number(mode);
    if (![1,2,3].includes(mode)) mode = 1;

    const room = findOrCreateRoom(mode);
    currentRoom = room;

    socket.join(room.id);

    // assign index
    const index = room.order.length;
    const team = teamForIndex(index);

    const player = {
      id: socket.id,
      team,
      x: FIELD_W/2,
      y: FIELD_H/2,
      vx: 0,
      vy: 0,
      angle: team==='red' ? 0 : Math.PI,
      mass: 3.0,
      input: { throttle: 0, steer: 0, boost: false },
      lastInputAt: 0,
    };

    room.players.set(socket.id, player);
    room.order.push(socket.id);

    // if room is full and waiting, start
    if (room.phase === 'waiting' && room.players.size === room.capacity){
      startMatch(room);
    }

    socket.emit('joined', {
      roomId: room.id,
      mode: room.mode,
      team,
      playerId: socket.id,
      capacity: room.capacity
    });

    io.to(room.id).emit('roster', {
      count: room.players.size,
      capacity: room.capacity,
      phase: room.phase
    });
  });

  socket.on('input', (payload) => {
    if (!currentRoom) return;
    const p = currentRoom.players.get(socket.id);
    if (!p) return;

    const now = Date.now();
    // basic rate limit
    if (now - p.lastInputAt < 10) return; // max ~100Hz
    p.lastInputAt = now;

    const throttle = clamp(Number(payload.throttle || 0), -1, 1);
    const steer = clamp(Number(payload.steer || 0), -1, 1);
    const boost = !!payload.boost;

    p.input.throttle = throttle;
    p.input.steer = steer;
    p.input.boost = boost;
  });

  socket.on('leave', () => {
    socket.disconnect(true);
  });

  socket.on('disconnect', () => {
    if (!currentRoom) return;
    const room = currentRoom;
    room.players.delete(socket.id);
    room.order = room.order.filter(x => x !== socket.id);

    // If match in progress and someone leaves, keep match going.
    // If room becomes empty, cleanup handled by loop.
    io.to(room.id).emit('roster', {
      count: room.players.size,
      capacity: room.capacity,
      phase: room.phase
    });

    if (room.phase === 'playing' && room.players.size < 2){
      // not enough players to continue
      endMatch(room, 'draw');
    }
  });
});

server.listen(PORT, () => console.log('Server listening on ' + PORT));
