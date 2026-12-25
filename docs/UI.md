# Interface notes

The interface is plain HTML, CSS, and JavaScript with a vendored Chart.js. There is no frontend build step.

## Design rules

- Near-black background, flat panels, one restrained accent for links and controls.
- Any other color means something: alert severity, login result, or case status.
- Colors are defined once, in `app/static/styles.css`. `app.js` reads the same variables for the chart.
- IP addresses, accounts, hosts, and timestamps use a monospace font. Times are UTC unless the label says local.
- No icons, slogans, or decorative graphics.

## Pages

| Page | What it answers |
| --- | --- |
| Overview | What needs attention, and when did it happen? |
| Alerts | Which alerts match these filters? |
| Case | Why did it fire, what is the evidence, and what did the analyst decide? |
| Events | What do the underlying login records say? |
| Detection rules | What does each rule detect, and when is it wrong? |
| Reports | Which alerts are exported, and in which format? |

## The two timelines

**Overview.** Bars count successful and failed logins in 15-minute buckets. Long datasets use wider buckets so that at most 240 are drawn. Each open alert has a marker at its last matched event, in a lane for its severity. The queue and markers use the first 100 alerts by severity; the page says so when there are more.

**Case.** One mark per evidence event, in a lane for failed or successful logins. Pointing at a mark highlights its table row. Alerts whose evidence is a single moment show only the table.

The buckets are for display only. Detection rules use rolling windows over the original timestamps, not these buckets.
