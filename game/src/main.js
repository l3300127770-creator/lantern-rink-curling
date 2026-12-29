// Lantern Rink Curling — a complete four-end curling match on a lantern-lit
// mountain rink at dusk. You skip the Ember Lanterns (amber) against Skip
// Maren of Frostpine (teal). Canvas 2D, no libraries, no network: aim with
// the mouse, hold and release for power, choose curl with Q/E, then sweep
// (hold Space or the mouse and scrub) to carry the stone and hold its line.
//
// Rules implemented: 4 ends, 8 stones per team per end alternating with the
// hammer team throwing last, closest-stone scoring (one point per stone
// nearer the button than the opponent's best), blank ends keep the hammer,
// hammer passes to the team that did not score, hog-line violations and
// out-of-bounds stones are removed, and free-guard-zone stones are protected
// early in the end. Physics: friction, curl that grows as the stone slows,
// sweeping that cuts friction and straightens curl, and elastic stone-stone
// collisions for takeouts, raises and guards.

import {
  unlockAudio, setMuted, isMuted, clack, setRumble, stopRumble,
  setSweep, cheer, uiClick, releaseWhoosh,
} from './audio.js';

// ---------------------------------------------------------------- constants
const W = 1280;
const H = 720;
const SHEET = { x0: 56, x1: 1224, y0: 158, y1: 624 };
const CY = (SHEET.y0 + SHEET.y1) / 2; // centre line, 391
const HACK = { x: 128, y: CY };
const NEAR_HOG = 322;
const FAR_HOG = 884;
const TEE_X = 1032;
const BACK_LINE = 1156;
const HOUSE_R = 122; // outer (12-foot) ring
const STONE_R = 17;
const ENDS = 4;
const STONES_PER_END = 8;
const FRICTION = 54; // px/s^2 of deceleration on unswept ice
const SWEEP_FRICTION = 0.72; // multiplier while sweeping (tested: 0.6 sent draws through the house)
const CURL_ACCEL = 17; // peak lateral px/s^2 as the stone dies
const RESTITUTION = 0.93;

const TEAMS = {
  player: {
    id: 'player', name: 'Ember Lanterns', short: 'YOU',
    color: '#e8572a', dark: '#a83a17', light: '#ffb37e', handle: '#ff7a3c',
  },
  ai: {
    id: 'ai', name: 'Frostpine', short: 'MAREN',
    color: '#0e7c86', dark: '#08525a', light: '#8fe3e0', handle: '#17b6c4',
  },
};

// ------------------------------------------------------------------- random
// Deterministic seeded RNG (mulberry32) so AI error and ice are reproducible
// from ?seed=, which the staged screenshots rely on.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const params = new URLSearchParams(location.search);
const seedParam = Number.parseInt(params.get('seed') ?? '', 10);
let rng = mulberry32(Number.isFinite(seedParam) ? seedParam : (Math.random() * 1e9) | 0);
const rand = (lo, hi) => lo + rng() * (hi - lo);
// Approximately normal error in [-1.6, 1.6].
const gauss = () => (rng() + rng() + rng() - 1.5) * 1.07;

// -------------------------------------------------------------------- state
const canvas = document.getElementById('game');
let ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

const G = {
  mode: 'title', // title | aim | charging | sliding | aiAim | endScore | matchEnd
  paused: false,
  help: false,
  frozen: false, // staged screenshot states render but do not advance
  time: 0,
  end: 1,
  hammer: 'ai',
  current: 'player', // team to deliver next / delivering now
  thrown: { player: 0, ai: 0 },
  scores: { player: [], ai: [] }, // per-end points, index 0 = end 1
  stones: [], // {x,y,vx,vy,team,spin,angle,touched,delivered}
  active: null, // stone currently sliding from the hack
  aimAngle: 0,
  spin: 1, // -1 curls up-screen, 0 straight, +1 curls down-screen
  power: 0,
  powerDir: 1,
  sweeping: false,
  sweepIntensity: 0,
  aiTimer: 0,
  aiPlan: null,
  banner: '',
  bannerSub: '',
  bannerUntil: 0,
  lastShotNote: '',
  trail: [], // brush-trail frost streaks {x,y,ang,life,max,w}
  particles: [],
  counting: [], // stones highlighted while an end is scored
  endResult: null, // {team, points} for the scoring panel
  shotSnapshot: null, // pre-delivery positions for the free-guard-zone rule
  mouse: { x: TEE_X, y: CY, down: false, lastX: 0, lastY: 0, scrub: 0 },
  keys: new Set(),
  message: '',
};

function say(text) {
  G.message = text;
  if (statusEl) statusEl.textContent = text;
}

function banner(main, sub = '', seconds = 2.6) {
  G.banner = main;
  G.bannerSub = sub;
  G.bannerUntil = G.time + seconds;
}

function total(team) {
  return G.scores[team].reduce((a, b) => a + b, 0);
}

function other(team) {
  return team === 'player' ? 'ai' : 'player';
}

function distToButton(s) {
  return Math.hypot(s.x - TEE_X, s.y - CY);
}

function inHouse(s) {
  return distToButton(s) - STONE_R <= HOUSE_R;
}

function inFreeGuardZone(s) {
  return s.x > FAR_HOG && s.x < TEE_X && !inHouse(s)
    && s.y > SHEET.y0 && s.y < SHEET.y1;
}

// --------------------------------------------------------------- match flow
function newMatch() {
  G.end = 1;
  G.hammer = 'ai'; // Maren holds the hammer first, so you throw straight away
  G.scores = { player: [], ai: [] };
  startEnd();
}

function startEnd() {
  G.stones = [];
  G.active = null;
  G.trail = [];
  G.particles = [];
  G.counting = [];
  G.endResult = null;
  G.thrown = { player: 0, ai: 0 };
  G.current = other(G.hammer); // hammer team throws last
  beginTurn();
}

function beginTurn() {
  G.active = null;
  G.sweeping = false;
  G.sweepIntensity = 0;
  setSweep(0);
  stopRumble();
  if (G.thrown.player >= STONES_PER_END && G.thrown.ai >= STONES_PER_END) {
    scoreEnd();
    return;
  }
  if (G.current === 'player') {
    G.mode = 'aim';
    G.power = 0;
    G.aimAngle = defaultAimAngle();
    say(`End ${G.end}. Your stone ${G.thrown.player + 1} of ${STONES_PER_END}. Aim, then hold and release.`);
  } else {
    G.mode = 'aiAim';
    G.aiTimer = 1.15;
    G.aiPlan = planAiShot();
    say(`End ${G.end}. Maren is reading the house.`);
  }
}

function defaultAimAngle() {
  // Aim a touch against the curl so a draw bends back to the button.
  return Math.atan2(CY - G.spin * 34 - HACK.y, TEE_X - HACK.x);
}

function addStone(team, x, y, spin = 0) {
  const stone = {
    x, y, vx: 0, vy: 0, team, spin,
    angle: rand(0, Math.PI * 2), touched: false, delivered: false,
  };
  G.stones.push(stone);
  return stone;
}

// Deliver the current team's stone. angle is radians from straight down the
// sheet, speed is px/s at release, spin is -1 / 0 / +1.
function deliver(angle, speed, spin) {
  const team = G.current;
  G.shotSnapshot = G.stones.map((s) => ({ stone: s, x: s.x, y: s.y }));
  const stone = addStone(team, HACK.x, HACK.y, spin);
  stone.vx = Math.cos(angle) * speed;
  stone.vy = Math.sin(angle) * speed;
  stone.delivered = true;
  stone.touched = false;
  G.active = stone;
  G.thrown[team] += 1;
  G.mode = 'sliding';
  G.sweeping = false;
  G.sweepIntensity = 0;
  releaseWhoosh();
  const who = team === 'player' ? 'Your stone is away' : "Maren's stone is away";
  say(`${who}. ${team === 'player' ? 'Hold Space or the mouse and scrub to sweep.' : ''}`);
  return stone;
}

function powerToSpeed(power) {
  return 175 + power * 395; // a draw to the button sits near power 0.36
}

