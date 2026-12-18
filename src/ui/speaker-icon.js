// UI (page MAIN world, in ui.js): the counter button's icon.

/** The speaker icon of the counter button: with sound waves (`on`) or crossed out. */
export function speakerIcon(on) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'vu-icon');
  const path = (d, extra) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    for (const [k, v] of Object.entries(extra || {})) p.setAttribute(k, v);
    svg.append(p);
  };
  path('M4 9h4l5-4v14l-5-4H4z', { fill: 'currentColor' });
  if (on) {
    path('M16 9a4 4 0 0 1 0 6', {
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
    });
    path('M18.5 6.5a7.5 7.5 0 0 1 0 11', {
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
    });
  } else {
    path('M16 9l5 6M21 9l-5 6', {
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
    });
  }
  return svg;
}
