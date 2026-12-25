'use strict';
/*
 * Crawler spider: a canvas overlay that walks over table cells and "reads" them.
 * Plain JavaScript + Canvas 2D. All positions are in page (document) coordinates,
 * so planted feet stay on their cell while the page scrolls.
 *
 *   const spider = createSpider({cells: 'td', describe: element => 'SCANNING'});
 *   spider.setEnabled(false); spider.size = 1.2; spider.speed = 0.8;
 */
function createSpider({cells: selector, describe = () => 'SCANNING', onStats = null}) {
  const COLOR = {leg:'#ff2846', core:'#ff8b98', neon:'#3dffa2', body:'#07090b', eye:'#ffc21a', hot:'#ff9a2e'};
  const MAX_SPEED = 460, WANDER_SPEED = 95, MAX_TURN = 4.5;    // px/s, px/s, rad/s at size and speed 1
  const COXA = 13, FEMUR = 40, TIBIA = 47;                      // leg segment lengths at size 1
  const STEP_AT = 17;                                           // a foot this far from its rest point wants to step
  const STILL_AFTER = 1.3, FADE = 2;                            // seconds
  const SPAN = 165, SPAN_SHARE = .2, SPAN_MIN = 190, SPAN_MAX = 460;  // leg span at scale 1; share of window width; limits in px
  const STAND_OFF = 30;                                         // stops short of the pointer so the body does not cover it
  const LABEL_FONT = '700 10px Consolas, "Liberation Mono", monospace';
  const GRID = 120;                                             // lookup grid for cells, px

  const SHAPE = {
    head:new Path2D('M20 -4.5 L20 4.5 L13 9.5 L1 10 L-7 5 L-7 -5 L1 -10 L13 -9.5 Z'),
    abdomen:new Path2D('M-7 -4.5 L-14 -12.5 L-25 -14.5 L-36 -9 L-42 0 L-36 9 L-25 14.5 L-14 12.5 L-7 4.5 Z'),
    hourglass:new Path2D('M-19 -4.5 L-19 4.5 L-25 0 Z M-31 -4.5 L-31 4.5 L-25 0 Z'),
    fangs:new Path2D('M19 -6 L26 -6.5 L31 -1.5 L25 -3.5 L19 -2.5 Z M19 6 L26 6.5 L31 1.5 L25 3.5 L19 2.5 Z'),
  };

  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:10';
  document.body.append(canvas);
  const ctx = canvas.getContext('2d');

  const clamp = (value, low, high) => value < low ? low : value > high ? high : value;
  const ease = t => t*t*(3-2*t);
  const scale = () => fit*api.size;                             // automatic size times the Size slider
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

  // ---------- Cached layout. Only measure() and the event handlers read the DOM, never the frame loop. ----------
  let cells = [], grid = new Map(), view = {x:0, y:0, w:0, h:0}, dpr = 1;
  const widths = {};
  let glowing = [], beams = [], clearAll = true, fit = 1;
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
    fit = clamp(view.w*SPAN_SHARE, SPAN_MIN, SPAN_MAX)/SPAN;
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
      const cell = {element, label:describe(element), hot:'hot' in element.dataset, right:getComputedStyle(element).textAlign === 'right', read:old?.read || false, x:box.left+view.x, y:box.top+view.y, w:box.width, h:box.height, glow:old?.glow || 0, readAt:old?.readAt ?? -9};
      cell.cx = cell.x+cell.w/2; cell.cy = cell.y+cell.h/2;
      cells.push(cell);
      for (let gx = Math.floor(cell.x/GRID); gx <= Math.floor((cell.x+cell.w)/GRID); gx++) {
        const key = gx*10000+Math.floor(cell.cy/GRID);
        if (grid.has(key)) grid.get(key).push(cell); else grid.set(key, [cell]);
      }
    }
    ctx.font = LABEL_FONT;
    for (const cell of cells) cell.labelWidth = widths[cell.label] ??= ctx.measureText(cell.label).width;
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
  const api = {size:1, speed:1, seeThrough:true, enabled:false, setEnabled, measure, get scale() { return scale(); }};
  const body = {x:0, y:0, vx:0, vy:0, angle:0, spin:0, speed:0};
  const mouse = {x:0, y:0, clientX:0, clientY:0, inside:false, movedAt:-9};
  const goal = {x:0, y:0, restUntil:0, set:false};
  let time = 0, nextRead = 0, last = 0, frame = 0;
  // Hips along the body, rest direction from the heading (degrees), rest distance, and knee side.
  const PLAN = [[12,34,82,1], [6,70,74,1], [0,110,74,-1], [-5,144,84,-1]];
  const legs = [];
  for (const side of [-1,1]) PLAN.forEach(([hip,degrees,reach,knee], index) => legs.push({
    side, hipX:hip, hipY:side*7.5, angle:side*degrees*Math.PI/180, reach, bend:knee*side,
    group:(index+(side > 0 ? 0 : 1))%2,                         // neighbours and opposite legs alternate
    x:0, y:0, fromX:0, fromY:0, toX:0, toY:0, t:1, duration:.1, restX:0, restY:0, cell:null,
  }));
  api.debug = {body, legs, get cells() { return cells; }, get beams() { return beams; }, get glowing() { return glowing; }, get time() { return time; }, reach:() => (COXA+FEMUR+TIBIA)*scale(), maxSpeed:() => limit(), forced:0};

  // Legs can only cover so much ground per step, so a small spider also has a lower top speed.
  function limit() { return Math.min(MAX_SPEED*api.speed, 520*scale()); }

  // ---------- Body: seek the target with acceleration, a speed cap and a turn-rate cap ----------
  function chooseTarget() {
    if (mouse.inside && time-mouse.movedAt < STILL_AFTER) { goal.set = false; return limit(); }
    const arrived = Math.hypot(goal.x-body.x, goal.y-body.y) < 12*scale();
    const outside = goal.y < view.y+60 || goal.y > view.y+view.h-20;
    if (goal.set && arrived && !goal.restUntil) goal.restUntil = time+.5+Math.random()*1.1;
    if (!goal.set || outside || goal.restUntil && time > goal.restUntil) {
      let choice = null; const stroll = Math.max(190, 120*scale());
      for (let i = 0; i < 14 && cells.length; i++) {
        const cell = cells[Math.floor(Math.random()*cells.length)], distance = Math.hypot(cell.cx-body.x, cell.cy-body.y);
        if (cell.cy < view.y+80 || cell.cy > view.y+view.h-40 || cell.cx > view.x+view.w) continue;
        if (!choice || Math.abs(distance-stroll) < choice.score) choice = {cell, score:Math.abs(distance-stroll)};
      }
      if (choice) { goal.x = choice.cell.cx; goal.y = choice.cell.cy; goal.set = true; goal.restUntil = 0; }
    }
    return Math.min(WANDER_SPEED*Math.max(1, scale()*.75)*api.speed, limit());
  }
  function moveBody(dt) {
    let top = chooseTarget();
    const x = goal.set ? goal.x : mouse.x, y = goal.set ? goal.y : mouse.y;
    // After a long scroll it walks back at full speed instead of the slow wander.
    if (body.y < view.y-60 || body.y > view.y+view.h+60) top = limit();
    const dx = x-body.x, dy = y-body.y, distance = Math.hypot(dx, dy);
    // Slow down for sharp turns, like a real animal, instead of sliding sideways.
    const aligned = distance ? (dx*Math.cos(body.angle)+dy*Math.sin(body.angle))/distance : 1;
    const gap = goal.set ? distance : distance-STAND_OFF*scale();
    const wanted = gap < 5 ? 0 : Math.min(top*(.22+.78*Math.max(0, aligned)), gap*4.5);
    const blend = 1-Math.exp(-7*dt), pull = distance ? wanted/distance : 0;
    body.vx += (dx*pull-body.vx)*blend; body.vy += (dy*pull-body.vy)*blend;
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
    const s = scale(), radius = 20*s;
    let best = null, bestDistance = radius;
    for (const cell of cellsNear(x, y, radius)) {
      const px = clamp(x, cell.x+2, cell.x+cell.w-2), py = clamp(y, cell.y+3, cell.y+cell.h-3), distance = Math.hypot(px-x, py-y);
      if (distance < bestDistance) { bestDistance = distance; best = cell; leg.toX = px; leg.toY = py; }
    }
    if (!best) { leg.toX = x; leg.toY = y; }
    leg.cell = best;
  }
  function startStep(leg, delay) {
    const s = scale();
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
    const s = scale(), cos = Math.cos(body.angle), sin = Math.sin(body.angle), stretch = (FEMUR+TIBIA)*s;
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
        if (leg.t === 1) { leg.x = leg.toX; leg.y = leg.toY; if (leg.cell) touch(leg.cell, false); }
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
  // A foot only marks a value faintly; a reading line gives it the full frame and label.
  function touch(cell, read) {
    if (cell.glow > 0 && cell.read && !read) return;
    if (cell.glow <= 0) glowing.push(cell);
    cell.glow = read ? 1 : .5; cell.read = read; if (read) cell.readAt = time;
  }
  function read(dt) {
    if (time > nextRead) {
      nextRead = time+.2+Math.random()*.22;
      const radius = 135*scale(); let best = null, score = Infinity;
      if (beams.length < 4) for (const cell of cellsNear(body.x, body.y, radius)) {
        const distance = Math.hypot(cell.cx-body.x, cell.cy-body.y);
        if (distance < 40*scale() || distance > radius || time-cell.readAt < 3.2) continue;
        const value = distance*(.5+Math.random())*(cell.hot ? .55 : 1);
        if (value < score) { score = value; best = cell; }
      }
      if (best) { best.readAt = time; beams.push({cell:best, age:0, hit:false}); }
    }
    for (let i = beams.length-1; i >= 0; i--) {
      const beam = beams[i]; beam.age += dt;
      if (!beam.hit && beam.age > .14) { beam.hit = true; touch(beam.cell, true); }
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
    const s = scale();
    if (clearAll || !dirty) { ctx.setTransform(1,0,0,1,0,0); ctx.clearRect(0, 0, canvas.width, canvas.height); clearAll = false; }
    ctx.setTransform(dpr, 0, 0, dpr, -view.x*dpr, -view.y*dpr);
    if (dirty) ctx.clearRect(dirty.l, dirty.t, dirty.r-dirty.l, dirty.b-dirty.t);
    next = {l:Infinity, t:Infinity, r:-Infinity, b:-Infinity};

    ctx.font = LABEL_FONT; ctx.textBaseline = 'alphabetic'; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
    for (const cell of glowing) {
      if (cell.y+cell.h < view.y || cell.y-14 > view.y+view.h) continue;
      const strength = ease(Math.min(1, cell.glow*2)), color = cell.hot ? COLOR.hot : COLOR.neon;
      // The frame closes in on the value, like a lock-on.
      const open = cell.read ? 9*(1-ease(clamp((1-cell.glow)*FADE/.2, 0, 1))) : 0;
      const l = cell.x-5-open, t = cell.y-open, r = cell.x+cell.w+5+open, b = cell.y+cell.h+open, arm = 6;
      ctx.strokeStyle = ctx.fillStyle = color;
      if (cell.read) { ctx.globalAlpha = strength*(cell.hot ? .3 : .1); ctx.fillRect(l, t, r-l, b-t); }
      ctx.beginPath();
      ctx.moveTo(l, t+arm); ctx.lineTo(l, t); ctx.lineTo(l+arm, t); ctx.moveTo(r-arm, t); ctx.lineTo(r, t); ctx.lineTo(r, t+arm);
      ctx.moveTo(r, b-arm); ctx.lineTo(r, b); ctx.lineTo(r-arm, b); ctx.moveTo(l+arm, b); ctx.lineTo(l, b); ctx.lineTo(l, b-arm);
      if (cell.read) { ctx.globalAlpha = strength*.25; ctx.lineWidth = 5; ctx.stroke(); }
      ctx.globalAlpha = strength*(cell.read ? 1 : .55); ctx.lineWidth = cell.read ? 2 : 1; ctx.stroke();
      mark(l, t-12, 4); mark(r, b, 4);
      if (cell.read) {                                          // the label sits in the gap between two rows of text
        const x = cell.right ? cell.x+cell.w+5-cell.labelWidth : cell.x-5;
        ctx.fillText(cell.label, x, cell.y-3); mark(x, t, 4); mark(x+cell.labelWidth, t, 4);
      }
    }

    const cos = Math.cos(body.angle), sin = Math.sin(body.angle), eyeX = body.x+cos*17*s, eyeY = body.y+sin*17*s;
    ctx.strokeStyle = ctx.fillStyle = COLOR.neon;
    for (const {cell, age} of beams) {
      const grow = ease(Math.min(1, age/.14)), tx = clamp(eyeX, cell.x-5, cell.x+cell.w+5), ty = clamp(eyeY, cell.y, cell.y+cell.h);
      const x = eyeX+(tx-eyeX)*grow, y = eyeY+(ty-eyeY)*grow, strength = 1-ease(clamp((age-.45)/.4, 0, 1));
      ctx.beginPath(); ctx.moveTo(eyeX, eyeY); ctx.lineTo(x, y);
      ctx.globalAlpha = .16*strength; ctx.lineWidth = 6; ctx.stroke();
      ctx.globalAlpha = .9*strength; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillRect(x-2.5, y-2.5, 5, 5); mark(x, y, 6);
    }

    // Inverse kinematics: the knee position follows from the two bone lengths (law of cosines).
    const boneA = FEMUR*s, boneB = TIBIA*s;
    for (const leg of legs) {
      const dx = leg.x-leg.coxaX, dy = leg.y-leg.coxaY, distance = Math.hypot(dx, dy) || .001, d = clamp(distance, Math.abs(boneA-boneB)+1, boneA+boneB-.5);
      const along = (boneA*boneA-boneB*boneB+d*d)/(2*d), out = Math.sqrt(Math.max(0, boneA*boneA-along*along))*leg.bend, ux = dx/distance, uy = dy/distance;
      leg.kneeX = leg.coxaX+ux*along+uy*out; leg.kneeY = leg.coxaY+uy*along-ux*out;
      mark(leg.x, leg.y, 8*s); mark(leg.kneeX, leg.kneeY, 8*s); mark(leg.coxaX, leg.coxaY, 8*s);
    }
    const see = api.seeThrough;
    // Glow is faked: the same lines again, wider and fainter, under the solid shape.
    ctx.lineCap = 'round'; ctx.strokeStyle = COLOR.leg;
    for (const [extra, alpha] of [[8,.1], [3.5,.2]]) {
      ctx.globalAlpha = alpha;
      const segment = (width, x1, y1, x2, y2) => {
        ctx.lineWidth = (width+extra)*s; ctx.beginPath();
        for (const leg of legs) { ctx.moveTo(leg[x1], leg[y1]); ctx.lineTo(leg[x2], leg[y2]); }
        ctx.stroke();
      };
      segment(4, 'baseX', 'baseY', 'coxaX', 'coxaY'); segment(3, 'coxaX', 'coxaY', 'kneeX', 'kneeY'); segment(1.6, 'kneeX', 'kneeY', 'x', 'y');
    }
    // Solid legs: each segment is a four-sided shape, wide at the hip and narrow at the foot.
    const taper = (x1, y1, w1, x2, y2, w2) => {
      const length = Math.hypot(x2-x1, y2-y1) || 1, nx = -(y2-y1)/length*s/2, ny = (x2-x1)/length*s/2;
      ctx.moveTo(x1+nx*w1, y1+ny*w1); ctx.lineTo(x2+nx*w2, y2+ny*w2); ctx.lineTo(x2-nx*w2, y2-ny*w2); ctx.lineTo(x1-nx*w1, y1-ny*w1); ctx.closePath();
    };
    ctx.globalAlpha = see ? .82 : 1; ctx.fillStyle = COLOR.leg; ctx.beginPath();
    for (const leg of legs) {
      taper(leg.baseX, leg.baseY, 5.4, leg.coxaX, leg.coxaY, 4.6); taper(leg.coxaX, leg.coxaY, 4.6, leg.kneeX, leg.kneeY, 3); taper(leg.kneeX, leg.kneeY, 3, leg.x, leg.y, .9);
    }
    ctx.fill();
    ctx.strokeStyle = COLOR.core; ctx.lineWidth = .7*s; ctx.globalAlpha = .8; ctx.beginPath();
    for (const leg of legs) { ctx.moveTo(leg.baseX, leg.baseY); ctx.lineTo(leg.coxaX, leg.coxaY); ctx.lineTo(leg.kneeX, leg.kneeY); }
    ctx.stroke();

    const dot = (x, y, r) => { ctx.moveTo(x+r, y); ctx.arc(x, y, r, 0, 6.2832); };
    ctx.fillStyle = COLOR.neon;
    for (const [grow, alpha] of [[2.1,.18], [1,1]]) {
      ctx.globalAlpha = alpha; ctx.beginPath();
      for (const leg of legs) { dot(leg.coxaX, leg.coxaY, 2.1*s*grow); dot(leg.kneeX, leg.kneeY, 2.8*s*grow); dot(leg.x, leg.y, (leg.t < 1 ? 1.9 : 2.5)*s*grow); }
      ctx.fill();
    }

    // Body, in its own coordinates: x points forward.
    ctx.save(); ctx.translate(body.x, body.y); ctx.rotate(body.angle); ctx.scale(s, s); ctx.lineJoin = 'round';
    const outline = (path, color, width) => {
      ctx.strokeStyle = color;
      ctx.globalAlpha = .12; ctx.lineWidth = width+6; ctx.stroke(path);
      ctx.globalAlpha = .25; ctx.lineWidth = width+2.5; ctx.stroke(path);
      ctx.globalAlpha = 1; ctx.lineWidth = width; ctx.stroke(path);
    };
    ctx.fillStyle = COLOR.body; ctx.globalAlpha = see ? .28 : .94; ctx.fill(SHAPE.abdomen); ctx.fill(SHAPE.head);
    outline(SHAPE.abdomen, COLOR.neon, 1.3); outline(SHAPE.head, COLOR.neon, 1.3);
    ctx.globalAlpha = see ? .4 : .95; ctx.fillStyle = COLOR.leg; ctx.fill(SHAPE.hourglass);
    outline(SHAPE.fangs, COLOR.leg, .6); ctx.fillStyle = COLOR.core; ctx.fill(SHAPE.fangs);
    ctx.fillStyle = COLOR.eye;
    for (const [r, alpha] of [[5.5,.14], [3.6,.3], [2,1]]) { ctx.globalAlpha = alpha; ctx.beginPath(); dot(14, 3.6, r); dot(14, -3.6, r); ctx.fill(); }
    ctx.restore(); ctx.globalAlpha = 1;
    mark(body.x, body.y, 48*s);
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
      slowPeriods = api.fps < 56 ? slowPeriods+1 : 0;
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