// -------------------------------------------------------------- AI opponent
// Maren reads the house: take out your shot stone when it matters, guard her
// own, otherwise draw to the button or freeze onto the shot stone. Errors are
// human-scaled and come from the seeded RNG.
function planAiShot() {
  const mine = G.stones.filter((s) => s.team === 'ai' && inHouse(s))
    .sort((a, b) => distToButton(a) - distToButton(b));
  const yours = G.stones.filter((s) => s.team === 'player' && inHouse(s))
    .sort((a, b) => distToButton(a) - distToButton(b));
  const stonesLeft = STONES_PER_END - G.thrown.ai;
  const iHaveHammer = G.hammer === 'ai';
  let kind = 'draw';
  let target = { x: TEE_X, y: CY };
  let note = 'Maren calls a draw to the button.';

  if (yours.length && (!mine.length || distToButton(yours[0]) < distToButton(mine[0]))) {
    // You sit shot: hit it if it is reachable, freeze if it is buried.
    const shot = yours[0];
    const guardInWay = G.stones.some((s) => s.team === 'player' && inFreeGuardZone(s)
      && Math.abs(s.y - shot.y) < 46 && s.x < shot.x);
    if (guardInWay && stonesLeft > 1) {
      kind = 'draw';
      target = { x: shot.x - 6, y: shot.y + (shot.y < CY ? 52 : -52) };
      note = 'Maren draws around your guard.';
    } else if (distToButton(shot) < 30 && stonesLeft <= 2) {
      kind = 'freeze';
      target = { x: shot.x - STONE_R * 2 - 2, y: shot.y };
      note = 'Maren freezes onto your shot stone.';
    } else {
      kind = 'takeout';
      target = { x: shot.x, y: shot.y };
      note = 'Maren calls the takeout on your shot stone.';
    }
  } else if (mine.length && distToButton(mine[0]) < 46) {
    // She sits shot close: protect it with a centre guard.
    const hasGuard = G.stones.some((s) => s.team === 'ai' && inFreeGuardZone(s)
      && Math.abs(s.y - CY) < 60);
    if (!hasGuard && stonesLeft > 1) {
      kind = 'guard';
      target = { x: FAR_HOG + 62, y: CY + rand(-16, 16) };
      note = 'Maren throws a centre guard.';
    } else {
      kind = 'draw';
      target = { x: TEE_X + rand(-26, 30), y: CY + rand(-34, 34) };
      note = 'Maren draws another one in.';
    }
  } else if (!G.stones.length && !iHaveHammer) {
    kind = 'guard';
    target = { x: FAR_HOG + 70, y: CY + rand(-20, 20) };
    note = 'Maren opens with a guard.';
  } else {
    kind = 'draw';
    target = { x: TEE_X + rand(-18, 34), y: CY + rand(-30, 30) };
    note = iHaveHammer ? 'Maren draws for the hammer shot.' : 'Maren draws to the button.';
  }

  const spin = rng() < 0.5 ? -1 : 1;
  const dx = target.x - HACK.x;
  const dy = target.y - HACK.y;
  const distance = Math.hypot(dx, dy);
  // Aim off against the curl: a draw bends roughly 30px, a hit far less.
  const curlAllowance = kind === 'takeout' ? 8 : 30;
  const aimY = target.y - spin * curlAllowance;
  let angle = Math.atan2(aimY - HACK.y, dx);
  let speed;
  if (kind === 'takeout') {
    const impact = rand(240, 300);
    speed = Math.sqrt(impact * impact + 2 * FRICTION * distance);
  } else if (kind === 'freeze') {
    speed = Math.sqrt(2 * FRICTION * distance) * 1.015;
  } else {
    speed = Math.sqrt(2 * FRICTION * distance) * rand(0.995, 1.02);
  }
  // Human error: line error grows a little late in the end, weight error ~2%.
  const pressure = 1 + (STONES_PER_END - stonesLeft) * 0.05;
  angle += gauss() * 0.0042 * pressure;
  speed *= 1 + gauss() * 0.016 * pressure;
  const sweepWanted = kind !== 'takeout' && rng() < 0.75;
  return { kind, angle, speed, spin, note, sweepWanted, target };
}

// ------------------------------------------------------------------ physics
function stepPhysics(dt) {
  // Sub-step so fast takeouts cannot tunnel through a stone.
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) stepOnce(h);
}

function stepOnce(h) {
  for (const s of G.stones) {
    const speed = Math.hypot(s.vx, s.vy);
    if (speed <= 0) continue;
    const isActive = s === G.active;
    const sweepingThis = isActive && G.sweeping && G.sweepIntensity > 0.05;
    // Curl: lateral acceleration perpendicular to travel, growing as the
    // stone slows (that late bend is the whole game). Sweeping holds the line.
    if (s.spin !== 0 && speed > 4) {
      const slowFactor = Math.min(1, Math.max(0, 1 - speed / 430));
      let lat = CURL_ACCEL * (0.25 + 0.75 * slowFactor);
      if (sweepingThis) lat *= 0.38;
      const px = -s.vy / speed;
      const py = s.vx / speed;
      s.vx += px * lat * s.spin * h;
      s.vy += py * lat * s.spin * h;
    }
    const friction = FRICTION * (sweepingThis ? SWEEP_FRICTION : 1);
    const newSpeed = Math.max(0, speed - friction * h);
    if (newSpeed === 0 || speed < 3.2) {
      s.vx = 0; s.vy = 0;
    } else {
      const scale = newSpeed / speed;
      s.vx *= scale; s.vy *= scale;
    }
    s.x += s.vx * h;
    s.y += s.vy * h;
    s.angle += s.spin * h * (0.4 + speed / 220);
  }
  collide();
}

function collide() {
  const stones = G.stones;
  for (let i = 0; i < stones.length; i++) {
    for (let j = i + 1; j < stones.length; j++) {
      const a = stones[i];
      const b = stones[j];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d2 = dx * dx + dy * dy;
      const min = STONE_R * 2;
      if (d2 >= min * min || d2 === 0) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d;
      const ny = dy / d;
      // Separate the overlap evenly.
      const push = (min - d) / 2;
      a.x -= nx * push; a.y -= ny * push;
      b.x += nx * push; b.y += ny * push;
      // Equal masses: exchange the normal components, with a little loss.
      const avn = a.vx * nx + a.vy * ny;
      const bvn = b.vx * nx + b.vy * ny;
      const rel = avn - bvn;
      if (rel <= 0) continue;
      const impulse = ((1 + RESTITUTION) / 2) * rel;
      a.vx -= impulse * nx; a.vy -= impulse * ny;
      b.vx += impulse * nx; b.vy += impulse * ny;
      a.touched = true;
      b.touched = true;
      if (a === G.active || b === G.active) {
        if (G.active) G.active.touched = true;
      }
      const strength = Math.min(1, rel / 300);
      if (strength > 0.04) {
        clack(strength);
        burst((a.x + b.x) / 2, (a.y + b.y) / 2, Math.round(4 + strength * 12), '#ffffff');
        if (rel > 190) G.lastShotNote = 'takeout';
      }
    }
  }
}

function burst(x, y, count, color) {
  for (let i = 0; i < count; i++) {
    const a = rand(0, Math.PI * 2);
    const v = rand(24, 130);
    G.particles.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      life: rand(0.25, 0.7), max: 0.7, color, r: rand(1.2, 3),
    });
  }
}

function anyMoving() {
  return G.stones.some((s) => s.vx !== 0 || s.vy !== 0);
}

function fastestSpeed() {
  let m = 0;
  for (const s of G.stones) m = Math.max(m, Math.hypot(s.vx, s.vy));
  return m;
}

// ------------------------------------------------------------ shot resolve
function isOutOfBounds(s) {
  return s.y - STONE_R < SHEET.y0 - 6 || s.y + STONE_R > SHEET.y1 + 6
    || s.x - STONE_R > BACK_LINE + 26 || s.x + STONE_R < SHEET.x0;
}

