/** Laptop dimensions in scene units. Free of three.js, so the framing maths can be unit-tested and used by the DOM. */
export const W = 3.4;
export const D = 2.3;
export const DECK_TOP = 0.16;
export const LID_H = 2.22;
export const LID_T = 0.07;
export const HINGE_Y = 0.225;
export const HINGE_Z = -D / 2 + 0.08;
/** Lid shell centre above the hinge axis. */
export const LID_CENTER_Y = 0.045 + LID_H / 2;

/** Screen panel sits inside the bezel with the same 0.05 margin on every side. */
export const SCREEN_W = W - 0.2;
export const SCREEN_H = (SCREEN_W * 10) / 16;
export const BEZEL_W = SCREEN_W + 0.1;
export const BEZEL_H = SCREEN_H + 0.1;
export const SCREEN_Y = LID_CENTER_Y + 0.012;
export const SCREEN_Z = LID_T / 2 + 0.01;

export const LID_CLOSED = Math.PI / 2 - 0.004;
export const LID_OPEN = -0.32;
