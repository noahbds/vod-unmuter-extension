// Menu: a channel's round picture.
import { h as el } from '../../common/dom.js';

/** Where Twitch keeps profile pictures: nothing is loaded from anywhere else. */
const PICTURES = 'https://static-cdn.jtvnw.net/';
/** The address if it is one of Twitch's pictures, else ''. */
export const pictureUrl = (url) => (String(url || '').startsWith(PICTURES) ? url : '');

/** A colour of its own for each channel, always the same. */
const hue = (login) => [...login].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);

/** The picture ({ login, name, picture }), over the first letter: that shows while it loads, or without one. */
export function avatar({ login, name, picture }) {
  const image = picture
    ? el('img', {
        src: picture,
        alt: '',
        loading: 'lazy',
        referrerpolicy: 'no-referrer',
        onerror: () => image.remove(),
      })
    : null;
  return el(
    'span',
    { class: 'avatar', 'aria-hidden': 'true', style: `--hue:${hue(login)}` },
    name.slice(0, 1).toUpperCase(),
    image,
  );
}