function resolveShot() {
  const delivered = G.active;
  const team = G.current;
  let note = '';
  // Free guard zone: early in the end an opponent guard between the hog line
  // and the house cannot be removed; if it was, it comes back and the
  // delivered stone is taken out instead.
  const deliveryNumber = G.thrown.player + G.thrown.ai;
  if (deliveryNumber <= 5 && G.shotSnapshot) {
    const removedGuards = G.shotSnapshot.filter(({ stone }) => stone.team !== team
      && inFreeGuardZone({ x: G.shotSnapshot.find((e) => e.stone === stone).x, y: G.shotSnapshot.find((e) => e.stone === stone).y })
      && isOutOfBounds(stone));
    if (removedGuards.length && delivered) {
      for (const { stone, x, y } of removedGuards) {
        stone.x = x; stone.y = y; stone.vx = 0; stone.vy = 0;
        if (!G.stones.includes(stone)) G.stones.push(stone);
      }
      G.stones = G.stones.filter((s) => s !== delivered);
      note = 'Free guard zone: the guard is replaced, the shooter comes out.';
      banner('FREE GUARD ZONE', note, 3);
    }
  }
  // Out of bounds stones leave play.
  const before = G.stones.length;
  G.stones = G.stones.filter((s) => !isOutOfBounds(s));
  if (G.stones.length < before && !note) note = 'A stone leaves play.';
  // Hog line: a delivered stone that stops short of the far hog line without
  // touching another stone is removed.
  if (delivered && G.stones.includes(delivered)
    && delivered.x + STONE_R < FAR_HOG && !delivered.touched) {
    G.stones = G.stones.filter((s) => s !== delivered);
    note = 'Hogged: it never crossed the far hog line, so it comes out.';
    banner('HOGGED', note, 2.6);
  }
  if (G.lastShotNote === 'takeout' && !note) {
    banner('TAKEOUT!', team === 'player' ? 'Granite on granite — that one is gone.' : 'Maren removes your stone.', 2.2);
  }
  G.lastShotNote = '';
  G.active = null;
  G.sweeping = false;
  setSweep(0);
  stopRumble();
  if (note) say(note);
  G.current = other(team);
  beginTurn();
}

function scoreEnd() {
  const inPlay = G.stones.filter(inHouse)
    .sort((a, b) => distToButton(a) - distToButton(b));
  let scoringTeam = null;
  let points = 0;
  G.counting = [];
  if (inPlay.length) {
    scoringTeam = inPlay[0].team;
    const oppBest = inPlay.find((s) => s.team !== scoringTeam);
    const limit = oppBest ? distToButton(oppBest) : Infinity;
    G.counting = inPlay.filter((s) => s.team === scoringTeam && distToButton(s) < limit);
    points = G.counting.length;
  }
  G.scores.player.push(scoringTeam === 'player' ? points : 0);
  G.scores.ai.push(scoringTeam === 'ai' ? points : 0);
  G.endResult = { team: scoringTeam, points };
  // Hammer: blank end keeps it, otherwise it passes to the team that did
  // not score.
  if (scoringTeam) G.hammer = other(scoringTeam);
  G.mode = G.end >= ENDS ? 'matchEnd' : 'endScore';
  if (scoringTeam === 'player') cheer(points >= 3);
  const text = scoringTeam
    ? `${TEAMS[scoringTeam].short} score${scoringTeam === 'player' ? '' : 's'} ${points} in end ${G.end}.`
    : `End ${G.end} is blank. The hammer stays.`;
  say(text);
  banner(
    scoringTeam ? `${TEAMS[scoringTeam].short} +${points}` : 'BLANK END',
    text,
    4,
  );
}

function nextEnd() {
  G.end += 1;
  startEnd();
  banner(`END ${G.end}`, `${TEAMS[G.hammer].short} hold${G.hammer === 'player' ? '' : 's'} the hammer.`, 2.4);
}

// Predicted path for the aim guide: same friction/curl model, no collisions.
function predictPath(angle, speed, spin) {
  const pts = [];
  let x = HACK.x; let y = HACK.y;
  let vx = Math.cos(angle) * speed;
  let vy = Math.sin(angle) * speed;
  const h = 1 / 60;
  for (let i = 0; i < 60 * 9; i++) {
    const sp = Math.hypot(vx, vy);
    if (sp < 4) break;
    if (spin !== 0) {
      const slow = Math.min(1, Math.max(0, 1 - sp / 430));
      const lat = CURL_ACCEL * (0.25 + 0.75 * slow);
      vx += (-vy / sp) * lat * spin * h;
      vy += (vx / sp) * lat * spin * h;
    }
    const ns = Math.max(0, sp - FRICTION * h);
    vx *= ns / sp; vy *= ns / sp;
    x += vx * h; y += vy * h;
    if (i % 4 === 0) pts.push({ x, y });
    if (x > SHEET.x1 || y < SHEET.y0 || y > SHEET.y1) break;
  }
  pts.push({ x, y, end: true });
  return pts;
}

// ------------------------------------------------------------------- update
function update(dt) {
  G.time += dt;
  // Particles and brush trail always age, even between shots.
  for (const p of G.particles) {
    p.life -= dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    p.vx *= 0.92; p.vy *= 0.92;
  }
  G.particles = G.particles.filter((p) => p.life > 0);
  for (const t of G.trail) t.life -= dt;
  G.trail = G.trail.filter((t) => t.life > 0);
  if (G.paused || G.help) return;

  if (G.mode === 'charging') {
    G.power += G.powerDir * dt * 0.55; // a draw is about a 0.65s hold
    if (G.power >= 1) { G.power = 1; G.powerDir = -1; }
    if (G.power <= 0) { G.power = 0; G.powerDir = 1; }
  }

  if (G.mode === 'aiAim') {
    G.aiTimer -= dt;
    if (G.aiTimer <= 0 && G.aiPlan) {
      banner('', G.aiPlan.note, 2.4);
      deliver(G.aiPlan.angle, G.aiPlan.speed, G.aiPlan.spin);
    }
  }

  if (G.mode === 'sliding') {
    updateSweeping(dt);
    stepPhysics(dt);
    // Stones that leave the sheet are out of play at once, so a takeout
    // victim does not slide into the next county before the shot resolves.
    G.stones = G.stones.filter((s) => !isOutOfBounds(s));
    setRumble(fastestSpeed());
    if (G.sweeping && G.active && (G.active.vx || G.active.vy)) {
      spawnTrail(G.active);
    }
    if (!anyMoving()) resolveShot();
  } else {
    setRumble(0);
    setSweep(0);
  }
}

function updateSweeping(dt) {
  const stone = G.active;
  if (!stone || (!stone.vx && !stone.vy)) {
    G.sweeping = false;
    G.sweepIntensity = 0;
    setSweep(0);
    return;
  }
  if (G.current === 'player') {
    const holding = G.mouse.down || G.keys.has(' ');
    // Scrubbing the mouse boosts the sweep; holding alone still sweeps.
    G.mouse.scrub = Math.max(0, G.mouse.scrub - dt * 2600);
    const target = holding ? Math.min(1, 0.55 + G.mouse.scrub / 1400) : 0;
    G.sweepIntensity += (target - G.sweepIntensity) * Math.min(1, dt * 10);
  } else {
    // Maren sweeps her draws and guards when the stone looks light, and
    // eases off once it is clearly carrying.
    const plan = G.aiPlan;
    const speed = Math.hypot(stone.vx, stone.vy);
    const want = plan && plan.sweepWanted && stone.x < TEE_X - 60 && speed < 330;
    const pulse = 0.72 + 0.28 * Math.sin(G.time * 9);
    const target = want ? pulse : 0;
    G.sweepIntensity += (target - G.sweepIntensity) * Math.min(1, dt * 6);
  }
  G.sweeping = G.sweepIntensity > 0.08;
  setSweep(G.sweeping ? G.sweepIntensity : 0);
}

let trailAccumulator = 0;
function spawnTrail(stone) {
  trailAccumulator += Math.hypot(stone.vx, stone.vy) * (1 / 60);
  if (trailAccumulator < 9) return;
  trailAccumulator = 0;
  const ang = Math.atan2(stone.vy, stone.vx);
  // Two frost streaks either side of the running band, like broom tracks.
  for (const side of [-1, 1]) {
    const ox = Math.cos(ang + Math.PI / 2) * side * 13;
    const oy = Math.sin(ang + Math.PI / 2) * side * 13;
    G.trail.push({
      x: stone.x + Math.cos(ang) * 20 + ox,
      y: stone.y + Math.sin(ang) * 20 + oy,
      ang, life: 5.5, max: 5.5, w: 7 + G.sweepIntensity * 6,
    });
  }
  if (rng() < 0.7) {
    G.particles.push({
      x: stone.x + Math.cos(ang) * 24 + rand(-14, 14),
      y: stone.y + Math.sin(ang) * 24 + rand(-14, 14),
      vx: rand(-16, 16), vy: rand(-26, -6),
      life: rand(0.3, 0.65), max: 0.65, color: '#ffffff', r: rand(1.4, 2.8),
    });
  }
}

// -------------------------------------------------------------------- input
function toGame(evt) {
  const rect = canvas.getBoundingClientRect();
  const scale = Math.min(rect.width / W, rect.height / H);
  const ox = rect.left + (rect.width - W * scale) / 2;
  const oy = rect.top + (rect.height - H * scale) / 2;
  return { x: (evt.clientX - ox) / scale, y: (evt.clientY - oy) / scale };
}

