// Shared by the hook and the storage worker. Pure: no state. Lossless
// packing of saved audio (deflate-raw, CompressionStream).

/** `bytes` through a compression or decompression stream. */
async function pipeBytes(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
/** { data, packed }: `bytes` packed, or as they are where the browser can't. */
export async function deflate(bytes) {
  try {
    return { data: await pipeBytes(bytes, new CompressionStream('deflate-raw')), packed: true };
  } catch (e) {
    return { data: bytes, packed: false };
  }
}
/** Unpacks what deflate() packed. */
export const inflate = (bytes) => pipeBytes(bytes, new DecompressionStream('deflate-raw'));
