// Hook module (page and player worker): see src/hook/hook-core.js.

export const MAX_PARALLEL = 48;   // background checks (tiny requests, HTTP/2; measured: 14 s -> 10 s)
export const SAVE_PARALLEL = 8;    // background downloads for saving (measured: 76 s -> 32 s for 253)