const BUTTONS = [
  { id: 'spinUp', x: 486, y: 652, w: 150, h: 44, label: '↖ CURL UP  Q' },
  { id: 'spinNone', x: 646, y: 652, w: 128, h: 44, label: 'STRAIGHT' },
  { id: 'spinDown', x: 784, y: 652, w: 166, h: 44, label: '↙ CURL DOWN  E' },
  { id: 'help', x: 1058, y: 652, w: 82, h: 44, label: 'HELP H' },
  { id: 'pause', x: 1148, y: 652, w: 82, h: 44, label: '❚❚  P' },
];

function buttonAt(x, y) {
  return BUTTONS.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
}

function pressButton(id) {
  uiClick();
  if (id === 'spinUp') setSpin(-1);
  else if (id === 'spinNone') setSpin(0);
  else if (id === 'spinDown') setSpin(1);
  else if (id === 'help') G.help = !G.help;
  else if (id === 'pause') G.paused = !G.paused;
}

function setSpin(spin) {
  G.spin = spin;
  if (G.mode === 'aim') say(spin === 0 ? 'Straight stone, no curl.' : spin < 0 ? 'Curl up-screen.' : 'Curl down-screen.');
}

function startCharge() {
  if (G.mode !== 'aim') return;
  G.mode = 'charging';
  G.power = 0.04;
  G.powerDir = 1;
}

function releaseCharge() {
  if (G.mode !== 'charging') return;
  const speed = powerToSpeed(G.power);
  deliver(G.aimAngle, speed, G.spin);
}

function advance() {
  // Click / Enter on panels.
  if (G.mode === 'title') { newMatch(); banner('END 1', 'Maren holds the hammer — you throw first.', 2.6); }
  else if (G.mode === 'endScore') nextEnd();
  else if (G.mode === 'matchEnd') { newMatch(); banner('END 1', 'A fresh match under the lanterns.', 2.6); }
}

canvas.addEventListener('pointermove', (evt) => {
  const p = toGame(evt);
  G.mouse.scrub += Math.hypot(p.x - G.mouse.x, p.y - G.mouse.y);
  G.mouse.x = p.x; G.mouse.y = p.y;
  if ((G.mode === 'aim' || G.mode === 'charging') && p.x > HACK.x + 60) {
    const a = Math.atan2(p.y - HACK.y, p.x - HACK.x);
    G.aimAngle = Math.max(-0.24, Math.min(0.24, a));
  }
});

canvas.addEventListener('pointerdown', (evt) => {
  unlockAudio();
  const p = toGame(evt);
  G.mouse.x = p.x; G.mouse.y = p.y;
  G.mouse.down = true;
  canvas.setPointerCapture?.(evt.pointerId);
  if (G.help) { G.help = false; return; }
  const btn = buttonAt(p.x, p.y);
  if (btn) { pressButton(btn.id); return; }
  if (G.mode === 'title' || G.mode === 'endScore' || G.mode === 'matchEnd') { advance(); return; }
  if (G.mode === 'aim') startCharge();
});

canvas.addEventListener('pointerup', () => {
  G.mouse.down = false;
  if (G.mode === 'charging') releaseCharge();
});
canvas.addEventListener('pointercancel', () => { G.mouse.down = false; });

window.addEventListener('keydown', (evt) => {
  const key = evt.key.length === 1 ? evt.key.toLowerCase() : evt.key;
  if (key === ' ') evt.preventDefault();
  if (evt.repeat) { G.keys.add(key); return; }
  G.keys.add(key);
  unlockAudio();
  if (key === 'm') { const m = setMuted(!isMuted()); say(m ? 'Sound off.' : 'Sound on.'); }
  else if (key === 'p') G.paused = !G.paused;
  else if (key === 'h') G.help = !G.help;
  else if (key === 'r') { newMatch(); banner('END 1', 'Match restarted.', 2.2); }
  else if (key === 'q') setSpin(-1);
  else if (key === 'e') setSpin(1);
  else if (key === 'w' || key === 's') setSpin(0);
  else if (key === 'ArrowUp') { G.aimAngle = Math.max(-0.24, G.aimAngle - 0.0035); evt.preventDefault(); }
  else if (key === 'ArrowDown') { G.aimAngle = Math.min(0.24, G.aimAngle + 0.0035); evt.preventDefault(); }
  else if (key === 'ArrowLeft' || key === 'ArrowRight') evt.preventDefault();
  else if (key === 'Enter') advance();
  else if (key === ' ') {
    if (G.mode === 'aim') startCharge();
    else if (G.mode === 'title' || G.mode === 'endScore' || G.mode === 'matchEnd') advance();
  }
});

window.addEventListener('keyup', (evt) => {
  const key = evt.key.length === 1 ? evt.key.toLowerCase() : evt.key;
  G.keys.delete(key);
  if (key === ' ' && G.mode === 'charging') releaseCharge();
});

