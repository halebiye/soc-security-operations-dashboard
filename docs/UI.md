# Interface notes

The interface is plain HTML, CSS, and JavaScript with a vendored Chart.js. There is no frontend build step.

## Design rules

- Navy-black background, flat panels, one restrained accent for links and controls.
- Any other color means something: alert severity, login result, or case status.
- Colors are defined once, in `app/static/styles.css`. `app.js` reads the same variables for the chart.
- IP addresses, accounts, hosts, and timestamps use a monospace font. Times are UTC unless the label says local.
- No icons or slogans. The only decoration is the background animation.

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

## Background animation

`app/static/network.js` draws drifting dots and faint lines on one canvas behind the page. It is decoration: it reads no dashboard data. Panels are opaque, so a dot cannot be mistaken for a data point.

- The number of dots follows the window size, from 30 to 170. Canvas resolution is capped at twice the CSS size.
- It pauses while the tab is hidden.
- The Animation switch at the bottom of the sidebar turns it off. The choice is kept in the browser's local storage.
- When the system asks for reduced motion, the picture stays still.
