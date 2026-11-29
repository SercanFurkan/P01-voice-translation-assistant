/** Flowing-light background. Own fbm shader: domain-warped gradient noise in the locked palette. */
export const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const FLOW_FRAG = /* glsl */ `
precision highp float;
uniform float uTime;
uniform vec2 uRes;
varying vec2 vUv;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
vec2 grad(vec2 i) {
  float a = 6.2831853 * hash(i);
  return vec2(cos(a), sin(a));
}
float gnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(grad(i), f);
  float b = dot(grad(i + vec2(1.0, 0.0)), f - vec2(1.0, 0.0));
  float c = dot(grad(i + vec2(0.0, 1.0)), f - vec2(0.0, 1.0));
  float d = dot(grad(i + vec2(1.0, 1.0)), f - vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 0.7 + 0.5;
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.5;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    s += a * gnoise(p);
    p = rot * p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return s;
}

void main() {
  vec2 uv = vUv;
  vec2 p = (uv - 0.5) * vec2(uRes.x / uRes.y, 1.0) * 1.5;
  float t = uTime * 0.045;

  vec2 q = vec2(fbm(p + vec2(0.0, t)), fbm(p + vec2(5.2, 1.3) - t));
  vec2 r = vec2(fbm(p + 2.0 * q + vec2(1.7, 9.2) + t * 1.4), fbm(p + 2.0 * q + vec2(8.3, 2.8) - t));
  float f = fbm(p + 2.2 * r);

  // Light palette: cream ground (#fef5ef) with soft amber (#e8a868) and jade (#6fcab7) glows.
  vec3 bg = vec3(0.996, 0.961, 0.937);
  vec3 amber = vec3(0.910, 0.659, 0.408);
  vec3 amberLight = vec3(0.973, 0.827, 0.675);
  vec3 jade = vec3(0.435, 0.792, 0.718);

  // Light pools from the upper right, jade drifting in from the lower left.
  float lightBias = smoothstep(-0.1, 1.1, uv.y * 0.75 + uv.x * 0.55);
  float beam = smoothstep(0.32, 0.92, f);
  vec3 col = bg;
  col = mix(col, amber, beam * lightBias * 0.55);
  col = mix(col, amberLight, smoothstep(0.55, 1.0, f * (0.6 + r.x)) * lightBias * 0.35);
  float jadeMask = smoothstep(0.45, 0.95, r.y) * smoothstep(0.85, 0.05, uv.x + uv.y * 0.35);
  col = mix(col, jade, jadeMask * 0.3);

  // Keep the centre and lower third calm (washed toward cream) so the headline and laptop read.
  col = mix(col, bg, 0.45 * (1.0 - smoothstep(0.0, 0.5, uv.y)));
  col = mix(col, bg, 0.4 * smoothstep(0.5, 0.0, distance(uv, vec2(0.5, 0.58))));

  col += (hash(gl_FragCoord.xy + uTime) - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}
`;

export const BLIT_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uMap;
uniform float uDim;
varying vec2 vUv;
void main() {
  // Fade toward cream (not black) while the camera dollies into the screen.
  vec3 c = mix(texture2D(uMap, vUv).rgb, vec3(0.996, 0.961, 0.937), 0.55 * uDim);
  gl_FragColor = vec4(c, 1.0);
}
`;