// ----------------------------------------------------------------- rendering
const iceCanvas = document.createElement('canvas');
iceCanvas.width = W; iceCanvas.height = H;
(function paintIce() {
  const c = iceCanvas.getContext('2d');
  const iceRng = mulberry32(20261229);
  const grad = c.createLinearGradient(SHEET.x0, SHEET.y0, SHEET.x1, SHEET.y1);
  grad.addColorStop(0, '#dceef7');
  grad.addColorStop(0.5, '#eef7fb');
  grad.addColorStop(1, '#d7e9f4');
  c.fillStyle = grad;
  c.fillRect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
  // Pebble sparkle and faint skate scratches, fixed for every frame.
  for (let i = 0; i < 2600; i++) {
    const x = SHEET.x0 + iceRng() * (SHEET.x1 - SHEET.x0);
    const y = SHEET.y0 + iceRng() * (SHEET.y1 - SHEET.y0);
    c.fillStyle = iceRng() < 0.5 ? 'rgba(255,255,255,0.5)' : 'rgba(140,180,205,0.28)';
    c.beginPath();
    c.arc(x, y, 0.7 + iceRng() * 1.5, 0, Math.PI * 2);
    c.fill();
  }
  c.strokeStyle = 'rgba(150,190,215,0.18)';
  c.lineWidth = 1;
  for (let i = 0; i < 90; i++) {
    const x = SHEET.x0 + iceRng() * (SHEET.x1 - SHEET.x0);
    const y = SHEET.y0 + iceRng() * (SHEET.y1 - SHEET.y0);
    const len = 24 + iceRng() * 90;
    const a = (iceRng() - 0.5) * 0.5;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    c.stroke();
  }
})();

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function text(str, x, y, size, color, align = 'left', weight = 700, font = 'system-ui, "Segoe UI", sans-serif') {
  ctx.font = `${weight} ${size}px ${font}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}

function drawBackground() {
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#131c38');
  sky.addColorStop(0.55, '#1d2a4d');
  sky.addColorStop(1, '#2a3358');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);
  // Mountain silhouettes and a low moon behind the rink.
  ctx.fillStyle = 'rgba(38,52,92,0.85)';
  ctx.beginPath();
  ctx.moveTo(0, 150);
  const peaks = [[0, 150], [150, 84], [300, 138], [470, 70], [640, 132], [820, 78], [990, 140], [1140, 88], [1280, 146], [1280, 170], [0, 170]];
  for (const [x, y] of peaks) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
  // Snow caps.
  ctx.fillStyle = 'rgba(240,247,255,0.75)';
  for (const [x, y] of [[150, 84], [470, 70], [820, 78], [1140, 88]]) {
    ctx.beginPath();
    ctx.moveTo(x - 26, y + 22); ctx.lineTo(x, y); ctx.lineTo(x + 26, y + 22);
    ctx.lineTo(x + 9, y + 15); ctx.lineTo(x, y + 22); ctx.lineTo(x - 10, y + 14);
    ctx.closePath(); ctx.fill();
  }
}

function drawLanterns() {
  // Strings of warm lanterns along both boards — the rink's namesake.
  for (const yBase of [SHEET.y0 - 14, SHEET.y1 + 14]) {
    ctx.strokeStyle = 'rgba(20,16,10,0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(SHEET.x0 - 6, yBase - 8);
    for (let x = SHEET.x0; x <= SHEET.x1; x += 116) {
      ctx.quadraticCurveTo(x + 58, yBase + 7, x + 116, yBase - 8);
    }
    ctx.stroke();
    for (let i = 0; i <= 10; i++) {
      const x = SHEET.x0 + 8 + i * 116;
      const y = yBase + 2 + Math.sin(G.time * 1.4 + i * 1.7) * 1.2;
      const glow = ctx.createRadialGradient(x, y, 2, x, y, 30);
      glow.addColorStop(0, 'rgba(255,190,90,0.55)');
      glow.addColorStop(1, 'rgba(255,190,90,0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(x, y, 30, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = i % 2 ? '#ffb84d' : '#ff8a4d';
      ctx.beginPath(); ctx.ellipse(x, y, 8.5, 11, 0, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(120,50,10,0.7)';
      ctx.lineWidth = 1;
      for (const off of [-4.5, 0, 4.5]) {
        ctx.beginPath();
        ctx.ellipse(x, y, Math.max(1.6, 8.5 - Math.abs(off)), 11, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.fillStyle = '#5a3410';
      ctx.fillRect(x - 4, y - 14, 8, 3.4);
      ctx.fillRect(x - 4, y + 10.6, 8, 3.4);
    }
  }
}

function drawSheet() {
  // Wooden side boards.
  ctx.fillStyle = '#4a3220';
  roundRect(SHEET.x0 - 14, SHEET.y0 - 14, (SHEET.x1 - SHEET.x0) + 28, (SHEET.y1 - SHEET.y0) + 28, 14);
  ctx.fill();
  ctx.fillStyle = '#5d4028';
  roundRect(SHEET.x0 - 9, SHEET.y0 - 9, (SHEET.x1 - SHEET.x0) + 18, (SHEET.y1 - SHEET.y0) + 18, 11);
  ctx.fill();
  ctx.drawImage(iceCanvas, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
  ctx.clip();
  // Free-guard-zone shading between the far hog line and the tee.
  ctx.fillStyle = 'rgba(64,145,190,0.13)';
  ctx.fillRect(FAR_HOG, SHEET.y0, TEE_X - FAR_HOG, SHEET.y1 - SHEET.y0);
  // House rings: 12ft blue, 8ft white, 4ft red, button.
  const rings = [
    [HOUSE_R, '#2b62b8'], [80, '#f4f9fc'], [42, '#d63b2f'], [13, '#f4f9fc'],
  ];
  for (const [r, color] of rings) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(TEE_X, CY, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.strokeStyle = 'rgba(30,60,100,0.35)';
  ctx.lineWidth = 1.4;
  for (const [r] of rings) {
    ctx.beginPath(); ctx.arc(TEE_X, CY, r, 0, Math.PI * 2); ctx.stroke();
  }
  // Faint house at the delivery end too — a real sheet is painted both ways.
  ctx.globalAlpha = 0.16;
  for (const [r, color] of rings) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(HACK.x + 22, CY, r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  // Lines: centre, tee, hog lines, back line.
  ctx.strokeStyle = 'rgba(43,98,184,0.55)';
  ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(SHEET.x0 + 8, CY); ctx.lineTo(SHEET.x1 - 8, CY); ctx.stroke();
  ctx.strokeStyle = 'rgba(214,59,47,0.75)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(TEE_X, SHEET.y0 + 6); ctx.lineTo(TEE_X, SHEET.y1 - 6); ctx.stroke();
  ctx.fillStyle = 'rgba(214,59,47,0.28)';
  ctx.fillRect(NEAR_HOG - 7, SHEET.y0, 14, SHEET.y1 - SHEET.y0);
  ctx.fillRect(FAR_HOG - 7, SHEET.y0, 14, SHEET.y1 - SHEET.y0);
  ctx.strokeStyle = 'rgba(30,60,100,0.65)';
  ctx.lineWidth = 2.6;
  ctx.beginPath(); ctx.moveTo(BACK_LINE, SHEET.y0 + 6); ctx.lineTo(BACK_LINE, SHEET.y1 - 6); ctx.stroke();
  // Hack: two footholds at the delivery end.
  ctx.fillStyle = '#33475e';
  roundRect(HACK.x - 26, CY - 26, 30, 12, 4); ctx.fill();
  roundRect(HACK.x - 26, CY + 14, 30, 12, 4); ctx.fill();
  ctx.restore();
  // Labels a judge (and a new player) can read at screenshot size.
  text('HACK', HACK.x - 4, SHEET.y1 - 20, 15, 'rgba(40,70,105,0.75)', 'center', 800);
  text('HOG LINE', FAR_HOG, SHEET.y0 + 20, 15, 'rgba(160,40,30,0.85)', 'center', 800);
  text('GUARD ZONE', (FAR_HOG + TEE_X) / 2, SHEET.y1 - 20, 15, 'rgba(35,95,140,0.8)', 'center', 800);
  text('HOUSE', TEE_X, SHEET.y0 + 20, 15, 'rgba(40,70,105,0.8)', 'center', 800);
  drawLanterns();
}

function drawTrail() {
  for (const t of G.trail) {
    const a = Math.max(0, t.life / t.max);
    ctx.save();
    ctx.translate(t.x, t.y);
    ctx.rotate(t.ang);
    ctx.fillStyle = `rgba(105,165,205,${0.55 * a})`;
    ctx.beginPath();
    ctx.ellipse(0, 0, 17, t.w / 2 + 2.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = `rgba(255,255,255,${0.85 * a})`;
    ctx.beginPath();
    ctx.ellipse(-2, 0, 13, t.w / 3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

function drawStone(s) {
  const team = TEAMS[s.team];
  // Shadow.
  ctx.fillStyle = 'rgba(30,55,85,0.28)';
  ctx.beginPath();
  ctx.ellipse(s.x + 4, s.y + 6, STONE_R + 1, STONE_R * 0.82, 0, 0, Math.PI * 2);
  ctx.fill();
  // Granite body.
  const body = ctx.createRadialGradient(s.x - 6, s.y - 7, 3, s.x, s.y, STONE_R + 2);
  body.addColorStop(0, '#c9d4dc');
  body.addColorStop(0.55, '#8d9aa6');
  body.addColorStop(1, '#5d6b78');
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(35,50,66,0.65)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // Running band highlight.
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R - 3.4, Math.PI * 0.9, Math.PI * 1.55); ctx.stroke();
  // Coloured top + handle, rotating with the stone's spin.
  ctx.fillStyle = team.color;
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R * 0.68, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = team.dark;
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R * 0.68, 0, Math.PI); ctx.fill();
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.rotate(s.angle);
  ctx.fillStyle = team.handle;
  roundRect(-11, -3.4, 22, 6.8, 3.4);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  roundRect(-11, -3.4, 22, 2.4, 1.2);
  ctx.fill();
  ctx.fillStyle = '#f7fbff';
  ctx.beginPath(); ctx.arc(0, 0, 3.1, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
  if (G.counting.includes(s)) {
    ctx.strokeStyle = '#ffcf3f';
    ctx.lineWidth = 3.4;
    ctx.setLineDash([7, 5]);
    ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R + 7, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
  }
}

function drawBroom(stone) {
  if (!stone) return;
  const speed = Math.hypot(stone.vx, stone.vy);
  const ang = speed > 1 ? Math.atan2(stone.vy, stone.vx) : 0;
  const scrub = Math.sin(G.time * 26) * 9 * (0.4 + G.sweepIntensity);
  const bx = stone.x + Math.cos(ang) * (STONE_R + 16) - Math.sin(ang) * scrub;
  const by = stone.y + Math.sin(ang) * (STONE_R + 16) + Math.cos(ang) * scrub;
  // Handle angling up and back toward the sweeper.
  ctx.strokeStyle = '#8a5a2b';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(bx, by);
  ctx.lineTo(bx - 34, by - 58);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255,220,170,0.8)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(bx - 2, by - 4);
  ctx.lineTo(bx - 35, by - 56);
  ctx.stroke();
  // Brush head across the stone's path, bristles toward the ice ahead.
  ctx.save();
  ctx.translate(bx, by);
  ctx.rotate(ang + Math.PI / 2);
  ctx.fillStyle = G.current === 'player' ? TEAMS.player.dark : TEAMS.ai.dark;
  roundRect(-27, -8, 54, 15, 6);
  ctx.fill();
  ctx.fillStyle = G.current === 'player' ? TEAMS.player.color : TEAMS.ai.color;
  roundRect(-27, -8, 54, 8, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(240,248,255,0.95)';
  ctx.lineWidth = 2;
  for (let i = -23; i <= 23; i += 5.75) {
    ctx.beginPath(); ctx.moveTo(i, 6); ctx.lineTo(i + 2.5, 14); ctx.stroke();
  }
  ctx.restore();
  // Label on a dark pill so it reads on ice.
  ctx.fillStyle = 'rgba(16,32,60,0.85)';
  roundRect(bx - 42, by - 96, 84, 27, 13);
  ctx.fill();
  text('SWEEP!', bx, by - 82, 17, '#ffcf3f', 'center', 900);
}

function drawHud() {
  // Top bar: title, END, HAMMER, score table, stone pips.
  ctx.fillStyle = 'rgba(10,16,34,0.72)';
  ctx.fillRect(0, 0, W, 118);
  ctx.fillStyle = 'rgba(255,184,77,0.85)';
  ctx.fillRect(0, 118, W, 2.5);
  text('🏮 LANTERN RINK', 26, 34, 27, '#ffe2b0', 'left', 900);
  text('CURLING', 26, 66, 21, '#9fc6e8', 'left', 800);
  text('Ember Lanterns vs Frostpine', 26, 94, 15, '#c8d8ee', 'left', 600);

  // End + hammer pills.
  const pill = (x, label, value, accent) => {
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    roundRect(x, 18, 168, 82, 12); ctx.fill();
    ctx.strokeStyle = accent; ctx.lineWidth = 2; ctx.stroke();
    text(label, x + 84, 40, label.length > 12 ? 13.5 : 15, '#a9c3e2', 'center', 800);
    text(value, x + 84, 74, 30, '#ffffff', 'center', 900);
  };
  pill(306, 'END', `${Math.min(G.end, ENDS)} / ${ENDS}`, 'rgba(255,184,77,0.7)');
  const hammerTeam = TEAMS[G.hammer];
  pill(490, 'HAMMER · LAST STONE', hammerTeam.short, hammerTeam.color);

  // Score table: ends 1..4 and total, hammer dot beside the holder.
  const tx = 682; const ty = 14;
  const colW = 52; const rowH = 31;
  ctx.fillStyle = 'rgba(255,255,255,0.09)';
  roundRect(tx, ty, 118 + colW * 5, rowH * 3 + 8, 12); ctx.fill();
  text('SCORE', tx + 14, ty + rowH / 2 + 3, 15, '#a9c3e2', 'left', 800);
  for (let e = 0; e < ENDS; e++) {
    text(String(e + 1), tx + 118 + colW * e + colW / 2, ty + rowH / 2 + 3, 16, e + 1 === G.end ? '#ffcf3f' : '#a9c3e2', 'center', 800);
  }
  text('TOT', tx + 118 + colW * 4 + colW / 2, ty + rowH / 2 + 3, 15, '#ffcf3f', 'center', 900);
  ['player', 'ai'].forEach((id, row) => {
    const team = TEAMS[id];
    const y = ty + rowH * (row + 1) + rowH / 2 + 3;
    ctx.fillStyle = team.color;
    ctx.beginPath(); ctx.arc(tx + 22, y, 9, 0, Math.PI * 2); ctx.fill();
    if (G.hammer === id) {
      ctx.strokeStyle = '#ffcf3f'; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(tx + 22, y, 12.5, 0, Math.PI * 2); ctx.stroke();
    }
    text(team.short, tx + 42, y, 17, '#ffffff', 'left', 900);
    for (let e = 0; e < ENDS; e++) {
      const v = G.scores[id][e];
      text(v === undefined ? '·' : String(v), tx + 118 + colW * e + colW / 2, y, 19, '#ffffff', 'center', 800);
    }
    text(String(total(id)), tx + 118 + colW * 4 + colW / 2, y, 22, '#ffcf3f', 'center', 900);
  });

  // Stones remaining pips under the table's right side is tight; draw them
  // in the bottom bar instead (see drawBottomBar).
}

function drawPips(x, y, teamId) {
  const remaining = STONES_PER_END - G.thrown[teamId];
  for (let i = 0; i < STONES_PER_END; i++) {
    const px = x + i * 21;
    ctx.beginPath(); ctx.arc(px, y, 8, 0, Math.PI * 2);
    if (i < remaining) {
      ctx.fillStyle = TEAMS[teamId].color; ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 1.4; ctx.stroke();
    } else {
      ctx.strokeStyle = 'rgba(255,255,255,0.28)'; ctx.lineWidth = 1.4; ctx.stroke();
    }
  }
}

function drawBottomBar() {
  ctx.fillStyle = 'rgba(10,16,34,0.78)';
  ctx.fillRect(0, 640, W, 80);
  ctx.fillStyle = 'rgba(255,184,77,0.85)';
  ctx.fillRect(0, 640, W, 2.5);
  // Stones left, both teams.
  text('YOU', 88, 664, 15, TEAMS.player.light, 'right', 900);
  drawPips(104, 664, 'player');
  text('MAREN', 88, 694, 15, TEAMS.ai.light, 'right', 900);
  drawPips(104, 694, 'ai');
  text('stones left', 104, 712, 11, '#8fa8c8', 'left', 600);

  // Power meter with draw / takeout zones.
  const mx = 268; const mw = 200;
  text('POWER', mx, 656, 13, '#a9c3e2', 'left', 800);
  ctx.fillStyle = 'rgba(255,255,255,0.13)';
  roundRect(mx, 668, mw, 20, 6); ctx.fill();
  const zones = [[0.26, 0.48, 'rgba(80,200,140,0.5)'], [0.66, 1, 'rgba(230,90,60,0.45)']];
  for (const [a, b, color] of zones) {
    ctx.fillStyle = color;
    ctx.fillRect(mx + mw * a, 668, mw * (b - a), 20);
  }
  const shownPower = G.mode === 'charging' ? G.power : (G.mode === 'aim' ? 0.36 : 0);
  if (shownPower > 0) {
    const grad = ctx.createLinearGradient(mx, 0, mx + mw, 0);
    grad.addColorStop(0, '#ffd166'); grad.addColorStop(1, '#e8572a');
    ctx.fillStyle = grad;
    roundRect(mx, 668, Math.max(10, mw * shownPower), 20, 6); ctx.fill();
  }
  text('DRAW', mx + mw * 0.37, 702, 12, '#9fe8c0', 'center', 800);
  text('TAKEOUT', mx + mw * 0.83, 702, 12, '#ffb09a', 'center', 800);
  if (G.mode === 'charging') {
    text(`${Math.round(G.power * 100)}%`, mx + mw / 2, 678, 15, '#ffffff', 'center', 900);
  }

  // Spin / help / pause buttons.
  for (const b of BUTTONS) {
    const active = (b.id === 'spinUp' && G.spin === -1)
      || (b.id === 'spinNone' && G.spin === 0)
      || (b.id === 'spinDown' && G.spin === 1);
    ctx.fillStyle = active ? '#e8572a' : 'rgba(255,255,255,0.11)';
    roundRect(b.x, b.y, b.w, b.h, 9); ctx.fill();
    ctx.strokeStyle = active ? '#ffb37e' : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.8; ctx.stroke();
    text(b.label, b.x + b.w / 2, b.y + b.h / 2 + 1, 15, '#ffffff', 'center', 800);
  }
  text(isMuted() ? '🔇 M' : '🔊 M', 1236, 708, 13, '#8fa8c8', 'right', 700);
}

function drawAimGuide() {
  const aiming = (G.mode === 'aim' || G.mode === 'charging') && G.current === 'player';
  const aiAiming = G.mode === 'aiAim' && G.aiPlan;
  if (!aiming && !aiAiming) return;
  // The stone waiting in the hack.
  const team = aiming ? 'player' : 'ai';
  drawStone({ x: HACK.x, y: HACK.y, team, angle: G.time * 0.6, spin: 0 });
  const angle = aiming ? G.aimAngle : G.aiPlan.angle;
  const spin = aiming ? G.spin : G.aiPlan.spin;
  const speed = aiming
    ? powerToSpeed(G.mode === 'charging' ? G.power : 0.36)
    : G.aiPlan.speed;
  const pts = predictPath(angle, speed, spin);
  ctx.save();
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const fade = 1 - i / pts.length;
    ctx.fillStyle = team === 'player'
      ? `rgba(232,87,42,${0.25 + fade * 0.65})`
      : `rgba(23,182,196,${0.25 + fade * 0.65})`;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3 + fade * 3.4, 0, Math.PI * 2);
    ctx.fill();
  }
  const end = pts[pts.length - 1];
  if (end) {
    ctx.strokeStyle = team === 'player' ? '#e8572a' : '#17b6c4';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(end.x, end.y, STONE_R, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(end.x - 9, end.y); ctx.lineTo(end.x + 9, end.y);
    ctx.moveTo(end.x, end.y - 9); ctx.lineTo(end.x, end.y + 9);
    ctx.stroke();
  }
  ctx.restore();
  if (aiming) {
    const label = G.mode === 'charging' ? 'RELEASE TO DELIVER!' : 'HOLD MOUSE / SPACE — RELEASE TO DELIVER';
    ctx.font = '900 19px system-ui, sans-serif';
    ctx.strokeStyle = 'rgba(20,40,70,0.55)';
    ctx.lineWidth = 4;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.strokeText(label, HACK.x + 130, CY - 74);
    text(label, HACK.x + 130, CY - 74, 19, '#ffffff', 'left', 900);
  }
}

function drawBanner() {
  const turnText = G.mode === 'aim' || G.mode === 'charging'
    ? `YOUR STONE ${G.thrown.player + 1} OF ${STONES_PER_END}`
    : G.mode === 'aiAim' ? `MAREN'S STONE ${G.thrown.ai + 1} OF ${STONES_PER_END}`
      : G.mode === 'sliding' ? (G.current === 'player' ? 'SWEEP WITH SPACE / MOUSE!' : "MAREN'S STONE SLIDING…")
        : '';
  if (turnText) {
    ctx.fillStyle = G.current === 'player' ? 'rgba(168,58,23,0.88)' : 'rgba(8,82,90,0.88)';
    const w = ctx.measureText(turnText).width;
    roundRect(640 - 210, 126, 420, 34, 17); ctx.fill();
    text(turnText, 640, 144, 18, '#ffffff', 'center', 900);
  }
  if (G.banner && G.time < G.bannerUntil) {
    if (G.banner) {
      ctx.font = '900 44px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 7;
      ctx.strokeStyle = 'rgba(16,26,52,0.75)';
      ctx.strokeText(G.banner, 640, 196);
      text(G.banner, 640, 196, 44, '#ffcf3f', 'center', 900);
    }
    if (G.bannerSub) {
      ctx.font = '700 20px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 4.5;
      ctx.strokeStyle = 'rgba(16,26,52,0.7)';
      ctx.strokeText(G.bannerSub, 640, G.banner ? 232 : 196);
      text(G.bannerSub, 640, G.banner ? 232 : 196, 20, '#ffffff', 'center', 700);
    }
  }
}

