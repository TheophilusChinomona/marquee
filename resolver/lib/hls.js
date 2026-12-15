'use strict';

/**
 * Rewrites media and tag URIs in an HLS playlist to go through our stream relay.
 * URI attributes cover keys, init maps, alternate audio/subtitle tracks and
 * variant playlists; bare URI lines cover segments and variant playlists.
 */
function rewriteHlsPlaylist(playlist, playlistUrl, proxyUrl) {
  const rewrite = (uri) => {
    if (!uri || uri.startsWith('data:') || uri.startsWith('skd:')) return uri;
    let absolute;
    try {
      const child = new URL(uri, playlistUrl);
      const parent = new URL(playlistUrl);
      // Only sign same-origin URLs minted alongside this manifest. A playlist may
      // intentionally refer to a separate CDN or key host; keep those absolute so
      // this relay never becomes a signing oracle for arbitrary destinations.
      if (
        !['http:', 'https:'].includes(child.protocol) ||
        child.username || child.password ||
        child.origin !== parent.origin
      ) return child.toString();
      absolute = child.toString();
    } catch {
      return uri;
    }
    return proxyUrl(absolute);
  };

  return String(playlist).split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/(URI=")([^"]+)(")/gi, (_match, before, uri, after) =>
        before + rewrite(uri) + after
      );
    }
    return line.replace(trimmed, rewrite(trimmed));
  }).join('\n');
}

async function readHlsPlaylist(body, maxBytes = 2 * 1024 * 1024) {
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        const error = new Error(`HLS playlist exceeds ${maxBytes} bytes`);
        error.code = 'ERR_HLS_PLAYLIST_TOO_LARGE';
        throw error;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks, size));
}

module.exports = { rewriteHlsPlaylist, readHlsPlaylist };
