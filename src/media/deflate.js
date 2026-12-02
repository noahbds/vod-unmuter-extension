// Shared by the hook and the storage worker. Pure: no state.
//
// Lossless packing of saved audio (deflate-raw, CompressionStream).
async function pipeBytes(bytes, stream) {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}
export async function deflate(bytes) {
  try { return { data: await pipeBytes(bytes, new CompressionStream('deflate-raw')), packed: true }; }
  catch (e) { return { data: bytes, packed: false }; }
}
export const inflate = (bytes) => pipeBytes(bytes, new DecompressionStream('deflate-raw'));
