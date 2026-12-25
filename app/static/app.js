'use strict';

// Same-origin UI. Untrusted event fields and notes are always escaped or assigned as text.
const paths = {
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  shield: 'M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3z M12 8v5 M12 16h.01',
  events: 'M4 5h16 M4 10h16 M4 15h10 M4 20h10 M18 15v6 M15 18h6',
  rules: 'M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6',
  report: 'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h7',
  upload: 'M12 16V3 M7 8l5-5 5 5 M4 16v5h16v-5',
  download: 'M12 3v13 M7 11l5 5 5-5 M4 17v4h16v-4',
  code: 'M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18',
  refresh: 'M20 7a9 9 0 10 1 10 M20 3v6h-6',
  close: 'M6 6l12 12 M6 18L18 6',
  arrow: 'M4 12h16 M15 7l5 5-5 5',
  back: 'M20 12H4 M9 7l-5 5 5 5',
  source: 'M12 2a10 10 0 100 20 10 10 0 000-20z M2 12h20 M12 2c6 5 6 15 0 20 M12 2c-6 5-6 15 0 20',
  user: 'M12 3a4 4 0 100 8 4 4 0 000-8z M4 21v-3a8 8 0 0116 0v3',
  host: 'M3 4h18v13H3z M8 21h8 M12 17v4',
  service: 'M12 3l9 5-9 5-9-5 9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  check: 'M4 12l5 5L20 6',
  search: 'M10 3a7 7 0 100 14 7 7 0 000-14z M15 15l6 6',
  info: 'M12 2a10 10 0 100 20 10 10 0 000-20z M12 10v7 M12 6h.01',
};
const icon = name => `<svg class='icon' aria-hidden='true' viewBox='0 0 24 24'><path d='${paths[name] || paths.shield}'/></svg>`;
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number = value => Number(value || 0).toLocaleString('en-US');
const utcLabel = value => value ? new Date(value).toLocaleString('en-GB', {timeZone:'UTC',day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) : 'No events';
const severityBadge = severity => `<span class='badge ${escapeHTML(severity)}'><span class='severity-dot ${escapeHTML(severity)}'></span>${escapeHTML(severity)}</span>`;
const statusBadge = status => `<span class='status-badge ${escapeHTML(status)}'><span class='status-dot'></span>${escapeHTML(status)}</span>`;
const outcome = type => `<span class='event-outcome ${type === 'authentication_success' ? 'success' : 'failure'}'><span class='dot'></span>${type === 'authentication_success' ? 'Success' : 'Failure'}</span>`;
const attackHTML = (value, compact = false) => {
  const techniques = value?.mitre_attack || [];
  if (!techniques.length) return compact ? `<span class='attack-inline none'>No direct ATT&CK</span>` : `<div class='attack-row'><span class='attack-label'>MITRE ATT&CK</span><span class='attack-note'>${escapeHTML(value?.mitre_attack_note || 'No direct technique mapping.')}</span></div>`;
  const chips = techniques.map(technique => `<span class='attack-chip ${escapeHTML(technique.mapping || 'contextual')}'><strong>${escapeHTML(technique.id)}</strong>${compact ? '' : `<span>${escapeHTML(technique.name)}</span>`}</span>`).join('');
  return compact ? `<span class='attack-inline'>${chips}</span>` : `<div class='attack-row'><span class='attack-label'>MITRE ATT&CK</span><div class='attack-techniques'>${chips}</div><span class='attack-note'>${escapeHTML(value?.mitre_attack_note || '')}</span></div>`;
};
const selected = (a, b) => a === b ? ' selected' : '';
const pageSize = 25;
let meta, summary, charts = [], alertFilters = {}, alertOffset = 0, eventOffset = 0;
let eventQuery = '', eventType = '', renderRevision = 0, toastTimer;
const main = document.getElementById('main');

for (const target of document.querySelectorAll('[data-icon]')) target.innerHTML = icon(target.dataset.icon);
async function api(url, options = {}) {
  const response = await fetch(url, {...options, headers: {'X-SOC-Client':'dashboard', ...options.headers}});
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const error = await response.json();
      message = typeof error.detail === 'string' ? error.detail : (error.detail || []).map(e => `${(e.loc || []).join('.')}: ${e.msg}`).join('\n');
    } catch { /* Keep the HTTP error for unexpected non-JSON responses. */ }
    const failure = new Error(message); failure.status = response.status; throw failure;
  }
  return response.json();
}
function notify(message, isError = false) {
  const toast = document.getElementById('toast');
  toast.textContent = message; toast.className = `toast visible${isError ? ' error' : ''}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove('visible'), 6000);
}
function queryString(filters) {
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value !== '' && value !== null && value !== undefined) parameters.set(key, value);
  return parameters.toString();
}
function destroyCharts() { charts.forEach(chart => chart.destroy()); charts = []; }
function connect(connected) {
  document.getElementById('connection-label').textContent = connected ? 'SQLite connected' : 'Connection unavailable';
  document.getElementById('connection-label').classList.toggle('error', !connected);
}
function navigate(url) {
  history.pushState({}, '', url); document.getElementById('sidebar').classList.remove('open');
  document.getElementById('mobile-nav').setAttribute('aria-expanded','false');
  render(); window.scrollTo({top:0,behavior:'instant'});
}
function heading(eyebrow, title, subtitle, actions = '') {
  return `<div class='page-heading'><div><p class='eyebrow'>${eyebrow}</p><h1>${title}</h1><p class='subtitle'>${subtitle}</p></div><div class='heading-actions'>${actions}</div></div>`;
}
function importButton() { return `<button class='button primary' data-import>${icon('upload')}Import logs</button>`; }
function emptyState() {
  return `<div class='empty-state'><h2>No events loaded</h2><p>Load the synthetic demo dataset or import a synthetic CSV or JSON log file.</p><button class='button primary' data-import>Load synthetic events</button></div>`;
}
function alertTable(items) {
  return `<div class='table-scroll'><table><thead><tr><th>Severity</th><th>Detection / Rule</th><th>Source IP</th><th>Account</th><th>Last seen · UTC</th><th>Status</th><th><span class='muted'>Open</span></th></tr></thead><tbody>${items.length ? items.map(alert => `<tr><td>${severityBadge(alert.severity)}</td><td><a href='/alerts/${alert.id}' data-alert-id='${alert.id}' class='detection-link'>${escapeHTML(alert.rule_name)}</a><span class='detection-code'>${escapeHTML(alert.rule_id)} <span class='muted'>/</span> ${escapeHTML(alert.display_id)} · ${alert.evidence_count} events ${attackHTML(alert, true)}</span></td><td class='mono'>${escapeHTML(alert.source_ip)}</td><td>${escapeHTML(alert.username)}</td><td class='mono'>${utcLabel(alert.last_seen)}</td><td>${statusBadge(alert.status)}</td><td><a class='row-arrow' href='/alerts/${alert.id}' data-alert-id='${alert.id}' aria-label='Investigate ${escapeHTML(alert.display_id)}'>${icon('arrow')}</a></td></tr>`).join('') : `<tr><td colspan='7' class='table-empty'>No alerts match this query. Adjust or reset the filters.</td></tr>`}</tbody></table></div>`;
}
function pagination(total, offset, entity) {
  return `<div class='table-footer'><span>${total ? `${number(offset + 1)}–${number(Math.min(total, offset + pageSize))} of ${number(total)}` : '0 results'}</span><div class='pagination'><button class='button small ghost' data-page='${entity}' data-offset='${Math.max(0, offset - pageSize)}' ${offset === 0 ? 'disabled' : ''}>Previous</button><button class='button small ghost' data-page='${entity}' data-offset='${offset + pageSize}' ${offset + pageSize >= total ? 'disabled' : ''}>Next</button></div></div>`;
}
const utcStamp = value => new Date(value).toISOString().slice(0,19).replace('T',' ');
const spansDays = () => summary.events_over_time.length*summary.bucket_seconds > 86400;
// Time only for one-day data; month and day as well when the data covers more than a day.
const utcClock = value => utcStamp(value).slice(spansDays() ? 5 : 11);
const capital = value => value.charAt(0).toUpperCase() + value.slice(1);
const SEVERITIES = ['critical','high','medium','low'];

/* ---------- Overview: KPI cards, event timeline, alert queue, top lists ---------- */
function overviewHTML(alerts) {
  const s = summary;
  if (!s.total_events) return emptyState();
  const open = s.statuses.New + s.statuses.Investigating;
  // Severity totals cover every status, so say so once some cases are closed.
  const closedNote = s.statuses.Closed ? 'incl. closed' : '';
  const cards = [
    ['Critical alerts',s.severity.critical,closedNote,s.severity.critical ? 'critical' : ''],
    ['High alerts',s.severity.high,closedNote,''],
    ['Open alerts',open,`of ${number(s.total_alerts)}`,''],
    ['Failed logins',s.failed_logins,`${(s.failed_logins/s.total_events*100).toFixed(1)}%`,''],
    ['Total events',s.total_events,'',''],
    ['Source IPs',s.unique_sources,'',''],
  ];
  const kpis = cards.map(([label,value,note,kind]) => `<div class='ov-panel kpi ${kind}'><span class='kpi-label'>${label}</span><div><span class='kpi-value' data-stat='${label}'>${number(value)}</span>${note ? `<span class='kpi-note'>${note}</span>` : ''}</div></div>`).join('');
  const shown = alerts.items.length < open ? `first ${alerts.items.length} of ${number(open)} open` : `${number(open)} open`;
  return `<div class='ov-head'><h1>Overview</h1><span class='mono'>${utcStamp(s.first_event)} to ${utcStamp(s.last_event)} UTC</span></div>
    <div class='kpis'>${kpis}</div>
    ${timelineHTML(alerts.items)}
    <section class='ov-panel queue'><div class='ov-title'><h2>Alert queue</h2><span>${shown}, by severity then last seen</span></div>${queueHTML(alerts.items)}</section>
    <div class='top-lists'>${topListHTML('Top rules','alerts, top 5',s.alerts_by_rule.slice(0,5))}${topListHTML('Top source IPs','events, top 5',s.top_sources)}${topListHTML('Top accounts','failed logins, top 5',s.targeted_accounts)}</div>`;
}
function queueHTML(items) {
  const rows = items.map(alert => `<tr data-row='${alert.id}'><td class='sev ${escapeHTML(alert.severity)}'>${escapeHTML(capital(alert.severity))}</td><td class='mono'><a href='/alerts/${alert.id}' data-alert-id='${alert.id}'>${escapeHTML(alert.display_id)}</a></td><td class='mono'>${utcStamp(alert.last_seen)}</td><td class='mono dim'>${escapeHTML(alert.rule_id)}</td><td class='detection'>${escapeHTML(alert.rule_name)}</td><td class='mono'>${escapeHTML(alert.source_ip)}</td><td class='mono'>${escapeHTML(alert.username)}</td><td class='mono'>${escapeHTML(alert.hostname)}</td><td class='mono'>${escapeHTML(alert.service)}</td><td class='mono count'>${alert.evidence_count}</td><td class='mono dim'>${alert.mitre_attack.map(technique => escapeHTML(technique.id)).join(', ') || '–'}</td><td><span class='state ${escapeHTML(alert.status)}'>${escapeHTML(alert.status)}</span></td></tr>`).join('');
  return `<div class='queue-scroll' id='queue-scroll' tabindex='0' role='region' aria-label='Alert queue, scrollable'><table><thead><tr><th>Severity</th><th>ID</th><th>Last seen (UTC)</th><th>Rule ID</th><th>Detection</th><th>Source IP</th><th>Account</th><th>Host</th><th>Service</th><th class='count'>Events</th><th>ATT&amp;CK</th><th>Status</th></tr></thead><tbody>${rows || `<tr><td colspan='12'>No open alerts.</td></tr>`}</tbody></table></div>`;
}
function topListHTML(title, note, rows) {
  const largest = Math.max(1,...rows.map(row => row.count));
  return `<section class='ov-panel'><div class='ov-title'><h2>${title}</h2><span>${note}</span></div><table class='top-list'><tbody>${rows.map(row => `<tr><th scope='row' class='mono'>${escapeHTML(row.label)}</th><td class='bar-cell'><span class='bar ${escapeHTML(row.severity || '')}' data-share='${row.count/largest}'></span></td><td class='mono count'>${number(row.count)}</td></tr>`).join('')}</tbody></table></section>`;
}
function timelineHTML(items) {
  const s = summary;
  const lanes = SEVERITIES.filter(severity => items.some(alert => alert.severity === severity));
  const open = s.statuses.New + s.statuses.Investigating;
  const partial = items.length < open ? `markers: first ${items.length} of ${number(open)} alerts by severity; ` : '';
  return `<section class='ov-panel'><div class='ov-title'><h2>Login events and open alerts</h2><span class='tl-legend'>${partial}${s.bucket_seconds/60}-minute buckets, UTC<i class='success'></i>Successful ${number(s.successful_logins)}<i class='failure'></i>Failed ${number(s.failed_logins)}</span></div>
    <div class='timeline' id='timeline'>${lanes.map(severity => `<div class='tl-lane' data-lane='${severity}'><span>${capital(severity)}</span></div>`).join('')}
    <div class='tl-plot'><canvas id='timeline-chart' role='img' aria-label='Successful and failed logins per time bucket'></canvas></div>
    <div class='tl-guide' hidden></div><div class='tl-tip' hidden></div><div class='tl-menu' hidden></div></div></section>`;
}
// Charts read the same CSS variables as the page, so a colour has one definition.
const cssColor = name => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
function overviewSetup(items) {
  // The page's security policy blocks inline style attributes, so sizes are set from script.
  for (const bar of document.querySelectorAll('.top-list .bar')) bar.style.width = `${bar.dataset.share*100}%`;
  const Chart = window.Chart, rows = summary.events_over_time, step = summary.bucket_seconds;
  const manyDays = spansDays();
  const label = (time, full = false) => (manyDays || full ? utcStamp(time).slice(5,16) : utcStamp(time).slice(11,16));
  // Label whole hours only, and skip hours when there is no room for every label.
  const tickEvery = width => {
    const perHour = Math.max(1,Math.round(3600/step)), needed = (manyDays ? 92 : 52)/(width/rows.length);
    return [1,2,3,4,6,12,24,48,72,168].map(hours => hours*perHour).find(count => count >= needed) || rows.length;
  };
  const series = (name,key,color) => ({label:name,data:rows.map(row => row[key]),backgroundColor:cssColor(color),stack:'logins',categoryPercentage:1,barPercentage:.86});
  charts.push(new Chart(document.getElementById('timeline-chart'),{
    type:'bar',
    data:{labels:rows.map(row => row.timestamp),datasets:[series('Successful','success','chart-success'),series('Failed','failure','chart-failure')]},
    options:{responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:'index',intersect:false},
      layout:{padding:{right:14}},
      plugins:{legend:{display:false},tooltip:{backgroundColor:'#202328',titleColor:'#eceef0',bodyColor:'#d5d8dc',borderColor:'#4a4e55',borderWidth:1,cornerRadius:2,padding:9,boxPadding:4,
        callbacks:{title:points => { const start = Date.parse(points[0].label); return `${label(start,true)} to ${label(start+step*1000)} UTC`; }}}},
      scales:{
        x:{stacked:true,border:{color:'#4a4e55'},grid:{color:'#1d2024',drawTicks:false,offset:false},ticks:{autoSkip:false,maxRotation:0,color:'#9aa0a8',font:{size:11},padding:6,
          callback(value,index) { return index % tickEvery(this.width || 1) ? undefined : label(rows[index].timestamp); }}},
        y:{stacked:true,beginAtZero:true,afterFit:scale => { scale.width = 62; },border:{display:false},grid:{color:'#23262b',drawTicks:false},ticks:{maxTicksLimit:4,precision:0,padding:8,color:'#9aa0a8',font:{size:11}}},
      }},
    // Runs after every resize, so markers always line up with the bars.
    plugins:[{id:'alert-markers',afterLayout:chart => placeMarkers(chart,items)}],
  }));
  timelineEvents(items);
}
function placeMarkers(chart, items) {
  const {left,right} = chart.chartArea, width = right-left, root = document.getElementById('timeline');
  if (!root || width <= 0 || root.dataset.width === String(width)) return;
  root.dataset.width = width; closeTimelinePopups();
  const start = Date.parse(summary.events_over_time[0].timestamp), span = summary.events_over_time.length*summary.bucket_seconds*1000;
  for (const lane of root.querySelectorAll('[data-lane]')) {
    lane.querySelectorAll('.tl-marker').forEach(marker => marker.remove());
    const severity = lane.dataset.lane, groups = [];
    for (const alert of items.filter(item => item.severity === severity).sort((a,b) => Date.parse(a.last_seen)-Date.parse(b.last_seen))) {
      const x = left+(Date.parse(alert.last_seen)-start)/span*width, last = groups.at(-1);
      // Alerts too close to draw side by side share one numbered marker.
      if (last && x-last.x < 17) last.alerts.push(alert); else groups.push({x,alerts:[alert]});
    }
    for (const {x,alerts} of groups) {
      const single = alerts.length === 1, first = alerts[0];
      const marker = document.createElement(single ? 'a' : 'button');
      marker.className = `tl-marker ${severity}`; marker.dataset.alerts = alerts.map(alert => alert.id).join(',');
      marker.style.left = `${Math.min(x,right-8)}px`;
      if (single) { marker.href = `/alerts/${first.id}`; marker.dataset.alertId = first.id; }
      else { marker.textContent = alerts.length; marker.setAttribute('aria-haspopup','true'); marker.setAttribute('aria-expanded','false'); }
      marker.setAttribute('aria-label',single ? `${capital(severity)} ${first.display_id}, ${first.rule_name}, ${utcClock(first.last_seen)} UTC. Open case` : `${alerts.length} ${severity} alerts from ${utcClock(first.last_seen)} UTC. List alerts`);
      lane.append(marker);
    }
  }
}
function closeTimelinePopups() {
  const root = document.getElementById('timeline'); if (!root) return;
  for (const part of root.querySelectorAll('.tl-tip,.tl-menu,.tl-guide')) part.hidden = true;
  root.querySelectorAll('[aria-expanded="true"]').forEach(marker => marker.setAttribute('aria-expanded','false'));
  document.querySelectorAll('.queue tr.linked').forEach(row => row.classList.remove('linked'));
}
function timelineEvents(items) {
  const root = document.getElementById('timeline'), tip = root.querySelector('.tl-tip'), menu = root.querySelector('.tl-menu'), guide = root.querySelector('.tl-guide');
  const alertsOf = marker => marker.dataset.alerts.split(',').map(id => items.find(alert => alert.id === Number(id)));
  const place = (box, marker) => {
    const x = marker.offsetLeft, plotTop = root.querySelector('.tl-plot').offsetTop;
    box.hidden = false; box.style.top = `${plotTop+2}px`;
    const before = x-box.offsetWidth-14, after = x+14;
    box.style.left = `${before >= 4 ? before : Math.max(4,Math.min(after,root.clientWidth-box.offsetWidth-4))}px`;
  };
  const show = marker => {
    if (!menu.hidden) return;
    closeTimelinePopups();
    const alerts = alertsOf(marker), first = alerts[0], severity = first.severity;
    tip.innerHTML = alerts.length === 1
      ? `<p><strong class='${severity}'>${capital(severity)}</strong> <span class='mono'>${escapeHTML(first.display_id)}</span></p><p>${escapeHTML(first.rule_name)}</p><p class='mono'>${escapeHTML(first.username)} from ${escapeHTML(first.source_ip)}</p><p class='mono dim'>${utcClock(first.last_seen)} UTC, ${first.evidence_count} ${first.evidence_count === 1 ? 'event' : 'events'}</p><p class='action'>Click to open case</p>`
      : `<p><strong class='${severity}'>${alerts.length} ${capital(severity)}</strong> alerts</p><p class='mono dim'>${utcClock(first.last_seen)} to ${utcClock(alerts.at(-1).last_seen)} UTC</p><p class='action'>Click to list alerts</p>`;
    place(tip,marker);
    guide.hidden = false; guide.style.left = `${marker.offsetLeft}px`; guide.style.top = `${marker.parentElement.offsetTop+marker.parentElement.offsetHeight/2+8}px`;
    const linked = alerts.map(alert => document.querySelector(`.queue [data-row='${alert.id}']`)).filter(Boolean).sort((a,b) => a.rowIndex-b.rowIndex);
    linked.forEach(row => row.classList.add('linked'));
    // Bring the first linked row into view inside the queue without moving the page.
    const box = document.getElementById('queue-scroll'), row = linked[0], header = box.querySelector('thead').offsetHeight;
    if (row && (row.offsetTop-header < box.scrollTop || row.offsetTop+row.offsetHeight > box.scrollTop+box.clientHeight)) box.scrollTop = row.offsetTop-header;
  };
  const markerOf = event => event.target.closest('.tl-marker');
  root.addEventListener('mouseover',event => { const marker = markerOf(event); if (marker) show(marker); });
  root.addEventListener('mouseout',event => { if (markerOf(event) && menu.hidden) closeTimelinePopups(); });
  root.addEventListener('focusin',event => { const marker = markerOf(event); if (marker) show(marker); });
  root.addEventListener('focusout',event => { if (!root.contains(event.relatedTarget) || markerOf(event) && menu.hidden) closeTimelinePopups(); });
  root.addEventListener('click',event => {
    const marker = markerOf(event); if (!marker || marker.dataset.alertId) return;
    const reopen = menu.hidden || menu.dataset.alerts !== marker.dataset.alerts; closeTimelinePopups(); if (!reopen) return;
    menu.dataset.alerts = marker.dataset.alerts;
    menu.innerHTML = alertsOf(marker).map(alert => `<a href='/alerts/${alert.id}' data-alert-id='${alert.id}'><span class='mono'>${utcClock(alert.last_seen)}</span><span class='mono'>${escapeHTML(alert.display_id)}</span><span>${escapeHTML(alert.rule_name)}</span></a>`).join('');
    place(menu,marker); marker.setAttribute('aria-expanded','true');
  });
}
document.addEventListener('click',event => { if (!event.target.closest('.tl-marker,.tl-menu')) closeTimelinePopups(); });
document.addEventListener('keydown',event => {
  if (event.key !== 'Escape') return;
  const opened = document.querySelector('.tl-marker[aria-expanded="true"]'); closeTimelinePopups(); opened?.focus({preventScroll:true});
});
function alertFilterForm() {
  const f = alertFilters;
  const localInput = value => { if (!value) return ''; const date = new Date(value); return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16); };
  return `<form class='filters' id='alert-filters'><div class='filter-grid'>
    <div class='field'><label for='filter-q'>Search detection, host, or service</label><input id='filter-q' name='q' placeholder='Search the alert queue…' value='${escapeHTML(f.q || '')}'></div>
    <div class='field'><label for='filter-severity'>Severity</label><select id='filter-severity' name='severity'><option value=''>All severities</option>${['critical','high','medium','low'].map(value=>`<option value='${value}'${selected(f.severity,value)}>${value.charAt(0).toUpperCase()+value.slice(1)}</option>`).join('')}</select></div>
    <div class='field'><label for='filter-status'>Analyst status</label><select id='filter-status' name='status'><option value=''>All statuses</option>${['New','Investigating','Closed'].map(value=>`<option${selected(f.status,value)}>${value}</option>`).join('')}</select></div>
    <div class='field'><label for='filter-rule'>Detection rule</label><select id='filter-rule' name='rule_id'><option value=''>All rules</option>${meta.rules.map(rule=>`<option value='${rule.id}'${selected(f.rule_id,rule.id)}>${rule.id} · ${escapeHTML(rule.name)}</option>`).join('')}</select></div>
    <div class='field'><label for='filter-source'>Source IP · exact match</label><input id='filter-source' name='source_ip' placeholder='198.51.100.42' value='${escapeHTML(f.source_ip || '')}'></div>
    <div class='field'><label for='filter-user'>Username · exact match</label><input id='filter-user' name='username' placeholder='muhammed' value='${escapeHTML(f.username || '')}'></div>
    <div class='field'><label for='filter-start'>From · your local timezone</label><input id='filter-start' name='start' type='datetime-local' value='${localInput(f.start)}'></div>
    <div class='field'><label for='filter-end'>Until · your local timezone</label><input id='filter-end' name='end' type='datetime-local' value='${localInput(f.end)}'></div>
    <div class='filter-actions'><button class='button primary' type='submit'>${icon('search')}Apply filters</button><button class='button ghost' type='button' id='reset-alert-filters'>Reset</button></div></div>
    <p class='filter-hint'>Source and account filters inspect all matched evidence. Date filters use the alert’s last matched event. Display timestamps are UTC.</p><p id='filter-error' class='inline-error' role='alert'></p></form>`;
}
function alertsHTML(results) {
  return heading('DETECTION & TRIAGE','Alert investigation queue','Prioritize detections, inspect the evidence, and record your investigation.',`<a href='/#reports' class='button'>${icon('download')}Export filtered queue</a>`) + alertFilterForm() + `<div class='result-heading'><span><strong>${number(results.total)}</strong> matching alerts</span><span>Priority first · latest evidence next</span></div><section class='panel table-panel'>${alertTable(results.items)}${pagination(results.total,alertOffset,'alerts')}</section>`;
}
function eventsHTML(results) {
  return heading('INGESTION & NORMALIZATION','Event explorer','Search the normalized authentication records that support every detection.',importButton()) + `<form id='event-filters' class='filters'><div class='filter-grid'><div class='field'><label for='event-q'>Search IP, account, host, service, or event ID</label><input id='event-q' name='q' placeholder='Search normalized events…' value='${escapeHTML(eventQuery)}'></div><div class='field'><label for='event-type'>Authentication outcome</label><select id='event-type' name='event_type'><option value=''>All outcomes</option><option value='authentication_success'${selected(eventType,'authentication_success')}>Success</option><option value='authentication_failure'${selected(eventType,'authentication_failure')}>Failure</option></select></div><div class='filter-actions'><button class='button primary' type='submit'>${icon('search')}Search events</button><button type='button' class='button ghost' id='reset-events'>Reset</button></div></div></form><div class='result-heading'><span>${number(results.total)} normalized events</span><span>Synthetic data · UTC timestamps</span></div><section class='panel table-panel'><div class='table-scroll'><table><thead><tr><th>Timestamp · UTC</th><th>Outcome</th><th>Source IP</th><th>Account</th><th>Host</th><th>Service</th><th>Event ID</th></tr></thead><tbody>${results.items.length ? results.items.map(event=>`<tr><td class='mono'>${utcLabel(event.timestamp)}</td><td>${outcome(event.event_type)}</td><td class='mono'>${escapeHTML(event.source_ip)}</td><td>${escapeHTML(event.username)}</td><td class='mono'>${escapeHTML(event.hostname)}</td><td>${escapeHTML(event.service)}</td><td class='mono muted'>${escapeHTML(event.event_id)}</td></tr>`).join('') : `<tr><td colspan='7' class='table-empty'>No events match this query.</td></tr>`}</tbody></table></div>${pagination(results.total,eventOffset,'events')}</section>${summary.latest_import ? `<div class='panel import-history'>${icon('check')}<span>Last import: <strong>${escapeHTML(summary.latest_import.filename)}</strong> · ${number(summary.latest_import.inserted)} new events · ${number(summary.latest_import.duplicates)} duplicates skipped · ${summary.latest_import.duration_ms} ms</span></div>` : ''}`;
}
function caseHTML(alert) {
  const fields = [['SOURCE IP','source_ip','source'],['ACCOUNT','username','user'],['HOST','hostname','host'],['SERVICE','service','service']];
  return `<a href='/#alerts' class='back-link'>${icon('back')}Back to alert queue</a><div class='page-heading case-heading'><div><div class='case-kicker'>${severityBadge(alert.severity)}<span>${escapeHTML(alert.display_id)}</span><span>/</span><span>${escapeHTML(alert.rule_id)} · RULE v${escapeHTML(alert.rule_version)}</span></div><h1>${escapeHTML(alert.rule_name)}</h1><p class='case-meta'>First evidence ${utcLabel(alert.first_seen)} UTC <span class='muted'>→</span> Last evidence ${utcLabel(alert.last_seen)} UTC</p></div>${statusBadge(alert.status)}</div>
    <div class='case-layout'><div class='case-main'><div class='identity-grid'>${fields.map(([label,field,symbol])=>`<div class='identity-card'><div class='label'>${icon(symbol)}${label}</div><strong class='mono'>${escapeHTML(alert[field])}</strong></div>`).join('')}</div>
    <section class='panel narrative-panel ${escapeHTML(alert.severity)}'><div class='panel-header'><h2>Detection narrative</h2><span class='count-chip'>${alert.evidence_count} EVIDENCE EVENTS</span></div><div class='panel-content'><p>${escapeHTML(alert.explanation)}</p>${attackHTML(alert)}<div class='recommendation'><h3>${icon('shield')}INVESTIGATION RECOMMENDATION</h3><p>${escapeHTML(alert.recommendation)}</p></div></div><details class='config-details'><summary>Detection configuration & provenance</summary><pre>${escapeHTML(JSON.stringify(alert.rule_parameters,null,2))}</pre><p class='snapshot-hash'>Configuration SHA-256: ${escapeHTML(alert.config_hash)}</p></details></section>
    <section class='panel table-panel'><div class='panel-header'><h2>Matched authentication evidence</h2><span class='meta'>TIME ORDERED · UTC</span></div><p class='evidence-note'>Each row is the original normalized event. Multi-account and volume alerts show the latest trigger in the identity cards.</p><div class='table-scroll'><table class='evidence-table'><thead><tr><th>Timestamp</th><th>Outcome</th><th>Source IP</th><th>Account</th><th>Host / Service</th><th>Event ID</th></tr></thead><tbody>${alert.evidence.map(event=>`<tr><td class='mono'>${utcLabel(event.timestamp)}</td><td>${outcome(event.event_type)}</td><td class='mono'>${escapeHTML(event.source_ip)}</td><td>${escapeHTML(event.username)}</td><td class='mono'>${escapeHTML(event.hostname)} / ${escapeHTML(event.service)}</td><td class='mono muted'>${escapeHTML(event.event_id)}</td></tr>`).join('')}</tbody></table></div></section></div>
    <aside class='case-sidebar'><section class='panel'><div class='panel-header'><h2>Analyst workspace</h2><span class='meta'>REVISION ${alert.version}</span></div><form class='case-form' id='case-form' data-id='${alert.id}' data-version='${alert.version}'><div class='field'><label for='case-status'>Investigation status</label><select id='case-status' name='status'>${['New','Investigating','Closed'].map(value=>`<option${selected(alert.status,value)}>${value}</option>`).join('')}</select></div><div class='field'><label for='case-note'>Append an analyst note</label><textarea id='case-note' name='note' maxlength='2000' placeholder='Record what you checked, your conclusion, and the next action…'></textarea></div><p class='muted filter-hint'>Notes are retained in the case journal. Record conclusions supported by the evidence.</p><p class='inline-error' id='case-error' role='alert'></p><button class='button primary full-width' id='save-case' type='submit'>${icon('check')}Save investigation</button><button type='button' class='button ghost' id='reload-case'>Reload case</button></form></section><section class='panel'><div class='panel-header'><h2>Case activity</h2><span class='count-chip'>${alert.activity.length}</span></div><div class='activity-list'>${alert.activity.map(activity=>`<div class='activity-item ${escapeHTML(activity.kind)}'><span class='activity-meta'>${utcLabel(activity.timestamp)} UTC · ${escapeHTML(activity.analyst)}</span><p>${escapeHTML(activity.content)}</p></div>`).join('')}</div></section></aside></div>`;
}
function rulesHTML() {
  return heading('EXPLAINABLE CORRELATION','Detection rule library','Seven transparent rules. Every finding links directly to the events and parameters that produced it.',`<button class='button' id='run-detections'>${icon('refresh')}Replay detections</button>`) + `<div class='panel rule-banner'>${icon('info')}<span>Rolling windows are inclusive. Rate matches are grouped per entity into ${meta.config.aggregation_seconds/60}-minute UTC episodes. Privileged and out-of-hours logins are contextual signals; the watchlist is synthetic. These rules produce triage hypotheses.</span></div><div class='rules-list'>${meta.rules.map(rule=>`<article class='panel rule-card'><div class='panel-header'><div class='rule-title'><p>${rule.id} / v${escapeHTML(rule.version)}</p><h2>${escapeHTML(rule.name)}</h2></div>${severityBadge(rule.severity)}</div><div class='panel-content'><p>${escapeHTML(rule.description)}</p><div class='rule-parameters'>${escapeHTML(rule.parameters)}</div>${attackHTML(rule)}<p class='rule-small-heading'>COMMON FALSE POSITIVES</p><p>${escapeHTML(rule.false_positives)}</p><div class='recommendation'><h3>ANALYST NEXT STEP</h3><p>${escapeHTML(rule.recommendation)}</p></div></div></article>`).join('')}</div>`;
}
function reportsHTML() {
  const scope = Object.keys(alertFilters).length ? Object.entries(alertFilters).map(([key,value])=>`${key}: ${value}`).join(' · ') : 'All historical alerts · all severities · all statuses';
  const formats = [['html','HTML investigation report','A standalone report with evidence tables, recommendations, and the analyst journal. Open locally or print to PDF.','report','Download HTML'],['json','JSON evidence export','Structured case records with matched events, configuration snapshots, and activity history for reproducible review.','code','Download JSON'],['markdown','Markdown case report','A readable report for GitHub documentation, handovers, and your portfolio investigation write-up.','events','Download Markdown']];
  return heading('DOCUMENTATION & HANDOVER','Reports that carry the evidence.','Export complete investigations with their context, rule provenance, and analyst decisions.') + `<section class='panel scope-panel'><h2>Current report scope</h2><p id='report-scope'>${escapeHTML(scope)}</p><p class='filter-hint'>Alert filters are carried over from the alert queue. Dataset statistics cover the full ingested dataset. Exports include every matching alert, across all result pages.</p><div class='report-scope-actions'><a href='/#alerts' class='button small ghost'>Adjust filters</a><button id='clear-report-scope' class='button small ghost'>Use all alerts</button></div></section><div class='report-grid'>${formats.map(([format,title,description,symbol,label])=>`<article class='panel report-card'><div class='report-icon'>${icon(symbol)}</div><h2>${title}</h2><p>${description}</p><a class='button primary' data-report='${format}' href='/api/reports/${format}?${queryString(alertFilters)}'>${icon('download')}${label}</a></article>`).join('')}</div><section class='panel report-checklist'><h2>Included in every report</h2><ul>${['Rule ID, severity, analyst status, and MITRE ATT&CK mapping','Full matched authentication evidence','Detection explanation and recommendation','Persistent analyst notes and status history','Rule configuration snapshot and SHA-256','Synthetic-data scope and generation time'].map(text=>`<li>${icon('check')}${text}</li>`).join('')}</ul></section>`;
}
async function render() {
  const revision = ++renderRevision;
  const detailMatch = location.pathname.match(/^\/alerts\/(\d+)$/);
  const view = detailMatch ? 'detail' : (location.hash.slice(1) || 'overview');
  const title = {overview:'Overview',alerts:'Alert queue',events:'Event explorer',rules:'Detection rules',reports:'Reports & exports',detail:'Alert investigation'}[view] || 'Overview';
  document.title = `${title} | SOC Security Operations Dashboard`;
  document.body.dataset.view = ['alerts','events','rules','reports','detail'].includes(view) ? view : 'overview';
  document.querySelectorAll('nav a').forEach(link=>link.classList.toggle('active',link.dataset.view === (view === 'detail' ? 'alerts' : view)));
  try {
    const [newMeta, newSummary] = await Promise.all([api('/api/meta'),api('/api/dashboard')]);
    let data;
    if (view === 'detail') data = await api(`/api/alerts/${detailMatch[1]}`);
    else if (view === 'alerts') data = await api(`/api/alerts?${queryString({...alertFilters,limit:pageSize,offset:alertOffset})}`);
    else if (view === 'events') data = await api(`/api/events?${queryString({q:eventQuery,event_type:eventType,limit:pageSize,offset:eventOffset})}`);
    else if (!['rules','reports'].includes(view)) {
      const priority = await api('/api/alerts?limit=100');
      data = {items:priority.items.filter(alert=>alert.status !== 'Closed')};
    }
    if (revision !== renderRevision) return;
    meta = newMeta; summary = newSummary; connect(true);
    document.getElementById('nav-alert-count').textContent = summary.statuses.New + summary.statuses.Investigating;
    destroyCharts();
    main.innerHTML = view === 'detail' ? caseHTML(data) : view === 'alerts' ? alertsHTML(data) : view === 'events' ? eventsHTML(data) : view === 'rules' ? rulesHTML() : view === 'reports' ? reportsHTML() : overviewHTML(data);
    if (!['alerts','events','detail','rules','reports'].includes(view) && summary.total_events) overviewSetup(data.items);
    main.dataset.ready = view;
  } catch (error) {
    if (revision !== renderRevision) return;
    connect(false); destroyCharts(); main.innerHTML = `<div class='error-state'><h2>${error.status === 404 ? 'Alert not found' : 'Workspace could not load'}</h2><p>${escapeHTML(error.message)}</p><button class='button' data-retry>${icon('refresh')}Retry</button></div>`;
  }
}
function showImport() {
  document.getElementById('import-error').textContent = '';
  document.getElementById('import-dialog').showModal();
}
function importBusy(busy) {
  for (const id of ['import-submit','load-demo','close-import']) document.getElementById(id).disabled = busy;
  document.getElementById('import-submit').textContent = busy ? 'Validating & correlating…' : 'Validate & import';
}
async function importEvents(options, endpoint) {
  importBusy(true); document.getElementById('import-error').textContent = '';
  try {
    const result = await api(endpoint,options);
    document.getElementById('import-dialog').close();
    notify(`${number(result.imported)} events imported · ${number(result.duplicates)} duplicates skipped · ${result.alerts_created} new alerts`);
    await render();
  } catch (error) { document.getElementById('import-error').textContent = error.message; }
  finally { importBusy(false); }
}
document.getElementById('open-import').addEventListener('click',showImport);
document.getElementById('close-import').addEventListener('click',()=>document.getElementById('import-dialog').close());
document.getElementById('load-demo').addEventListener('click',()=>importEvents({method:'POST'},'/api/demo'));
document.getElementById('import-form').addEventListener('submit',event=>{
  event.preventDefault(); const file = document.getElementById('log-file').files[0];
  if (file && file.size > 5*1024*1024) { document.getElementById('import-error').textContent = 'Maximum file size is 5 MiB'; return; }
  importEvents({method:'POST',body:new FormData(event.target)},'/api/ingest');
});
document.getElementById('log-file').addEventListener('change',event=>{
  document.getElementById('file-label').textContent = event.target.files[0]?.name || 'CSV or JSON · up to 5 MiB · 5,000 events';
});
document.getElementById('refresh').addEventListener('click',()=>render());
document.getElementById('mobile-nav').addEventListener('click',event=>{
  const opened = document.getElementById('sidebar').classList.toggle('open'); event.currentTarget.setAttribute('aria-expanded',String(opened));
});
document.addEventListener('click',async event=>{
  const target = event.target.closest('a,button'); if (!target) return;
  if (target.hasAttribute('data-import')) showImport();
  if (target.hasAttribute('data-retry') || target.id === 'reload-case') render();
  if (target.id === 'reset-alert-filters' || target.id === 'clear-report-scope') { alertFilters = {}; alertOffset = 0; render(); }
  if (target.id === 'reset-events') { eventQuery = ''; eventType = ''; eventOffset = 0; render(); }
  if (target.dataset.page) { if (target.dataset.page === 'alerts') alertOffset = Number(target.dataset.offset); else eventOffset = Number(target.dataset.offset); render(); }
  if (target.id === 'run-detections') {
    target.disabled = true;
    try { const result = await api('/api/detections/run',{method:'POST'}); notify(`Replay complete · ${result.matches} matches · ${result.alerts_created} new alerts`); await render(); }
    catch(error) { notify(error.message,true); target.disabled = false; }
  }
  if (target.tagName === 'A' && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
    const href = target.getAttribute('href');
    if (href?.startsWith('/#') || target.dataset.alertId) { event.preventDefault(); navigate(href); }
  }
});
document.addEventListener('submit',async event=>{
  if (event.target.id === 'alert-filters') {
    event.preventDefault(); const values = Object.fromEntries(new FormData(event.target));
    for (const key of ['start','end']) if (values[key]) values[key] = new Date(values[key]).toISOString();
    if (values.start && values.end && values.start > values.end) { document.getElementById('filter-error').textContent = 'From must be before or equal to Until.'; return; }
    const filters = Object.fromEntries(Object.entries(values).filter(([,value])=>value));
    try { await api(`/api/alerts?${queryString({...filters,limit:1})}`); alertFilters = filters; alertOffset = 0; render(); }
    catch(error) { document.getElementById('filter-error').textContent = error.message; }
  }
  if (event.target.id === 'event-filters') {
    event.preventDefault(); const values = Object.fromEntries(new FormData(event.target));
    eventQuery = values.q; eventType = values.event_type; eventOffset = 0; render();
  }
  if (event.target.id === 'case-form') {
    event.preventDefault(); const form = event.target; const values = Object.fromEntries(new FormData(form));
    const button = document.getElementById('save-case'); button.disabled = true;
    try {
      await api(`/api/alerts/${form.dataset.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({version:Number(form.dataset.version),status:values.status,note:values.note || null})});
      notify('Investigation saved to the case journal.'); await render();
    } catch(error) { document.getElementById('case-error').textContent = error.message; button.disabled = false; }
  }
});
window.addEventListener('popstate',render);
window.addEventListener('hashchange',render);
render();