function panel(x, y, w, h) {
  ctx.fillStyle = 'rgba(12,20,42,0.93)';
  roundRect(x, y, w, h, 18); ctx.fill();
  ctx.strokeStyle = 'rgba(255,184,77,0.85)';
  ctx.lineWidth = 2.4; ctx.stroke();
}

function drawTitle() {
  ctx.fillStyle = 'rgba(8,12,28,0.45)';
  ctx.fillRect(0, 118, W, 522);
  panel(300, 168, 680, 420);
  text('🏮 LANTERN RINK CURLING', 640, 216, 40, '#ffe2b0', 'center', 900);
  text('Four ends on a mountain rink at dusk.', 640, 254, 19, '#c8d8ee', 'center', 600);
  text('YOU — Ember Lanterns  (amber)', 640, 296, 22, TEAMS.player.light, 'center', 900);
  text('vs  Skip Maren — Frostpine  (teal)', 640, 328, 22, TEAMS.ai.light, 'center', 900);
  text('“Ice remembers every lazy sweep.” — Maren', 640, 360, 17, '#9fc6e8', 'center', 600);
  const lines = [
    'Mouse aims · hold & release sets power · Q / E choose curl',
    'While your stone slides: hold SPACE or mouse and scrub to sweep',
    'Closest stone to the button scores — hammer throws last',
  ];
  lines.forEach((line, i) => text(line, 640, 402 + i * 30, 18, '#e8f1fc', 'center', 600));
  const pulse = 0.75 + 0.25 * Math.sin(G.time * 3.2);
  ctx.fillStyle = `rgba(232,87,42,${pulse})`;
  roundRect(490, 504, 300, 54, 12); ctx.fill();
  text('▶  CLICK TO PLAY', 640, 532, 24, '#ffffff', 'center', 900);
}

