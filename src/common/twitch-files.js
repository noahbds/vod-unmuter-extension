// Library (every bundle may use it). Pure: Twitch's VOD files and folders, and
// the names the extension gives them.

/**
 * A VOD's key (the folder name in its file URLs, e.g. "<hash>_<channel>_<id>_<time>"):
 * its channel and when it was streamed.
 */
export const parseVodKey = (vod) => {
  const parts = String(vod || '').split('_');
  const time = Number(parts[parts.length - 1]);
  return {
    channel: parts.length >= 4 ? parts.slice(1, -2).join('_') : '',
    streamedAt: time > 1e9 ? time * 1000 : null,
  };
};

/**
 * Where the original audio can live. These are names for the two files
 * ("original", "-unmuted" backup), also used as source names: in a VOD made
 * of MP4 files (HEVC/AV1) the real files end in ".mp4" / "-unmuted.mp4"
 * (see seg.urls in playlists.js).
 */
export const SUFFIXES = ['.ts', '-unmuted.ts'];
/** A muted part: (folder)(number)-muted.(ts|mp4)(query) */
export const MUTED_RE = /^(.*?)(\d+)-muted\.(ts|mp4)(\?.*)?$/;
export const HAS_MUTED_RE = /-muted\.(ts|mp4)/;
/** Used only if the master playlist was not seen. Best quality first. */
export const FALLBACK_DIRS = ['chunked', '1080p60', '1080p30', '720p60', '720p30', '480p30', '360p30', '160p30'];

/** Whether Twitch's answer means the file is gone (403, 404, 410). */
export const isMiss = (status) => status === 403 || status === 404 || status === 410;
/** A quality's folder as people know it: "chunked" is Source. */
export const prettyQuality = (dir) => (dir === 'chunked' ? 'Source' : dir);
