'use strict';

// Same-origin UI. Untrusted event fields and notes are always escaped or assigned as text.
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const number = value => Number(value || 0).toLocaleString('en-US');
const utcStamp = value => value ? new Date(value).toISOString().slice(0,19).replace('T',' ') : '–';
const capital = value => value.charAt(0).toUpperCase() + value.slice(1);
const plural = (count, word) => `${number(count)} ${word}${count === 1 ? '' : 's'}`;
const statusHTML = status => `<span class='state ${escapeHTML(status)}'>${escapeHTML(status)}</span>`;
const outcomeHTML = type => type === 'authentication_success' ? `<span class='outcome'>Success</span>` : `<span class='outcome failure'>Failure</span>`;
// "Contextual" means the technique is only a possible reading of the alert, so the page says so.
const attackText = value => value.mitre_attack.map(technique => `<span class='mono'>${escapeHTML(technique.id)}</span> ${escapeHTML(technique.name)}${technique.mapping === 'contextual' ? ' (contextual)' : ''}`).join(', ') || 'No direct technique';
const selected = (a, b) => a === b ? ' selected' : '';
const pageSize = 25;
let meta, summary, charts = [], alertFilters = {}, alertOffset = 0, eventOffset = 0;
let eventQuery = '', eventType = '', renderRevision = 0, toastTimer;
const main = document.getElementById('main');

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
function heading(title, note, action = '') {
  return `<div class='page-head'><h1>${title}</h1><span>${note}</span>${action}</div>`;
}
function emptyState() {
  return `<div class='panel message'><h2>No events loaded</h2><p>Load the synthetic demo dataset or import a synthetic CSV or JSON log file.</p><button class='button primary' data-import>Load synthetic events</button></div>`;
}
function pagination(total, offset, entity) {
  return `<div class='table-footer'><span>${total ? `${number(offset + 1)}–${number(Math.min(total, offset + pageSize))} of ${number(total)}` : '0 results'}</span><div class='pagination'><button class='button' data-page='${entity}' data-offset='${Math.max(0, offset - pageSize)}' ${offset === 0 ? 'disabled' : ''}>Previous</button><button class='button' data-page='${entity}' data-offset='${offset + pageSize}' ${offset + pageSize >= total ? 'disabled' : ''}>Next</button></div></div>`;
}
const spansDays = () => summary.events_over_time.length*summary.bucket_seconds > 86400;
// Time only for one-day data; month and day as well when the data covers more than a day.
const utcClock = value => utcStamp(value).slice(spansDays() ? 5 : 11);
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
  const kpis = cards.map(([label,value,note,kind]) => `<div class='panel kpi ${kind}'><span class='kpi-label'>${label}</span><div><span class='kpi-value' data-stat='${label}'>${number(value)}</span>${note ? `<span class='kpi-note'>${note}</span>` : ''}</div></div>`).join('');
  const shown = alerts.items.length < open ? `first ${alerts.items.length} of ${number(open)} open` : `${number(open)} open`;
  return `${heading('Overview',`<span class='mono'>${utcStamp(s.first_event)} to ${utcStamp(s.last_event)} UTC</span>`)}
    <div class='kpis'>${kpis}</div>
    ${timelineHTML(alerts.items)}
    <section class='panel queue'><div class='panel-title'><h2>Alert queue</h2><span>${shown}, by severity then last seen</span></div>${alertTable(alerts.items,'No open alerts.')}</section>
    <div class='top-lists'>${topListHTML('Top rules','alerts, top 5',s.alerts_by_rule.slice(0,5))}${topListHTML('Top source IPs','events, top 5',s.top_sources)}${topListHTML('Top accounts','failed logins, top 5',s.targeted_accounts)}</div>`;
}
// Used by the overview queue and by the Alerts page.
function alertTable(items, emptyText) {
  const rows = items.map(alert => `<tr data-row='${alert.id}'><td class='severity ${escapeHTML(alert.severity)}'>${escapeHTML(capital(alert.severity))}</td><td class='mono'><a class='link' href='/alerts/${alert.id}' data-alert-id='${alert.id}'>${escapeHTML(alert.display_id)}</a></td><td class='mono'>${utcStamp(alert.last_seen)}</td><td class='mono dim'>${escapeHTML(alert.rule_id)}</td><td class='detection'>${escapeHTML(alert.rule_name)}</td><td class='mono'>${escapeHTML(alert.source_ip)}</td><td class='mono'>${escapeHTML(alert.username)}</td><td class='mono'>${escapeHTML(alert.hostname)}</td><td class='mono'>${escapeHTML(alert.service)}</td><td class='mono count'>${alert.evidence_count}</td><td class='mono dim'>${alert.mitre_attack.map(technique => escapeHTML(technique.id)).join(', ') || '–'}</td><td>${statusHTML(alert.status)}</td></tr>`).join('');
  return `<div class='table-scroll' id='queue-scroll' tabindex='0' role='region' aria-label='Alerts, scrollable'><table class='data'><thead><tr><th>Severity</th><th>ID</th><th>Last seen (UTC)</th><th>Rule ID</th><th>Detection</th><th>Source IP</th><th>Account</th><th>Host</th><th>Service</th><th class='count'>Events</th><th>ATT&amp;CK</th><th>Status</th></tr></thead><tbody>${rows || `<tr><td colspan='12' class='empty'>${emptyText}</td></tr>`}</tbody></table></div>`;
}
function topListHTML(title, note, rows) {
  const largest = Math.max(1,...rows.map(row => row.count));
  return `<section class='panel'><div class='panel-title'><h2>${title}</h2><span>${note}</span></div><table class='top-list'><tbody>${rows.map(row => `<tr><th scope='row' class='mono'>${escapeHTML(row.label)}</th><td class='bar-cell'><span class='bar ${escapeHTML(row.severity || '')}' data-share='${row.count/largest}'></span></td><td class='mono count'>${number(row.count)}</td></tr>`).join('')}</tbody></table></section>`;
}
function timelineHTML(items) {
  const s = summary;
  const lanes = SEVERITIES.filter(severity => items.some(alert => alert.severity === severity));
  const open = s.statuses.New + s.statuses.Investigating;
  const partial = items.length < open ? `markers: first ${items.length} of ${number(open)} alerts by severity; ` : '';
  return `<section class='panel'><div class='panel-title'><h2>Login events and open alerts</h2><span class='tl-legend'>${partial}${s.bucket_seconds/60}-minute buckets, UTC<i class='success'></i>Successful ${number(s.successful_logins)}<i class='failure'></i>Failed ${number(s.failed_logins)}</span></div>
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
  const text = (name, label, placeholder) => `<div class='field'><label for='filter-${name}'>${label}</label><input id='filter-${name}' name='${name}' placeholder='${placeholder}' value='${escapeHTML(f[name] || '')}'></div>`;
  const time = (name, label) => `<div class='field'><label for='filter-${name}'>${label}</label><input id='filter-${name}' name='${name}' type='datetime-local' value='${localInput(f[name])}'></div>`;
  const choice = (id, name, label, all, options) => `<div class='field'><label for='filter-${id}'>${label}</label><select id='filter-${id}' name='${name}'><option value=''>${all}</option>${options.map(([value,shown]) => `<option value='${value}'${selected(f[name],value)}>${escapeHTML(shown)}</option>`).join('')}</select></div>`;
  return `<form class='panel filters' id='alert-filters'>
    ${text('q','Detection, host or service','Search')}
    ${choice('severity','severity','Severity','All severities',SEVERITIES.map(value => [value,capital(value)]))}
    ${choice('status','status','Status','All statuses',['New','Investigating','Closed'].map(value => [value,value]))}
    ${choice('rule','rule_id','Rule','All rules',meta.rules.map(rule => [rule.id,`${rule.id} ${rule.name}`]))}
    <div class='filter-actions'><button class='button primary' type='submit'>Apply filters</button><button class='button' type='button' id='reset-alert-filters'>Reset</button></div>
    ${text('source_ip','Source IP, exact','198.51.100.42')}
    ${text('username','Account, exact','muhammed')}
    ${time('start','Last seen from, your local time')}
    ${time('end','Last seen until, your local time')}
    <p class='note'>Source and account match any event in the evidence. Times in the table are UTC.</p><p id='filter-error' class='inline-error' role='alert'></p></form>`;
}
function alertsHTML(results) {
  return heading('Alerts',`${number(results.total)} matching ${results.total === 1 ? 'alert' : 'alerts'}, by severity then last seen`,`<a href='/#reports' class='button'>Export these alerts</a>`)
    + alertFilterForm() + `<section class='panel'>${alertTable(results.items,'No alerts match these filters.')}${pagination(results.total,alertOffset,'alerts')}</section>`;
}
// Used by the Events page and by the evidence list of a case.
function eventTable(items, label) {
  const rows = items.map(event => `<tr><td class='mono'>${utcStamp(event.timestamp)}</td><td>${outcomeHTML(event.event_type)}</td><td class='mono'>${escapeHTML(event.source_ip)}</td><td class='mono'>${escapeHTML(event.username)}</td><td class='mono'>${escapeHTML(event.hostname)}</td><td class='mono'>${escapeHTML(event.service)}</td><td class='mono dim'>${escapeHTML(event.event_id)}</td></tr>`).join('');
  return `<div class='table-scroll' tabindex='0' role='region' aria-label='${label}, scrollable'><table class='data event-table'><thead><tr><th>Time (UTC)</th><th>Result</th><th>Source IP</th><th>Account</th><th>Host</th><th>Service</th><th>Event ID</th></tr></thead><tbody>${rows || `<tr><td colspan='7' class='empty'>No events match this search.</td></tr>`}</tbody></table></div>`;
}
function eventsHTML(results) {
  const last = summary.latest_import;
  const note = last ? `. Last import: ${escapeHTML(last.filename)}, ${number(last.inserted)} new, ${number(last.duplicates)} duplicates skipped` : '';
  return heading('Events',`${number(results.total)} normalized events, newest first${note}`)
    + `<form id='event-filters' class='panel filters events'><div class='field'><label for='event-q'>IP, account, host, service or event ID</label><input id='event-q' name='q' placeholder='Search' value='${escapeHTML(eventQuery)}'></div><div class='field'><label for='event-type'>Result</label><select id='event-type' name='event_type'><option value=''>All results</option><option value='authentication_success'${selected(eventType,'authentication_success')}>Success</option><option value='authentication_failure'${selected(eventType,'authentication_failure')}>Failure</option></select></div><div class='filter-actions'><button class='button primary' type='submit'>Search events</button><button type='button' class='button' id='reset-events'>Reset</button></div></form>`
    + `<section class='panel'>${eventTable(results.items,'Events')}${pagination(results.total,eventOffset,'events')}</section>`;
}
// Case evidence on a time axis: one lane per login result, one mark per event.
const duration = seconds => seconds < 60 ? `${seconds} s` : `${Math.floor(seconds/60)} min${seconds % 60 ? ` ${seconds % 60} s` : ''}`;
const evidenceSummary = alert => alert.evidence.length === 1 ? '1 event' : `${plural(alert.evidence.length,'event')} in ${duration(Math.round((Date.parse(alert.last_seen)-Date.parse(alert.first_seen))/1000))}, oldest first`;
const evidenceLanes = alert => [['Failed','authentication_failure'],['Successful','authentication_success']]
  .map(([name,type]) => ({name,type,rows:alert.evidence.flatMap((event,index) => event.event_type === type ? [index] : [])})).filter(lane => lane.rows.length);
function evidenceTimelineHTML(alert) {
  if (alert.first_seen === alert.last_seen) return '';           // a single moment has no timeline
  const lanes = evidenceLanes(alert);
  const label = `Evidence over time: ${lanes.map(lane => `${lane.rows.length} ${lane.name.toLowerCase()}`).join(', ')}. The table below lists every event.`;
  return `<div class='evidence-timeline' id='evidence-timeline' role='img' aria-label='${label}'>${lanes.map(lane => `<div class='ev-lane'><span>${lane.name}</span><div class='ev-track' data-type='${lane.type}'></div></div>`).join('')}<div class='ev-lane ev-axis'><span></span><div class='ev-track'></div></div></div>`;
}
function caseSetup(alert) {
  const root = document.getElementById('evidence-timeline'); if (!root) return;
  const start = Date.parse(alert.first_seen), span = Date.parse(alert.last_seen)-start;
  const share = time => (time-start)/span;
  // Positions are percentages, so the marks stay correct when the window is resized.
  const add = (track, className, position) => {
    const mark = document.createElement('i'); mark.className = className; mark.style.left = `${position*100}%`; track.append(mark); return mark;
  };
  const step = [1,2,5,10,15,30,60,120,300,600,900,1800,3600].find(seconds => span/1000/seconds <= 4) || Math.ceil(span/4000);
  for (let time = Math.ceil(start/1000/step)*step*1000; time <= start+span; time += step*1000)
    add(root.querySelector('.ev-axis .ev-track'),'ev-time',share(time)).textContent = utcStamp(time).slice(11,step < 60 ? 19 : 16);
  const rows = document.querySelectorAll('.evidence tbody tr'), readout = document.getElementById('evidence-readout'), marks = [];
  for (const lane of evidenceLanes(alert)) for (const index of lane.rows)
    marks[index] = add(root.querySelector(`[data-type='${lane.type}']`),'ev-mark',share(Date.parse(alert.evidence[index].timestamp)));
  const link = indexes => {
    marks.forEach((mark,index) => mark.classList.toggle('linked',indexes.includes(index)));
    rows.forEach((row,index) => row.classList.toggle('linked',indexes.includes(index)));
    const event = alert.evidence[indexes[0]];
    readout.textContent = !event ? evidenceSummary(alert) : `${utcStamp(event.timestamp).slice(11)} UTC, ${indexes.length > 1 ? `${indexes.length} events` : `${event.username} from ${event.source_ip}`}`;
  };
  // Marks are thin, so the pointer selects the nearest one in its lane.
  root.addEventListener('mousemove',event => {
    const track = event.target.closest('.ev-lane')?.querySelector('.ev-track[data-type]'); if (!track) return link([]);
    const box = track.getBoundingClientRect(), pointer = start+(event.clientX-box.left)/box.width*span;
    const lane = alert.evidence.map((item,index) => ({index,time:Date.parse(item.timestamp),type:item.event_type})).filter(item => item.type === track.dataset.type);
    const nearest = lane.reduce((best,item) => Math.abs(item.time-pointer) < Math.abs(best.time-pointer) ? item : best);
    link(lane.filter(item => item.time === nearest.time).map(item => item.index));
  });
  root.addEventListener('mouseleave',() => link([]));
  rows.forEach((row,index) => { row.addEventListener('mouseenter',() => link([index])); row.addEventListener('mouseleave',() => link([])); });
}
function caseHTML(alert) {
  const mono = value => `<span class='mono'>${escapeHTML(value)}</span>`;
  const facts = [
    ['Severity',`<span class='severity'>${escapeHTML(capital(alert.severity))}</span>`],['Source IP',mono(alert.source_ip)],['Account',mono(alert.username)],['Host',mono(alert.hostname)],['Service',mono(alert.service)],['Status',statusHTML(alert.status)],
    ['Rule',`${mono(alert.rule_id)} v${escapeHTML(alert.rule_version)}`],['First seen (UTC)',mono(utcStamp(alert.first_seen))],['Last seen (UTC)',mono(utcStamp(alert.last_seen))],['Evidence',plural(alert.evidence_count,'event')],['ATT&amp;CK',attackText(alert)],
  ];
  return `<div class='page-head'><a href='/#alerts' class='link'>Alerts</a><span>/</span><span class='mono'>${escapeHTML(alert.display_id)}</span><h1>${escapeHTML(alert.rule_name)}</h1></div>
    <dl class='panel facts edge ${escapeHTML(alert.severity)}'>${facts.map(([label,value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
    <div class='case-layout'><div>
      <section class='panel'><div class='panel-title'><h2>Why it fired</h2></div><div class='panel-body'><p>${escapeHTML(alert.explanation)}</p><p class='note'>${escapeHTML(alert.mitre_attack_note || '')}</p><div><h3>Next step</h3><p>${escapeHTML(alert.recommendation)}</p></div></div>
        <details><summary>Rule settings used for this alert</summary><pre>${escapeHTML(JSON.stringify(alert.rule_parameters,null,2))}</pre><p>Settings SHA-256: ${mono(alert.config_hash)}</p></details></section>
      <section class='panel evidence'><div class='panel-title'><h2>Evidence</h2><span id='evidence-readout'>${evidenceSummary(alert)}</span></div>${evidenceTimelineHTML(alert)}${eventTable(alert.evidence,'Evidence')}<p class='table-footer'>If an alert covers several accounts or sources, the summary above shows the last one.</p></section>
    </div><div>
      <section class='panel'><div class='panel-title'><h2>Investigation</h2><span>revision ${alert.version}</span></div><form class='case-form' id='case-form' data-id='${alert.id}' data-version='${alert.version}'><div class='field'><label for='case-status'>Status</label><select id='case-status' name='status'>${['New','Investigating','Closed'].map(value => `<option${selected(alert.status,value)}>${value}</option>`).join('')}</select></div><div class='field'><label for='case-note'>Add a note</label><textarea id='case-note' name='note' maxlength='2000' placeholder='What you checked, what you concluded, what comes next'></textarea></div><p class='inline-error' id='case-error' role='alert'></p><div class='filter-actions'><button class='button primary' id='save-case' type='submit'>Save investigation</button><button type='button' class='button' id='reload-case'>Reload case</button></div></form></section>
      <section class='panel'><div class='panel-title'><h2>Activity</h2><span>${plural(alert.activity.length,'entry').replace('entrys','entries')}</span></div><div class='activity-list'>${alert.activity.map(activity => `<div class='activity-item ${activity.kind === 'note' ? 'note-entry' : ''}'><span class='note'>${mono(utcStamp(activity.timestamp))} UTC, ${escapeHTML(activity.analyst)}</span><p>${escapeHTML(activity.content)}</p></div>`).join('')}</div></section>
    </div></div>`;
}
function rulesHTML() {
  const counts = Object.fromEntries(summary.alerts_by_rule.map(row => [row.label,row.count]));
  return heading('Detection rules',`${meta.rules.length} rules, rolling windows, matches grouped into ${meta.config.aggregation_seconds/60}-minute UTC blocks. A match needs review; it does not prove an attack.`,`<button class='button' id='run-detections'>Replay detections</button>`)
    + meta.rules.map(rule => `<article class='panel rule-card ${escapeHTML(rule.severity)}'><div class='panel-title'><span class='mono'>${escapeHTML(rule.id)}</span><h2>${escapeHTML(rule.name)}</h2><span class='severity'>${escapeHTML(capital(rule.severity))}</span><span>${attackText(rule)}</span><span>${plural(counts[rule.id] || 0,'alert')}</span></div>
      <div class='rule-columns'><div><h3>Detects</h3><p>${escapeHTML(rule.description)}</p></div><div><h3>Condition</h3><p class='mono'>${escapeHTML(rule.parameters)}</p></div><div><h3>Common false positives</h3><p>${escapeHTML(rule.false_positives)}</p></div><div><h3>Next step</h3><p>${escapeHTML(rule.recommendation)}</p></div></div></article>`).join('');
}
function reportsHTML() {
  const scope = Object.keys(alertFilters).length ? Object.entries(alertFilters).map(([key,value]) => `${key}: ${value}`).join(', ') : 'All alerts';
  const formats = [['html','HTML','Opens in a browser and can be printed to PDF'],['json','JSON','Structured case records for scripts or another tool'],['markdown','Markdown','Text for GitHub, tickets or a handover']];
  const included = ['Rule, severity, status and ATT&CK mapping','Every matched login event','Explanation and next step','Analyst notes and status history','Rule settings and their SHA-256','Synthetic-data notice and creation time'];
  return heading('Reports','Export alerts with their evidence and notes')
    + `<section class='panel'><div class='panel-title'><h2>Alerts to export</h2></div><div class='panel-body'><p class='mono' id='report-scope'>${escapeHTML(scope)}</p><p class='note'>Uses the filters from the Alerts page and includes every matching alert, not only the visible page. Dataset totals cover all events.</p><div class='filter-actions'><a href='/#alerts' class='button'>Change filters</a><button id='clear-report-scope' class='button'>Use all alerts</button></div></div></section>
    <section class='panel'><div class='table-scroll'><table class='data reports'><thead><tr><th>Format</th><th>Use</th><th class='count'>File</th></tr></thead><tbody>${formats.map(([format,label,use]) => `<tr><td class='detection'>${label}</td><td>${use}</td><td class='count'><a class='button' data-report='${format}' href='/api/reports/${format}?${queryString(alertFilters)}'>Download ${label}</a></td></tr>`).join('')}</tbody></table></div></section>
    <section class='panel'><div class='panel-title'><h2>In every report</h2></div><ul class='included'>${included.map(text => `<li>${escapeHTML(text)}</li>`).join('')}</ul></section>`;
}
async function render() {
  const revision = ++renderRevision;
  const detailMatch = location.pathname.match(/^\/alerts\/(\d+)$/);
  const view = detailMatch ? 'detail' : (location.hash.slice(1) || 'overview');
  const title = {overview:'Overview',alerts:'Alerts',events:'Events',rules:'Detection rules',reports:'Reports',detail:'Case'}[view] || 'Overview';
  document.title = `${title} | SOC Security Operations Dashboard`;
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
    if (view === 'detail') caseSetup(data);
    main.dataset.ready = view;
  } catch (error) {
    if (revision !== renderRevision) return;
    connect(error.status < 500); destroyCharts(); main.innerHTML = `<div class='panel message'><h2>${error.status === 404 ? 'Alert not found' : 'Workspace could not load'}</h2>${error.status === 404 ? `<p>No alert has this number.</p><a class='button' href='/#alerts'>Open alerts</a>` : `<p>${escapeHTML(error.message)}</p><button class='button' data-retry>Retry</button>`}</div>`;
  }
}
function showImport() {
  document.getElementById('import-error').textContent = '';
  document.getElementById('import-dialog').showModal();
}
function importBusy(busy) {
  for (const id of ['import-submit','load-demo','close-import']) document.getElementById(id).disabled = busy;
  document.getElementById('import-submit').textContent = busy ? 'Importing…' : 'Validate & import';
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
  document.getElementById('file-label').textContent = event.target.files[0]?.name || 'CSV or JSON, up to 5 MiB and 5,000 events.';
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