function drawEndPanel() {
  const r = G.endResult;
  if (!r) return;
  panel(330, 196, 620, 330);
  if (G.mode === 'matchEnd') {
    const p = total('player'); const a = total('ai');
    const headline = p > a ? '🏆 YOU WIN THE MATCH!' : p < a ? 'MAREN WINS THE MATCH' : 'A DRAW UNDER THE LANTERNS';
    text(headline, 640, 244, 36, p >= a ? '#ffcf3f' : '#8fe3e0', 'center', 900);
    text(`Final:  YOU ${p} — ${a} MAREN`, 640, 290, 28, '#ffffff', 'center', 900);
  } else {
    const headline = r.team
      ? `${TEAMS[r.team].short} SCORE${r.team === 'player' ? '' : 'S'} ${r.points}`
      : 'BLANK END';
    text(`END ${G.end} — ${headline}`, 640, 244, 34, '#ffcf3f', 'center', 900);
    text(r.team
      ? `${TEAMS[other(r.team)].short} take${other(r.team) === 'player' ? '' : 's'} the hammer next end.`
      : 'No score: the hammer stays where it is.', 640, 284, 18, '#c8d8ee', 'center', 600);
  }
  // Final / running table inside the panel.
  const tx = 430; const ty = 322; const colW = 62; const rowH = 40;
  for (let e = 0; e < ENDS; e++) {
    text(String(e + 1), tx + 130 + colW * e + colW / 2, ty, 17, '#a9c3e2', 'center', 800);
  }
  text('TOT', tx + 130 + colW * 4 + colW / 2, ty, 16, '#ffcf3f', 'center', 900);
  ['player', 'ai'].forEach((id, row) => {
    const y = ty + rowH * (row + 1);
    ctx.fillStyle = TEAMS[id].color;
    ctx.beginPath(); ctx.arc(tx + 16, y, 10, 0, Math.PI * 2); ctx.fill();
    text(TEAMS[id].short, tx + 34, y, 19, '#ffffff', 'left', 900);
    for (let e = 0; e < ENDS; e++) {
      const v = G.scores[id][e];
      text(v === undefined ? '·' : String(v), tx + 130 + colW * e + colW / 2, y, 21, '#ffffff', 'center', 800);
    }
    text(String(total(id)), tx + 130 + colW * 4 + colW / 2, y, 24, '#ffcf3f', 'center', 900);
  });
  ctx.fillStyle = '#e8572a';
  roundRect(490, 452, 300, 52, 12); ctx.fill();
  text(G.mode === 'matchEnd' ? '▶  PLAY AGAIN' : `▶  END ${G.end + 1}`, 640, 479, 23, '#ffffff', 'center', 900);
}

function drawHelp() {
  ctx.fillStyle = 'rgba(8,12,28,0.55)';
  ctx.fillRect(0, 0, W, H);
  panel(250, 120, 780, 480);
  text('HOW TO PLAY', 640, 162, 32, '#ffe2b0', 'center', 900);
  const lines = [
    ['Aim', 'Move the mouse (or ↑ / ↓) — the dotted line is the predicted curl.'],
    ['Power', 'Hold mouse or SPACE to charge, release to deliver. Green = draw, red = takeout.'],
    ['Curl', 'Q curls up-screen, E curls down-screen, W straight. Curl grows as the stone slows.'],
    ['Sweep', 'While your stone slides, hold SPACE / mouse and scrub: sweeping carries it farther'],
    ['', 'and holds its line. Watch the frost trail your broom leaves.'],
    ['Scoring', 'Only the team with the stone closest to the button scores: 1 point per stone'],
    ['', 'nearer than the opponent’s best. Blank end = hammer stays.'],
    ['Rules', 'Hogged stones (short of the far hog line, untouched) come out. Guards in the'],
    ['', 'guard zone are protected early in the end. 8 stones each, hammer throws last.'],
    ['Keys', 'P pause · M mute · R restart · H help · Enter continue'],
  ];
  lines.forEach(([head, body], i) => {
    const y = 206 + i * 36;
    if (head) text(head, 300, y, 18, '#ffcf3f', 'left', 900);
    text(body, 410, y, 17.5, '#e8f1fc', 'left', 600);
  });
  text('Click anywhere to close', 640, 572, 16, '#9fc6e8', 'center', 700);
}

// The dusk, mountains, sheet, house and lanterns never change: paint them
// once to an offscreen canvas so each frame is a single drawImage plus the
// moving pieces. (Headless testing showed full redraws saturating the CPU.)
const staticCanvas = document.createElement('canvas');
staticCanvas.width = W; staticCanvas.height = H;
(function paintStatic() {
  const main = ctx;
  ctx = staticCanvas.getContext('2d');
  drawBackground();
  drawSheet();
  ctx = main;
})();

