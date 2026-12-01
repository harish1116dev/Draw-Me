/** U^2-Net-P input/output size. */
export const SALIENT_RES = 320;

export type SalientRequest =
  | { id: number; type: 'warm' }
  /** RGBA pixels, SALIENT_RES x SALIENT_RES. */
  | { id: number; type: 'mask'; pixels: Uint8ClampedArray };

export type SalientResponse =
  | { id: number; type: 'ready' }
  /** Subject probability 0..1, SALIENT_RES x SALIENT_RES. */
  | { id: number; type: 'mask'; prob: Float32Array }
  | { id: number; type: 'error'; message: string };
