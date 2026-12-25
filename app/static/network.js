'use strict';
// Decorative background: slowly drifting dots, joined by faint lines when they are close.
// It is separate from app.js: it reads no dashboard data, and the dashboard works without it.
(() => {
  const canvas = document.getElementById('network'), button = document.getElementById('network-toggle');
  const ctx = canvas.getContext('2d'); if (!ctx) { button.hidden = true; return; }
  const LINK = 135, CURSOR_LINK = 180;               // longest line in px: dot to dot, dot to cursor
  const AREA_PER_DOT = 11000, MIN_DOTS = 30, MAX_DOTS = 170;
  const SHADES = 5;                                  // lines are drawn in a few shades, one path per shade
  const STORAGE_KEY = 'background-animation';
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const color = getComputedStyle(document.documentElement).getPropertyValue('--network').trim();
  const cursor = {x:0,y:0,inside:false,strength:0};
  let dots = [], width = 0, height = 0, frame = 0, previous = 0, enabled = true;

  // Private browsing can block storage. The button still works, but the choice is not remembered.
  try { enabled = localStorage.getItem(STORAGE_KEY) !== 'off'; } catch { /* keep the default */ }

  function newDot() {
    const angle = Math.random()*Math.PI*2, speed = 5+Math.random()*9;   // px per second
    return {x:Math.random()*width,y:Math.random()*height,vx:Math.cos(angle)*speed,vy:Math.sin(angle)*speed,radius:1.2+Math.random()*1.2};
  }
  function resize() {
    const oldWidth = width || innerWidth, oldHeight = height || innerHeight, ratio = Math.min(devicePixelRatio || 1,2);
    width = innerWidth; height = innerHeight;
    canvas.width = Math.round(width*ratio); canvas.height = Math.round(height*ratio);
    ctx.setTransform(ratio,0,0,ratio,0,0);
    for (const dot of dots) { dot.x *= width/oldWidth; dot.y *= height/oldHeight; }
    const count = Math.round(Math.min(MAX_DOTS,Math.max(MIN_DOTS,width*height/AREA_PER_DOT)));
    dots.length = Math.min(dots.length,count);
    while (dots.length < count) dots.push(newDot());
  }
  function move(seconds) {
    for (const dot of dots) {
      dot.x += dot.vx*seconds; dot.y += dot.vy*seconds;
      if (dot.x < 0 || dot.x > width) { dot.vx = Math.abs(dot.vx)*(dot.x < 0 ? 1 : -1); dot.x = Math.min(width,Math.max(0,dot.x)); }
      if (dot.y < 0 || dot.y > height) { dot.vy = Math.abs(dot.vy)*(dot.y < 0 ? 1 : -1); dot.y = Math.min(height,Math.max(0,dot.y)); }
    }
    // Lines to the cursor fade in and out instead of appearing at once.
    cursor.strength += ((cursor.inside ? 1 : 0)-cursor.strength)*Math.min(1,seconds*5);
  }
  function drawLines(from,targets,limit,shades,first = 0) {
    for (let index = first; index < targets.length; index++) {
      const to = targets[index], dx = to.x-from.x, dy = to.y-from.y, squared = dx*dx+dy*dy;
      if (squared >= limit*limit) continue;
      const path = shades[Math.floor((1-Math.sqrt(squared)/limit)*SHADES)] || shades[SHADES-1];
      path.moveTo(from.x,from.y); path.lineTo(to.x,to.y);
    }
  }
  function strokeShades(shades,opacity) {
    shades.forEach((path,index) => { ctx.globalAlpha = opacity*(index+1)/SHADES; ctx.stroke(path); });
  }
  const newShades = () => Array.from({length:SHADES},() => new Path2D());
  function draw() {
    ctx.clearRect(0,0,width,height);
    ctx.strokeStyle = ctx.fillStyle = color; ctx.lineWidth = 1;
    const links = newShades();
    dots.forEach((dot,index) => drawLines(dot,dots,LINK,links,index+1));
    strokeShades(links,.55);
    if (cursor.strength > .01) {
      const cursorLinks = newShades();
      drawLines(cursor,dots,CURSOR_LINK,cursorLinks);
      strokeShades(cursorLinks,.7*cursor.strength);
    }
    ctx.globalAlpha = .95; ctx.beginPath();
    for (const dot of dots) { ctx.moveTo(dot.x+dot.radius,dot.y); ctx.arc(dot.x,dot.y,dot.radius,0,Math.PI*2); }
    ctx.fill();
  }
  function tick(now) {
    move(Math.min(.05,(now-previous)/1000)); previous = now;    // no jump after a slow frame
    draw(); frame = requestAnimationFrame(tick);
  }
  // The one place that decides what runs: off, a still picture, paused, or moving.
  function update() {
    cancelAnimationFrame(frame);
    const state = !enabled ? 'off' : reducedMotion.matches ? 'still' : document.hidden ? 'paused' : 'running';
    canvas.dataset.state = state; canvas.hidden = !enabled;
    button.setAttribute('aria-checked',String(enabled));
    button.querySelector('.switch-state').textContent = {off:'Off',still:'Still'}[state] || 'On';
    if (state === 'still') { cursor.strength = 0; draw(); }
    if (state === 'running') { previous = performance.now(); frame = requestAnimationFrame(tick); }
  }

  button.addEventListener('click',() => {
    enabled = !enabled;
    try { localStorage.setItem(STORAGE_KEY,enabled ? 'on' : 'off'); } catch { /* not remembered */ }
    update();
  });
  window.addEventListener('resize',() => { resize(); if (canvas.dataset.state !== 'off') draw(); });
  window.addEventListener('pointermove',event => {
    if (event.pointerType !== 'mouse') return;
    cursor.x = event.clientX; cursor.y = event.clientY; cursor.inside = true;
  },{passive:true});
  document.documentElement.addEventListener('pointerleave',() => { cursor.inside = false; });
  document.addEventListener('visibilitychange',update);
  reducedMotion.addEventListener('change',update);
  resize(); update();
})();
