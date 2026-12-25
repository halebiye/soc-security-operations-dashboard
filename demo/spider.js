'use strict';
/*
 * Crawler spider: a canvas overlay that walks over table cells and "reads" them.
 * Plain JavaScript + Canvas 2D. All positions are in page (document) coordinates,
 * so planted feet stay on their cell while the page scrolls.
 *
 *   const spider = createSpider({cells: 'td'});
 *   spider.setEnabled(false); spider.size = 1.2; spider.speed = 0.8;
 */
function createSpider({cells: selector, onStats = null}) {
  const COLOR = {leg:'#e5484d', joint:'#7df0c8', body:'#16181c', edge:'#5a616b', eye:'#ff8a2a', line:'#7df0c8', hot:'#ff8a2a', ink:'#1a0d02'};
  const MAX_SPEED = 380, WANDER_SPEED = 95, MAX_TURN = 4.5;    // px/s, px/s, rad/s at size and speed 1
  const COXA = 13, FEMUR = 40, TIBIA = 47;                      // leg segment lengths at size 1
  const STEP_AT = 17;                                           // a foot this far from its rest point wants to step
  const STILL_AFTER = 1.3, FADE = 1.5;                          // seconds
  const GRID = 120;                                             // lookup grid for cells, px

  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:10';
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');

  const clamp = (value, low, high) => value < low ? low : value > high ? high : value;
  const ease = t => t*t*(3-2*t);
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

  // ---------- Cached layout. Only measure() and the event handlers read the DOM, never the frame loop. ----------
  let cells = [], grid = new Map(), view = {x:0, y:0, w:0, h:0}, font = '', ascent = 0, dpr = 1;
  let glowing = [], beams = [], clearAll = true;
  // The canvas is drawn at up to 2x. If frames stay slow it steps down to 1.5x, then 1x;
  // only the spider gets softer, never the page text.
  let screen = {w:0, h:0, ratio:1}, maxRatio = 2, slowPeriods = 0;
  function fitCanvas() {
    dpr = Math.min(screen.ratio, maxRatio);
    const width = Math.round(screen.w*dpr), height = Math.round(screen.h*dpr);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    clearAll = true;
  }
  function measure() {
    view = {x:scrollX, y:scrollY, w:document.documentElement.clientWidth, h:innerHeight};
    screen = {w:innerWidth, h:innerHeight, ratio:devicePixelRatio || 1};
    fitCanvas();
    const previous = new Map(cells.map(cell => [cell.element, cell]));
    const range = document.createRange(), elements = document.querySelectorAll(selector);
    cells = []; grid = new Map();
    for (const element of elements) {
      range.selectNodeContents(element);
      const box = range.getBoundingClientRect();                // the text itself, not the padded cell
      if (!box.width) continue;
      const old = previous.get(element);
      const cell = {element, text:element.textContent, hot:'hot' in element.dataset, x:box.left+view.x, y:box.top+view.y, w:box.width, h:box.height, glow:old?.glow || 0, readAt:old?.readAt ?? -9};
      cell.cx = cell.x+cell.w/2; cell.cy = cell.y+cell.h/2;
      cells.push(cell);
      for (let gx = Math.floor(cell.x/GRID); gx <= Math.floor((cell.x+cell.w)/GRID); gx++) {
        const key = gx*10000+Math.floor(cell.cy/GRID);
        if (grid.has(key)) grid.get(key).push(cell); else grid.set(key, [cell]);
      }
    }
    if (elements[0]) {
      const style = getComputedStyle(elements[0]); font = `${style.fontSize} ${style.fontFamily}`;
      ctx.font = font; ascent = ctx.measureText('0').fontBoundingBoxAscent;
    }
    glowing = cells.filter(cell => cell.glow > 0); beams = [];
    clearAll = true;
  }
  const found = [];
  function cellsNear(x, y, radius) {
    found.length = 0;
    for (let gx = Math.floor((x-radius)/GRID); gx <= Math.floor((x+radius)/GRID); gx++)
      for (let gy = Math.floor((y-radius)/GRID); gy <= Math.floor((y+radius)/GRID); gy++)
        for (const cell of grid.get(gx*10000+gy) || []) if (!found.includes(cell)) found.push(cell);
    return found;
  }

  // ---------- State ----------
  const api = {size:1, speed:1, enabled:false, setEnabled, measure};
  const body = {x:0, y:0, vx:0, vy:0, angle:0, spin:0, speed:0};
  const mouse = {x:0, y:0, clientX:0, clientY:0, inside:false, movedAt:-9};
  const goal = {x:0, y:0, restUntil:0, set:false};
  let time = 0, nextRead = 0, last = 0, frame = 0;
  // Hips along the body, rest direction from the heading (degrees), rest distance, and knee side.
  const PLAN = [[10,34,82,1], [3.5,70,74,1], [-3.5,110,74,-1], [-10,146,82,-1]];
  const legs = [];
  for (const side of [-1,1]) PLAN.forEach(([hip,degrees,reach,knee], index) => legs.push({
    side, hipX:hip, hipY:side*6.5, angle:side*degrees*Math.PI/180, reach, bend:knee*side,
    group:(index+(side > 0 ? 0 : 1))%2,                         // neighbours and opposite legs alternate
    x:0, y:0, fromX:0, fromY:0, toX:0, toY:0, t:1, duration:.1, restX:0, restY:0, cell:null,
  }));
  api.debug = {body, legs, get cells() { return cells; }, get beams() { return beams; }, get glowing() { return glowing; }, get time() { return time; }, reach:() => (COXA+FEMUR+TIBIA)*api.size, maxSpeed:() => limit(), forced:0};

  // Legs can only cover so much ground per step, so a small spider also has a lower top speed.
  function limit() { return Math.min(MAX_SPEED*api.speed, 520*api.size); }

  // ---------- Body: seek the target with acceleration, a speed cap and a turn-rate cap ----------
  function chooseTarget() {
    if (mouse.inside && time-mouse.movedAt < STILL_AFTER) { goal.set = false; return limit(); }
    const arrived = Math.hypot(goal.x-body.x, goal.y-body.y) < 12*api.size;
    const outside = goal.y < view.y+60 || goal.y > view.y+view.h-20;
    if (goal.set && arrived && !goal.restUntil) goal.restUntil = time+.5+Math.random()*1.1;
    if (!goal.set || outside || goal.restUntil && time > goal.restUntil) {
      let choice = null;
      for (let i = 0; i < 14 && cells.length; i++) {
        const cell = cells[Math.floor(Math.random()*cells.length)], distance = Math.hypot(cell.cx-body.x, cell.cy-body.y);
        if (cell.cy < view.y+80 || cell.cy > view.y+view.h-40 || cell.cx > view.x+view.w) continue;
        if (!choice || Math.abs(distance-190) < choice.score) choice = {cell, score:Math.abs(distance-190)};
      }
      if (choice) { goal.x = choice.cell.cx; goal.y = choice.cell.cy; goal.set = true; goal.restUntil = 0; }
    }
    return Math.min(WANDER_SPEED*api.speed, limit());
  }
  function moveBody(dt) {
    let top = chooseTarget();
    const x = goal.set ? goal.x : mouse.x, y = goal.set ? goal.y : mouse.y;
    // After a long scroll it walks back at full speed instead of the slow wander.
    if (body.y < view.y-60 || body.y > view.y+view.h+60) top = limit();
    const dx = x-body.x, dy = y-body.y, distance = Math.hypot(dx, dy);
    // Slow down for sharp turns, like a real animal, instead of sliding sideways.
    const aligned = distance ? (dx*Math.cos(body.angle)+dy*Math.sin(body.angle))/distance : 1;
    const wanted = distance < 5 ? 0 : Math.min(top*(.22+.78*Math.max(0, aligned)), distance*4.5);
    const blend = 1-Math.exp(-7*dt), scale = distance ? wanted/distance : 0;
    body.vx += (dx*scale-body.vx)*blend; body.vy += (dy*scale-body.vy)*blend;
    body.speed = Math.hypot(body.vx, body.vy);
    body.x += body.vx*dt; body.y += body.vy*dt;
    // The spin itself is eased too, so turns start and stop softly.
    const wantedSpin = distance > 14 ? clamp(wrap(Math.atan2(dy, dx)-body.angle)*6, -MAX_TURN, MAX_TURN) : 0;
    body.spin += (wantedSpin-body.spin)*(1-Math.exp(-14*dt));
    body.angle = wrap(body.angle+body.spin*dt);
  }

  // ---------- Legs: feet stay planted until their group is allowed to step ----------
  const inside = (cell, x, y) => x >= cell.x-4 && x <= cell.x+cell.w+4 && y >= cell.y-2 && y <= cell.y+cell.h+2;
  function footing(leg, x, y) {                                 // prefer text close to the ideal spot
    const s = api.size, radius = 20*s;
    let best = null, bestDistance = radius;
    for (const cell of cellsNear(x, y, radius)) {
      const px = clamp(x, cell.x+2, cell.x+cell.w-2), py = clamp(y, cell.y+3, cell.y+cell.h-3), distance = Math.hypot(px-x, py-y);
      if (distance < bestDistance) { bestDistance = distance; best = cell; leg.toX = px; leg.toY = py; }
    }
    if (!best) { leg.toX = x; leg.toY = y; }
    leg.cell = best;
  }
  function startStep(leg, delay) {
    const s = api.size;
    leg.duration = clamp(.15-(body.speed/s+Math.abs(body.spin)*60)*.00026, .06, .15);
    // Aim for where the rest point will be halfway through the next stance: the body
    // keeps moving and turning while this foot is in the air and while the other group steps.
    const ahead = leg.duration*1.6, travel = body.speed*ahead, k = travel > 62*s ? 62*s/travel*ahead : ahead;
    const angle = body.angle+leg.angle+clamp(body.spin*ahead, -.6, .6);
    leg.fromX = leg.x; leg.fromY = leg.y; leg.t = -delay/leg.duration;
    footing(leg, body.x+body.vx*k+Math.cos(angle)*leg.reach*s, body.y+body.vy*k+Math.sin(angle)*leg.reach*s);
    // Never aim further than the leg can reach from where the body will be on landing.
    const hipX = leg.coxaX+body.vx*leg.duration, hipY = leg.coxaY+body.vy*leg.duration, far = Math.hypot(leg.toX-hipX, leg.toY-hipY), most = (FEMUR+TIBIA)*s*.9;
    if (far > most) { leg.toX = hipX+(leg.toX-hipX)*most/far; leg.toY = hipY+(leg.toY-hipY)*most/far; if (leg.cell && !inside(leg.cell, leg.toX, leg.toY)) leg.cell = null; }
  }
  function moveLegs(dt) {
    const s = api.size, cos = Math.cos(body.angle), sin = Math.sin(body.angle), stretch = (FEMUR+TIBIA)*s;
    const swinging = [false,false], need = [0,0];
    for (const leg of legs) {
      const c = Math.cos(body.angle+leg.angle), n = Math.sin(body.angle+leg.angle);
      leg.baseX = body.x+(leg.hipX*cos-leg.hipY*sin)*s; leg.baseY = body.y+(leg.hipX*sin+leg.hipY*cos)*s;
      leg.coxaX = leg.baseX+c*COXA*s; leg.coxaY = leg.baseY+n*COXA*s;
      leg.restX = body.x+c*leg.reach*s; leg.restY = body.y+n*leg.reach*s;
      if (leg.t < 1) {
        leg.t = Math.min(1, leg.t+dt/leg.duration);
        const t = ease(clamp(leg.t, 0, 1)), lift = Math.sin(Math.PI*t)*7*s;
        leg.x = leg.fromX+(leg.toX-leg.fromX)*t-c*lift; leg.y = leg.fromY+(leg.toY-leg.fromY)*t-n*lift;
        if (leg.t === 1) { leg.x = leg.toX; leg.y = leg.toY; if (leg.cell) touch(leg.cell); }
        else {
          swinging[leg.group] = true;
          // A foot in the air is carried along if the body outruns it.
          const far = Math.hypot(leg.x-leg.coxaX, leg.y-leg.coxaY);
          if (far > stretch*.98) { leg.x = leg.coxaX+(leg.x-leg.coxaX)*stretch*.98/far; leg.y = leg.coxaY+(leg.y-leg.coxaY)*stretch*.98/far; }
        }
      }
      leg.off = Math.hypot(leg.x-leg.restX, leg.y-leg.restY);
      // A foot placed ahead on purpose is fine; the body is about to pass over it.
      if (body.speed > 60*s && (leg.x-leg.restX)*body.vx+(leg.y-leg.restY)*body.vy > 0) leg.off *= .5;
      if (leg.t === 1) need[leg.group] = Math.max(need[leg.group], leg.off);
    }
    // One group swings at a time; the group that is further behind goes first.
    const group = need[0] >= need[1] ? 0 : 1;
    if (!swinging[0] && !swinging[1] && need[group] > STEP_AT*s) {
      let order = 0;
      for (const leg of legs) if (leg.group === group && leg.off > STEP_AT*s*.4) startStep(leg, order++*.003);
    }
    // Safety: a leg about to over-stretch steps even if it is not its turn.
    for (const leg of legs) if (leg.t === 1 && Math.hypot(leg.x-leg.coxaX, leg.y-leg.coxaY) > stretch*.97) { startStep(leg, 0); api.debug.forced++; }
  }

  // ---------- Reading: beams and highlights ----------
  function touch(cell) { if (cell.glow <= 0) glowing.push(cell); cell.glow = 1; cell.readAt = time; }
  function read(dt) {
    if (time > nextRead) {
      nextRead = time+.16+Math.random()*.2;
      const radius = 165*api.size; let best = null, score = Infinity;
      if (beams.length < 4) for (const cell of cellsNear(body.x, body.y, radius)) {
        const distance = Math.hypot(cell.cx-body.x, cell.cy-body.y);
        if (distance < 45*api.size || distance > radius || time-cell.readAt < 2.6) continue;
        const value = distance*(.5+Math.random())*(cell.hot ? .55 : 1);
        if (value < score) { score = value; best = cell; }
      }
      if (best) { best.readAt = time; beams.push({cell:best, age:0, hit:false}); }
    }
    for (let i = beams.length-1; i >= 0; i--) {
      const beam = beams[i]; beam.age += dt;
      if (!beam.hit && beam.age > .14) { beam.hit = true; touch(beam.cell); }
      if (beam.age > .85) beams.splice(i, 1);
    }
    for (let i = glowing.length-1; i >= 0; i--) {
      const cell = glowing[i]; cell.glow -= dt/FADE;
      if (cell.glow <= 0) { cell.glow = 0; glowing.splice(i, 1); }
    }
  }

  // ---------- Drawing: only the area used by the last frame is cleared ----------
  let dirty = null, next = null;
  function mark(x, y, pad) {
    if (x-pad < next.l) next.l = x-pad; if (x+pad > next.r) next.r = x+pad;
    if (y-pad < next.t) next.t = y-pad; if (y+pad > next.b) next.b = y+pad;
  }
  function draw() {
    const s = api.size;
    if (clearAll || !dirty) { ctx.setTransform(1,0,0,1,0,0); ctx.clearRect(0, 0, canvas.width, canvas.height); clearAll = false; }
    ctx.setTransform(dpr, 0, 0, dpr, -view.x*dpr, -view.y*dpr);
    if (dirty) ctx.clearRect(dirty.l, dirty.t, dirty.r-dirty.l, dirty.b-dirty.t);
    next = {l:Infinity, t:Infinity, r:-Infinity, b:-Infinity};

    ctx.font = font; ctx.textBaseline = 'alphabetic'; ctx.lineWidth = 1.25;
    for (const cell of glowing) {
      if (cell.y+cell.h < view.y || cell.y > view.y+view.h) continue;
      const x = cell.x-4, y = cell.y-1, w = cell.w+8, h = cell.h+2;
      ctx.globalAlpha = ease(Math.min(1, cell.glow*1.25));
      if (cell.hot) { ctx.fillStyle = COLOR.hot; ctx.fillRect(x, y, w, h); ctx.fillStyle = COLOR.ink; ctx.fillText(cell.text, cell.x, cell.y+ascent); }
      else { ctx.strokeStyle = COLOR.line; ctx.strokeRect(x, y, w, h); }
      mark(x, y, 3); mark(x+w, y+h, 3);
    }
    ctx.strokeStyle = ctx.fillStyle = COLOR.line; ctx.lineWidth = 1;
    for (const {cell, age} of beams) {
      const grow = ease(Math.min(1, age/.14)), tx = clamp(body.x, cell.x-4, cell.x+cell.w+4), ty = clamp(body.y, cell.y-1, cell.y+cell.h+1);
      const x = body.x+(tx-body.x)*grow, y = body.y+(ty-body.y)*grow;
      ctx.globalAlpha = .85*(1-ease(clamp((age-.45)/.4, 0, 1)));
      ctx.beginPath(); ctx.moveTo(body.x, body.y); ctx.lineTo(x, y); ctx.stroke();
      ctx.fillRect(x-1.5, y-1.5, 3, 3); mark(x, y, 4);
    }
    ctx.globalAlpha = 1;

    // Inverse kinematics: the knee position follows from the two bone lengths (law of cosines).
    const a = FEMUR*s, b = TIBIA*s;
    ctx.strokeStyle = COLOR.leg; ctx.lineWidth = Math.max(1, 1.4*s); ctx.lineJoin = 'round'; ctx.beginPath();
    for (const leg of legs) {
      const dx = leg.x-leg.coxaX, dy = leg.y-leg.coxaY, distance = Math.hypot(dx, dy) || .001, d = clamp(distance, Math.abs(a-b)+1, a+b-.5);
      const along = (a*a-b*b+d*d)/(2*d), out = Math.sqrt(Math.max(0, a*a-along*along))*leg.bend, ux = dx/distance, uy = dy/distance;
      leg.kneeX = leg.coxaX+ux*along+uy*out; leg.kneeY = leg.coxaY+uy*along-ux*out;
      ctx.moveTo(leg.baseX, leg.baseY); ctx.lineTo(leg.coxaX, leg.coxaY); ctx.lineTo(leg.kneeX, leg.kneeY); ctx.lineTo(leg.x, leg.y);
      mark(leg.x, leg.y, 5*s+2); mark(leg.kneeX, leg.kneeY, 5*s+2); mark(leg.coxaX, leg.coxaY, 5*s+2);
    }
    ctx.stroke();
    ctx.fillStyle = COLOR.joint; ctx.beginPath();
    const dot = (x, y, r) => { ctx.moveTo(x+r, y); ctx.arc(x, y, r, 0, 6.2832); };
    for (const leg of legs) { dot(leg.coxaX, leg.coxaY, 1.3*s); dot(leg.kneeX, leg.kneeY, 1.9*s); dot(leg.x, leg.y, (leg.t < 1 ? 1.8 : 2.4)*s); }
    ctx.fill();

    ctx.save(); ctx.translate(body.x, body.y); ctx.rotate(body.angle); ctx.scale(s, s);
    ctx.fillStyle = COLOR.body; ctx.strokeStyle = COLOR.edge; ctx.lineWidth = 1;
    ctx.fillRect(-14, -7.5, 28, 15); ctx.strokeRect(-14, -7.5, 28, 15);
    ctx.fillStyle = COLOR.eye; ctx.beginPath(); ctx.arc(7.5, 0, 2.6, 0, 6.2832); ctx.fill(); ctx.restore();
    mark(body.x, body.y, 20*s);
    dirty = next;
  }

  // ---------- One loop, delta time ----------
  const stats = {since:0, frames:0, work:0, worst:0};
  function tick(now) {
    frame = requestAnimationFrame(tick);
    const started = performance.now(), elapsed = last ? (now-last)/1000 : 0; last = now;
    // Long gaps are clamped, then split into small steps, so a slow frame never causes a jump.
    let left = Math.min(elapsed, .05);
    while (left > 1e-4) { const dt = Math.min(left, 1/60); left -= dt; time += dt; moveBody(dt); moveLegs(dt); read(dt); }
    draw();
    const work = performance.now()-started;
    stats.frames++; stats.work += work; if (elapsed > stats.worst) stats.worst = elapsed;
    if (!stats.since) { stats.since = now; stats.frames = 0; }
    else if (now-stats.since >= 500) {
      api.fps = stats.frames*1000/(now-stats.since); api.work = stats.work/stats.frames;
      onStats?.(`${api.fps.toFixed(0)} fps\n${api.work.toFixed(2)} ms script/frame\n${(stats.worst*1000).toFixed(0)} ms longest gap\n${dpr}x canvas`);
      slowPeriods = api.fps < 52 ? slowPeriods+1 : 0;
      if (slowPeriods === 3 && dpr > 1) { maxRatio = dpr > 1.5 ? 1.5 : 1; slowPeriods = 0; fitCanvas(); }
      stats.since = now; stats.frames = 0; stats.work = 0; stats.worst = 0;
    }
  }
  function run() {
    const wanted = api.enabled && !document.hidden;
    if (wanted && !frame) { last = 0; stats.since = slowPeriods = 0; stats.work = stats.worst = 0; frame = requestAnimationFrame(tick); }
    if (!wanted && frame) { cancelAnimationFrame(frame); frame = 0; }
  }
  function setEnabled(on) {
    api.enabled = Boolean(on); run();
    if (!on) { ctx.setTransform(1,0,0,1,0,0); ctx.clearRect(0, 0, canvas.width, canvas.height); dirty = null; onStats?.('spider off'); }
  }

  // ---------- Events ----------
  addEventListener('pointermove', event => {
    // Ignore tiny jitter so a resting hand still counts as "still".
    if (mouse.inside && Math.hypot(event.clientX-mouse.clientX, event.clientY-mouse.clientY) < 2) return;
    mouse.clientX = event.clientX; mouse.clientY = event.clientY; mouse.x = event.clientX+view.x; mouse.y = event.clientY+view.y;
    mouse.inside = true; mouse.movedAt = time;
  }, {passive:true});
  document.documentElement.addEventListener('pointerleave', () => { mouse.inside = false; });
  let timer = 0;
  const remeasure = () => { clearTimeout(timer); timer = setTimeout(measure, 80); };
  addEventListener('scroll', event => {
    if (event.target !== document) return remeasure();          // a scrolling box moved its cells
    view.x = scrollX; view.y = scrollY; clearAll = true;        // the page moved: cached cells are still valid
    mouse.x = mouse.clientX+view.x; mouse.y = mouse.clientY+view.y;
  }, {passive:true, capture:true});
  addEventListener('resize', remeasure);
  document.addEventListener('visibilitychange', run);
  document.fonts?.ready.then(measure);

  measure();
  body.x = view.x+view.w*.5; body.y = view.y+view.h*.45; body.angle = -.4;
  for (const leg of legs) {
    leg.x = leg.toX = body.x+Math.cos(body.angle+leg.angle)*leg.reach; leg.y = leg.toY = body.y+Math.sin(body.angle+leg.angle)*leg.reach;
  }
  return api;
}