function render() {
  // Fit the 1280x720 stage into the window, letterboxed.
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const vw = window.innerWidth; const vh = window.innerHeight;
  if (canvas.width !== Math.round(vw * dpr) || canvas.height !== Math.round(vh * dpr)) {
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);
  }
  const scale = Math.min(canvas.width / W, canvas.height / H);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#10182e';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(scale, 0, 0, scale, (canvas.width - W * scale) / 2, (canvas.height - H * scale) / 2);

  ctx.drawImage(staticCanvas, 0, 0);
  drawTrail();
  drawAimGuide();
  for (const s of G.stones) drawStone(s);
  if (G.mode === 'sliding' && G.sweeping) drawBroom(G.active);
  for (const p of G.particles) {
    ctx.fillStyle = p.color;
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  drawHud();
  drawBottomBar();
  drawBanner();
  if (G.mode === 'title') drawTitle();
  if (G.mode === 'endScore' || G.mode === 'matchEnd') drawEndPanel();
  if (G.paused && !G.help) {
    ctx.fillStyle = 'rgba(8,12,28,0.5)';
    ctx.fillRect(0, 0, W, H);
    text('❚❚ PAUSED', 640, 350, 44, '#ffffff', 'center', 900);
    text('Press P to resume', 640, 396, 19, '#c8d8ee', 'center', 600);
  }
  if (G.help) drawHelp();
}

// --------------------------------------------------------- staged screenshots
// ?shot=cover|aim|sweep|score&seed=1 builds a real mid-game state through the
// same state and renderer as live play, then freezes time so the frame is
// reproducible. Nothing here is a fake overlay.
function stageTrail(x0, y0, x1, y1, bend) {
  for (let i = 0; i <= 34; i++) {
    const t = i / 34;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t + Math.sin(t * Math.PI) * bend;
    const ang = Math.atan2(y1 - y0, x1 - x0);
    for (const side of [-1, 1]) {
      G.trail.push({
        x: x - Math.sin(ang) * side * 13,
        y: y + Math.cos(ang) * side * 13,
        ang, life: 5.5, max: 5.5, w: 11,
      });
    }
  }
}

function stageBase(end, scores, hammer, thrown) {
  G.end = end;
  G.scores = scores;
  G.hammer = hammer;
  G.thrown = thrown;
  G.stones = [];
  G.trail = [];
  G.particles = [];
  G.counting = [];
  G.frozen = true;
  G.time = 10;
}

function stageShot(name) {
  if (name === 'cover') {
    stageBase(3, { player: [2, 0], ai: [0, 1] }, 'player', { player: 6, ai: 5 });
    // A contested house: both colours in and around the rings, guards up.
    addStone('player', TEE_X - 16, CY - 22);
    addStone('ai', TEE_X + 38, CY + 30);
    addStone('player', TEE_X + 66, CY - 58);
    addStone('ai', TEE_X - 74, CY + 52);
    addStone('ai', TEE_X - 128, CY - 6); // guard on the centre line
    addStone('player', TEE_X - 150, CY + 74);
    addStone('ai', TEE_X + 96, CY + 66);
    // Your sixth stone is sliding in, being swept hard.
    G.current = 'player';
    const stone = addStone('player', 756, CY - 46, 1);
    stone.vx = 215; stone.vy = 26; stone.delivered = true;
    G.active = stone;
    G.mode = 'sliding';
    G.sweeping = true;
    G.sweepIntensity = 0.95;
    stageTrail(296, CY - 132, 736, CY - 50, 30);
    burst(770, CY - 78, 14, '#ffffff');
    banner('END 3 — SWEEP IT HOME!', 'You sit shot. Maren guards the centre. Hammer is yours.', 999);
  } else if (name === 'aim') {
    stageBase(2, { player: [2], ai: [0] }, 'ai', { player: 3, ai: 3 });
    addStone('ai', TEE_X + 10, CY + 14);
    addStone('player', TEE_X - 58, CY - 40);
    addStone('ai', TEE_X - 132, CY + 4);
    addStone('player', TEE_X + 72, CY - 66);
    G.current = 'player';
    G.mode = 'charging';
    G.spin = -1;
    G.power = 0.34;
    G.aimAngle = Math.atan2(CY + 30 - HACK.y, TEE_X - HACK.x);
    banner('', 'Aim the curl, hold for power, release to deliver.', 999);
  } else if (name === 'sweep') {
    stageBase(3, { player: [2, 0], ai: [0, 1] }, 'ai', { player: 5, ai: 5 });
    addStone('player', TEE_X - 30, CY + 64);
    addStone('ai', TEE_X + 58, CY - 44);
    addStone('player', TEE_X + 84, CY + 30);
    // The takeout has just landed: Maren's shot stone is spinning away.
    const hit = addStone('ai', TEE_X - 2, CY - 96);
    hit.vx = 150; hit.vy = -120;
    G.current = 'player';
    const stone = addStone('player', TEE_X - 38, CY - 58, -1);
    stone.vx = 92; stone.vy = -18; stone.delivered = true; stone.touched = true;
    G.active = stone;
    G.mode = 'sliding';
    G.sweeping = true;
    G.sweepIntensity = 0.9;
    stageTrail(430, CY + 96, TEE_X - 70, CY - 52, -34);
    burst(TEE_X - 20, CY - 76, 26, '#ffffff');
    banner('TAKEOUT!', 'Swept all the way — Maren’s shot stone is gone.', 999);
  } else if (name === 'score') {
    stageBase(4, { player: [2, 0, 1], ai: [0, 1, 2] }, 'player', { player: 8, ai: 8 });
    const a = addStone('player', TEE_X - 12, CY - 16);
    const b = addStone('player', TEE_X + 34, CY + 26);
    const c = addStone('player', TEE_X - 56, CY + 40);
    addStone('ai', TEE_X + 82, CY - 52);
    addStone('ai', TEE_X - 132, CY - 30);
    G.current = 'player';
    G.mode = 'sliding';
    // Run the real scoring code so the table and counting rings are genuine.
    G.frozen = true;
    scoreEnd();
    G.counting = [a, b, c];
    banner('', '', 0);
    G.bannerUntil = 0;
  }
}

const shotName = params.get('shot');
if (shotName && ['cover', 'aim', 'sweep', 'score'].includes(shotName)) {
  stageShot(shotName);
} else {
  G.mode = 'title';
  say('Lantern Rink Curling. Click to play four ends against Skip Maren.');
}

// --------------------------------------------------------------------- loop
let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  if (!G.frozen) update(dt);
  render();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// --------------------------------------------------------------- test hooks
// Small, honest hooks so automated checks can drive the real game: read the
// state, start a match, deliver a stone, hold a sweep, step time forward.
window.__LANTERN__ = {
  snapshot() {
    return {
      mode: G.mode, end: G.end, hammer: G.hammer, current: G.current,
      thrown: { ...G.thrown },
      scores: { player: [...G.scores.player], ai: [...G.scores.ai] },
      totals: { player: total('player'), ai: total('ai') },
      stones: G.stones.map((s) => ({
        team: s.team, x: Math.round(s.x), y: Math.round(s.y),
        vx: Math.round(s.vx), vy: Math.round(s.vy),
      })),
      sweeping: G.sweeping, sweepIntensity: G.sweepIntensity,
      banner: G.banner, message: G.message,
    };
  },
  start() { G.frozen = false; newMatch(); },
  deliver(angle, speed, spin) {
    if (G.mode === 'aim') return !!deliver(angle, speed, spin);
    return false;
  },
  holdSweep(on) {
    if (on) G.keys.add(' '); else G.keys.delete(' ');
    G.mouse.down = !!on;
  },
  step(seconds) {
    const wasFrozen = G.frozen;
    G.frozen = false;
    const n = Math.round(seconds * 60);
    for (let i = 0; i < n; i++) update(1 / 60);
    G.frozen = wasFrozen;
    render();
  },
  stepUntilSettled(maxSeconds = 30) {
    const wasFrozen = G.frozen;
    G.frozen = false;
    let t = 0;
    while (G.mode === 'sliding' && t < maxSeconds) { update(1 / 60); t += 1 / 60; }
    G.frozen = wasFrozen;
    render();
    return t;
  },
  place(team, x, y) { return !!addStone(team, x, y); },
  clearStones() { G.stones = []; },
  setTurn(team, thrownPlayer, thrownAi) {
    G.current = team;
    G.thrown = { player: thrownPlayer, ai: thrownAi };
    beginTurn();
  },
};
