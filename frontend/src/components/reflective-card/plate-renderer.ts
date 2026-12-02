/*
 * WebGL2 renderer for the ReflectiveCard plate.
 * Ported from React Bits (https://reactbits.dev), ReflectiveCard. React Bits, see reactbits.dev for licence.
 * The video/webcam environment passes are dropped: the plate always uses the soft studio reflection.
 */
import { PLATE, VERTEX } from './plate-shaders';

export interface PlateSettings {
  radius: number;
  blurStrength: number;
  roughness: number;
  metalness: number;
  tint: [number, number, number];
  grayscale: number;
  warp: number;
  warpScale: number;
  shine: number;
  bevel: number;
  theme: number;
}

export interface PlateFrame {
  width: number;
  height: number;
  rotateX: number;
  rotateY: number;
  glare: number;
  pointerX: number;
  pointerY: number;
  settings: PlateSettings;
}

export interface PlateRenderer {
  renderPlate: (frame: PlateFrame) => void;
  dispose: () => void;
}

type Uniforms = Record<string, WebGLUniformLocation | null>;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error(gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, fragmentSource: string): { program: WebGLProgram; uniforms: Uniforms } | null {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = vertex && fragment ? gl.createProgram() : null;
  if (!vertex || !fragment || !program) {
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
    return null;
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.bindAttribLocation(program, 0, 'aPosition');
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  const uniforms: Uniforms = {};
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let index = 0; index < count; index++) {
    const info = gl.getActiveUniform(program, index);
    if (info) uniforms[info.name] = gl.getUniformLocation(program, info.name);
  }
  return { program, uniforms };
}

export function createPlateRenderer(canvas: HTMLCanvasElement): PlateRenderer | null {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: 'default',
  });
  if (!gl) return null;
  const plate = link(gl, PLATE);
  if (!plate) return null;
  const u = plate.uniforms;

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.disable(gl.BLEND);
  gl.disable(gl.DEPTH_TEST);

  // 1x1 environment texture: the capture path is off, the shader just needs a bound sampler.
  const env = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, env);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));

  const rotation = new Float32Array(9);

  const renderPlate = ({ width, height, rotateX, rotateY, glare, pointerX, pointerY, settings }: PlateFrame) => {
    const cx = Math.cos(rotateX);
    const sx = Math.sin(rotateX);
    const cy = Math.cos(rotateY);
    const sy = Math.sin(rotateY);
    rotation.set([cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy]);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(plate.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, env);
    gl.uniform1i(u.uEnv ?? null, 0);
    gl.uniform2f(u.uEnvSize ?? null, 1, 1);
    gl.uniform2f(u.uSize ?? null, width, height);
    gl.uniform1f(u.uRadius ?? null, settings.radius);
    gl.uniform1f(u.uScale ?? null, canvas.width / Math.max(1, width));
    gl.uniformMatrix3fv(u.uRotate ?? null, false, rotation);
    gl.uniform1f(u.uCapture ?? null, 0);
    gl.uniform1f(u.uBlur ?? null, settings.blurStrength);
    gl.uniform1f(u.uRough ?? null, settings.roughness);
    gl.uniform1f(u.uMetal ?? null, settings.metalness);
    gl.uniform3fv(u.uTint ?? null, settings.tint);
    gl.uniform1f(u.uGray ?? null, settings.grayscale);
    gl.uniform1f(u.uWarp ?? null, settings.warp);
    gl.uniform1f(u.uWarpScale ?? null, settings.warpScale);
    gl.uniform1f(u.uShine ?? null, settings.shine);
    gl.uniform1f(u.uBevel ?? null, settings.bevel);
    gl.uniform1f(u.uGlare ?? null, glare);
    gl.uniform2f(u.uPointer ?? null, pointerX, pointerY);
    gl.uniform1f(u.uTheme ?? null, settings.theme);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const dispose = () => {
    if (gl.isContextLost()) return;
    gl.deleteTexture(env);
    gl.deleteBuffer(buffer);
    gl.deleteVertexArray(vao);
    gl.deleteProgram(plate.program);
  };

  return { renderPlate, dispose };
}
