// WebGL2 surface passes for the 3D viewer: authored PBR materials, MatCaps, texture-channel views, topology
// wires, point clouds, Gaussian splats and the revision ghost. cad-viewer.ts owns the canvas, camera, floor and
// ink passes and calls in here for these. The build appends this file to cad-viewer.js.
(() => {
  'use strict';

  /** Everything a pass needs from the host renderer for one frame. */
  interface SurfaceFrame {
    cam: any;
    state: any;
    width: number;
    height: number;
    dpr: number;
    light: boolean;
    upInfo: number[];
    partShape: number[];
    offsetShape: number[];
    explodeOn: boolean;
    clips: { n: number[]; d: number }[];
    buffers: { pos: WebGLBuffer; norm: WebGLBuffer; ao: WebGLBuffer; part: WebGLBuffer; group: WebGLBuffer; paint: WebGLBuffer; count: number };
  }

  const CHANNELS = ['lit', 'albedo', 'roughness', 'metallic', 'normals', 'uv'];
  const CHANNEL_LABELS = { lit: 'Lit', albedo: 'Albedo', roughness: 'Rough', metallic: 'Metal', normals: 'Normals', uv: 'UV' };
  const MATCAPS = ['clay', 'wax', 'pearl', 'chrome'];
  const MATCAP_LABELS = { clay: 'Clay', wax: 'Red wax', pearl: 'Pearl', chrome: 'Chrome' };
  const ENVIRONMENTS = ['studio', 'daylight', 'dusk'];
  const ENVIRONMENT_LABELS = { studio: 'Studio', daylight: 'Daylight', dusk: 'Dusk' };

  const SHARED_VS = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    uniform mat4 uVP;
    uniform sampler2D uOffsets;
    uniform vec2 uOffsetShape;
    uniform float uExplodeOn;
    vec3 groupOffset(float group) {
      if (uExplodeOn < 0.5 || group < -0.5) return vec3(0.0);
      float index = floor(group + 0.5);
      return texture(uOffsets, (vec2(mod(index, uOffsetShape.x), floor(index / uOffsetShape.x)) + 0.5) / uOffsetShape).xyz;
    }`;

  const SURFACE_VS = `${SHARED_VS}
    in vec3 aPos; in vec3 aNorm; in float aAo; in float aPart; in float aGroup; in vec4 aPaint; in vec2 aUv; in vec4 aColor;
    out vec3 vWorld; out vec3 vModel; out vec3 vNorm; out float vAo; flat out float vPart; out vec4 vPaint; out vec2 vUv; out vec4 vColor;
    void main() {
      vModel = aPos;
      vWorld = aPos + groupOffset(aGroup);
      vNorm = aNorm; vAo = aAo; vPart = aPart; vPaint = aPaint; vUv = aUv; vColor = aColor;
      gl_Position = uVP * vec4(vWorld, 1.0);
    }`;

  const SURFACE_FS = `#version 300 es
    precision highp float;
    precision highp sampler2D;
    in vec3 vWorld; in vec3 vModel; in vec3 vNorm; in float vAo; flat in float vPart; in vec4 vPaint; in vec2 vUv; in vec4 vColor;
    out vec4 outColor;
    uniform sampler2D uParts; uniform vec2 uPartShape;
    uniform sampler2D uBaseTex, uRoughTex, uMetalTex, uNormalTex, uEmissiveTex, uOcclusionTex;
    uniform vec4 uHasA; uniform vec2 uHasB;            // base, rough, metal, normal / emissive, occlusion
    uniform vec4 uRoughMask, uMetalMask;               // channel selectors
    uniform vec4 uBase; uniform vec3 uEmissive; uniform vec4 uMat; // metallic, roughness, normal scale, occlusion strength
    uniform vec3 uAlpha;                                // mode (0 opaque, 1 mask, 2 blend), cutoff, unlit
    uniform vec3 uEye, uRight, uUp, uUpInfo;
    uniform vec4 uClips[3]; uniform int uClipCount;
    uniform float uLight, uExposure, uColorSrgb, uHasSelection, uCavity, uRadius;
    uniform vec2 uLightRot;
    uniform int uKind, uChannel, uMatcap, uEnv;         // kind: 0 PBR, 1 MatCap
    const float PI = 3.14159265;
    vec3 toLinear(vec3 c) { return pow(max(c, vec3(0.0)), vec3(2.2)); }
    vec3 toDisplay(vec3 v) { return uUpInfo.x < 0.5 ? v.yzx : (uUpInfo.x < 1.5 ? v.zxy : v); }
    vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
    vec3 spin(vec3 v) { return vec3(uLightRot.x * v.x + uLightRot.y * v.y, -uLightRot.y * v.x + uLightRot.x * v.y, v.z); }
    vec3 environment(vec3 R, float rough) {
      R = spin(R);
      float up = clamp(R.z * 0.5 + 0.5, 0.0, 1.0);
      if (uEnv == 1) {
        vec3 sky = mix(vec3(0.62, 0.74, 0.92), vec3(0.24, 0.45, 0.86), smoothstep(0.5, 1.0, up));
        vec3 env = mix(vec3(0.24, 0.22, 0.19), sky, smoothstep(0.5 - 0.08 - rough * 0.3, 0.5 + 0.04 + rough * 0.3, up));
        float sun = max(dot(R, normalize(vec3(0.46, -0.56, 0.69))), 0.0);
        return env + vec3(1.0, 0.93, 0.8) * pow(sun, mix(420.0, 5.0, sqrt(rough))) * mix(7.0, 0.5, sqrt(rough));
      }
      if (uEnv == 2) {
        vec3 sky = mix(vec3(1.05, 0.52, 0.27), vec3(0.16, 0.18, 0.36), smoothstep(0.48, 0.86, up));
        vec3 env = mix(vec3(0.08, 0.07, 0.09), sky, smoothstep(0.42 - rough * 0.3, 0.54 + rough * 0.25, up));
        float sun = max(dot(R, normalize(vec3(0.80, -0.55, 0.22))), 0.0);
        return env + vec3(1.0, 0.58, 0.28) * pow(sun, mix(160.0, 3.0, sqrt(rough))) * mix(4.0, 0.5, sqrt(rough));
      }
      vec3 env = mix(vec3(0.10, 0.11, 0.13), vec3(0.42, 0.45, 0.50), smoothstep(0.0, 0.55, up));
      env = mix(env, vec3(0.86, 0.89, 0.94), smoothstep(0.46, 0.98, up));
      float soft = 0.04 + rough * 0.42;
      float top = smoothstep(0.72 - soft, 0.72 + soft, R.z) * smoothstep(0.52 + soft, 0.52 - soft, abs(R.x - 0.15));
      float side = smoothstep(0.62 - soft, 0.62 + soft, -R.x * 0.72 - R.y * 0.52 + R.z * 0.2);
      float rim = smoothstep(0.80 - soft, 0.80 + soft, R.x * 0.7 + R.y * 0.62);
      return env + vec3(1.35, 1.30, 1.22) * top * (1.0 - rough * 0.6) + vec3(0.62, 0.72, 0.88) * side * (1.0 - rough * 0.55) + vec3(0.5) * rim * (1.0 - rough * 0.6);
    }
    float ggx(float NdotH, float a) { float a2 = a * a, d = NdotH * NdotH * (a2 - 1.0) + 1.0; return a2 / (PI * d * d + 1e-5); }
    float smithV(float NdotV, float NdotL, float a) { float k = a * 0.5; return 0.25 / ((NdotV * (1.0 - k) + k) * (NdotL * (1.0 - k) + k) + 1e-4); }
    vec3 matcapColor(vec3 n) {
      float key = max(dot(n, normalize(vec3(-0.45, 0.62, 0.64))), 0.0), rim = pow(1.0 - max(n.z, 0.0), 2.4), fill = max(dot(n, normalize(vec3(0.7, -0.25, 0.6))), 0.0);
      if (uMatcap == 1) return vec3(0.42, 0.07, 0.045) * (0.35 + 0.95 * key) + vec3(0.9, 0.55, 0.45) * pow(key, 26.0) * 0.55 + vec3(0.42, 0.12, 0.08) * rim * 0.55 + vec3(0.08, 0.02, 0.02) * fill;
      if (uMatcap == 2) return mix(vec3(0.70, 0.67, 0.70), vec3(0.98, 0.95, 0.90), key) * (0.62 + 0.38 * n.z) + vec3(0.30, 0.42, 0.55) * rim * 0.45 + vec3(1.0) * pow(key, 40.0) * 0.35 + vec3(0.18, 0.08, 0.10) * fill;
      if (uMatcap == 3) {
        float band = smoothstep(-0.12, 0.10, n.y), top = smoothstep(0.35, 0.9, n.y);
        return mix(mix(vec3(0.05, 0.05, 0.06), vec3(0.42, 0.42, 0.44), smoothstep(-0.9, -0.15, n.y)), mix(vec3(0.72, 0.76, 0.82), vec3(1.0), top), band) + vec3(0.8) * pow(key, 60.0);
      }
      return vec3(0.40, 0.27, 0.19) * (0.26 + 0.92 * key + 0.20 * fill) + vec3(0.62, 0.66, 0.74) * rim * 0.26 + vec3(1.0, 0.95, 0.88) * pow(key, 18.0) * 0.13;
    }
    void main() {
      vec4 part = texture(uParts, (vec2(mod(floor(vPart + 0.5), uPartShape.x), floor(floor(vPart + 0.5) / uPartShape.x)) + 0.5) / uPartShape);
      // Derivatives before any discard so every pixel of the quad has them.
      vec3 dpx = dFdx(vWorld), dpy = dFdy(vWorld), dnx = dFdx(vNorm), dny = dFdy(vNorm);
      vec2 dux = dFdx(vUv), duy = dFdy(vUv);
      if (part.a > 0.25 && part.a < 0.75) discard;
      float clipDist = -1.0;
      for (int i = 0; i < 3; i++) if (i < uClipCount) { float d = dot(uClips[i].xyz, vModel) - uClips[i].w; clipDist = i == 0 ? d : min(clipDist, d); }
      if (uClipCount > 0 && clipDist > 0.0) discard;

      vec4 vertexColor = vec4(uColorSrgb > 0.5 ? toLinear(vColor.rgb) : vColor.rgb, vColor.a);
      vec4 base = uBase * vertexColor;
      if (uHasA.x > 0.5) { vec4 baseTex = textureGrad(uBaseTex, vUv, dux, duy); base *= vec4(toLinear(baseTex.rgb), baseTex.a); }
      if (uAlpha.x > 0.5 && uAlpha.x < 1.5 && base.a < uAlpha.y) discard;
      float metal = uMat.x * (uHasA.z > 0.5 ? dot(textureGrad(uMetalTex, vUv, dux, duy), uMetalMask) : 1.0);
      float rough = clamp(uMat.y * (uHasA.y > 0.5 ? dot(textureGrad(uRoughTex, vUv, dux, duy), uRoughMask) : 1.0), 0.045, 1.0);
      float selected = step(0.75, part.a);
      if (vPaint.a > 0.5) { base = vec4(toLinear(vPaint.rgb), 1.0); metal = 0.0; rough = 0.5; }

      vec3 flat_ = normalize(cross(dpx, dpy));
      vec3 N = length(vNorm) > 0.1 ? normalize(vNorm) : flat_;
      if (!gl_FrontFacing) N = -N;
      if (uHasA.w > 0.5 && uKind == 0) {
        vec3 p1 = cross(dpy, N), p2 = cross(N, dpx);
        vec3 T = p1 * dux.x + p2 * duy.x, B = p1 * dux.y + p2 * duy.y;
        float inv = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-30));
        vec3 m = textureGrad(uNormalTex, vUv, dux, duy).xyz * 2.0 - 1.0;
        m.xy *= uMat.z;
        m.y = -m.y; // glTF green points up the image, V runs down it
        N = normalize(mat3(T * inv, B * inv, N) * m);
      }
      vec3 Nd = toDisplay(N), V = toDisplay(normalize(uEye - vWorld));
      float occlusion = uHasB.y > 0.5 ? mix(1.0, textureGrad(uOcclusionTex, vUv, dux, duy).r, uMat.w) : 1.0;

      if (uChannel == 1) { outColor = vec4(pow(base.rgb, vec3(1.0 / 2.2)), 1.0); return; }
      if (uChannel == 2) { outColor = vec4(vec3(rough), 1.0); return; }
      if (uChannel == 3) { outColor = vec4(vec3(metal), 1.0); return; }
      if (uChannel == 4) { outColor = vec4(Nd * 0.5 + 0.5, 1.0); return; }
      if (uChannel == 5) {
        vec2 cell = floor(vUv * 8.0);
        float checker = mod(cell.x + cell.y, 2.0);
        outColor = vec4(mix(vec3(0.16, 0.18, 0.22), vec3(0.92), checker) * mix(vec3(1.0), vec3(0.45 + fract(vUv.x) * 0.55, 0.45 + fract(vUv.y) * 0.55, 0.9), 0.65), 1.0);
        return;
      }

      float cavity = 1.0;
      if (uCavity > 0.0) {
        float bend = (dot(dnx, dpx) / max(dot(dpx, dpx), 1e-20) + dot(dny, dpy) / max(dot(dpy, dpy), 1e-20)) * uRadius * 0.02 * (gl_FrontFacing ? 1.0 : -1.0);
        cavity = 1.0 + uCavity * (clamp(bend, 0.0, 1.0) * 0.45 - clamp(-bend, 0.0, 1.0) * 0.6);
      }
      vec3 color;
      if (uKind == 1) {
        vec3 view = vec3(dot(N, uRight), dot(N, uUp), dot(N, normalize(uEye - vWorld)));
        color = matcapColor(normalize(view)) * mix(0.72, 1.0, vAo) * 1.25;
        if (vPaint.a > 0.5) color = base.rgb * (0.35 + 0.9 * max(view.z, 0.0));
        else if (uColorSrgb > 0.5 || uColorSrgb < -0.5) color *= vertexColor.rgb * 1.6;
      } else if (uAlpha.z > 0.5) {
        color = base.rgb;
      } else {
        float NdotV = max(dot(Nd, V), 1e-3), a = rough * rough;
        vec3 F0 = mix(vec3(0.04), base.rgb, metal), diffuse = base.rgb * (1.0 - metal);
        vec3 sum = vec3(0.0);
        for (int i = 0; i < 3; i++) {
          vec3 L = i == 0 ? vec3(0.46, -0.56, 0.69) : (i == 1 ? vec3(-0.68, -0.28, 0.42) : vec3(-0.28, 0.74, 0.52));
          vec3 tint = i == 0 ? vec3(1.9, 1.8, 1.66) : (i == 1 ? vec3(0.42, 0.50, 0.62) : vec3(0.46, 0.48, 0.54));
          if (uEnv == 1) tint = i == 0 ? vec3(2.7, 2.5, 2.1) : vec3(0.12, 0.17, 0.26);
          if (uEnv == 2) { tint = i == 0 ? vec3(2.5, 1.35, 0.70) : vec3(0.14, 0.15, 0.30); if (i == 0) L = vec3(0.80, -0.55, 0.22); }
          L = normalize(vec3(uLightRot.x * L.x - uLightRot.y * L.y, uLightRot.y * L.x + uLightRot.x * L.y, L.z));
          float NdotL = max(dot(Nd, L), 0.0);
          if (NdotL <= 0.0) continue;
          vec3 H = normalize(L + V);
          vec3 F = F0 + (1.0 - F0) * pow(1.0 - max(dot(V, H), 0.0), 5.0);
          sum += (diffuse / PI * (1.0 - F) + F * ggx(max(dot(Nd, H), 0.0), a) * smithV(NdotV, NdotL, a)) * tint * NdotL;
        }
        vec4 r = rough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
        float a004 = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
        vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
        float ground = clamp((toDisplay(vModel).z - uUpInfo.y) / max(1e-4, uUpInfo.z), 0.0, 1.0);
        float ao = vAo * occlusion * (0.72 + 0.28 * ground * ground * (3.0 - 2.0 * ground));
        color = sum * mix(0.85, 1.0, vAo) + (diffuse * environment(Nd, 1.0) * 0.82 + environment(reflect(-V, Nd), rough) * (F0 * ab.x + ab.y)) * ao;
        color += uEmissive * (uHasB.x > 0.5 ? toLinear(texture(uEmissiveTex, vUv).rgb) : vec3(1.0));
      }
      color *= cavity * uExposure;
      if (selected > 0.5) color = mix(color, vec3(1.0, 0.22, 0.05) * (0.35 + 0.8 * max(dot(Nd, V), 0.0)), 0.55);
      else if (uHasSelection > 0.5) color = mix(vec3(dot(color, vec3(0.3, 0.59, 0.11))), color, 0.35) * 0.75;
      color = pow(uKind == 1 ? min(color, vec3(1.0)) : aces(color), vec3(1.0 / 2.2));
      outColor = vec4(color, uAlpha.x > 1.5 && vPaint.a < 0.5 ? base.a : 1.0);
    }`;

  const LINE_VS = `#version 300 es
    precision highp float;
    in vec3 aPos; uniform mat4 uVP; uniform vec4 uClips[3]; uniform int uClipCount; uniform float uBias; out float vClip;
    void main() {
      vClip = -1.0;
      for (int i = 0; i < 3; i++) if (i < uClipCount) { float d = dot(uClips[i].xyz, aPos) - uClips[i].w; vClip = i == 0 ? d : min(vClip, d); }
      gl_Position = uVP * vec4(aPos, 1.0);
      gl_Position.z -= uBias * gl_Position.w;
    }`;
  const LINE_FS = `#version 300 es
    precision highp float;
    in float vClip; uniform vec4 uColor; out vec4 outColor;
    void main() { if (vClip > 0.0) discard; outColor = uColor; }`;

  const POINT_VS = `#version 300 es
    precision highp float;
    in vec3 aPos; in vec4 aColor; uniform mat4 uVP; uniform float uSize; out vec4 vColor;
    void main() { vColor = aColor; gl_Position = uVP * vec4(aPos, 1.0); gl_PointSize = uSize; }`;
  const POINT_FS = `#version 300 es
    precision highp float;
    in vec4 vColor; uniform float uSize; out vec4 outColor;
    void main() { vec2 d = gl_PointCoord - 0.5; if (uSize > 2.5 && dot(d, d) > 0.25) discard; outColor = vec4(vColor.rgb, 1.0); }`;

  // Each splat is one instanced quad. Texture A holds position + RGBA bits, texture B the 3x3 covariance.
  const SPLAT_VS = `#version 300 es
    precision highp float;
    precision highp int;
    precision highp usampler2D;
    in vec2 aCorner; in uint aIndex;
    uniform usampler2D uPosColor; uniform highp sampler2D uCovariance;
    uniform mat4 uView, uProj; uniform vec2 uViewport; uniform float uOrtho, uScale;
    out vec4 vColor; out vec2 vPos;
    void main() {
      int i = int(aIndex);
      uvec4 a = texelFetch(uPosColor, ivec2(i & 2047, i >> 11), 0);
      vec4 c = uView * vec4(uintBitsToFloat(a.xyz), 1.0);
      vec4 p = uProj * c;
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      if (p.w <= 0.0 || abs(p.x) > p.w * 1.3 || abs(p.y) > p.w * 1.3 || p.z < -p.w) return;
      int j = i * 2;
      vec4 s = texelFetch(uCovariance, ivec2(j & 2047, j >> 11), 0), t = texelFetch(uCovariance, ivec2((j + 1) & 2047, (j + 1) >> 11), 0);
      mat3 S = mat3(s.x, s.y, s.z, s.y, s.w, t.x, s.z, t.x, t.y) * (uScale * uScale);
      vec2 f = vec2(uProj[0][0], uProj[1][1]) * uViewport * 0.5;
      float z = -c.z;
      mat3 J = uOrtho > 0.5 ? mat3(f.x, 0.0, 0.0, 0.0, f.y, 0.0, 0.0, 0.0, 0.0) : mat3(f.x / z, 0.0, 0.0, 0.0, f.y / z, 0.0, f.x * c.x / (z * z), f.y * c.y / (z * z), 0.0);
      mat3 T = J * mat3(uView);
      mat3 cov = T * S * transpose(T);
      float xx = cov[0][0] + 0.3, xy = cov[0][1], yy = cov[1][1] + 0.3;
      float mid = 0.5 * (xx + yy), rad = length(vec2(0.5 * (xx - yy), xy));
      float major = min(sqrt(2.0 * (mid + rad)), 1024.0), minor = min(sqrt(2.0 * max(mid - rad, 0.1)), 1024.0);
      vec2 dir = abs(xy) < 1e-6 ? (xx >= yy ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) : normalize(vec2(xy, mid + rad - xx));
      vPos = aCorner * 2.0;
      vColor = vec4(uvec4(a.w, a.w >> 8, a.w >> 16, a.w >> 24) & 255u) / 255.0;
      gl_Position = vec4(p.xy / p.w + (vPos.x * major * dir + vPos.y * minor * vec2(-dir.y, dir.x)) * 2.0 / uViewport, p.z / p.w, 1.0);
    }`;
  const SPLAT_FS = `#version 300 es
    precision highp float;
    in vec4 vColor; in vec2 vPos; out vec4 outColor;
    void main() { float d = dot(vPos, vPos); if (d > 4.0) discard; float a = exp(-d) * vColor.a; outColor = vec4(vColor.rgb * a, a); }`;

  function compile(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
    const prog = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vsSrc], [gl.FRAGMENT_SHADER, fsSrc]] as [number, string][]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`Surface shader: ${gl.getShaderInfoLog(sh)}`);
      gl.attachShader(prog, sh);
      gl.deleteShader(sh);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Surface link: ${gl.getProgramInfoLog(prog)}`);
    return prog;
  }

  /** Decodes a scene's embedded textures once; every renderer of that scene shares the bitmaps. */
  function prepareImages(scene): Promise<(ImageBitmap | null)[]> {
    if (!scene?.images?.some(Boolean)) return Promise.resolve([]);
    scene._bitmaps ||= Promise.all(scene.images.map((img) => (img
      ? createImageBitmap(new Blob([img.bytes], { type: img.mime }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(() => null)
      : null))).then((list) => { scene._bitmapList = list; return list; });
    return scene._bitmaps;
  }

  /** Passes only this module can draw; the WebGPU backend hands over to WebGL2 for them. */
  function needsSurface(scene, state): boolean {
    return Boolean(scene?.cloud || scene?.toolpath) || state.renderMode === 'pbr' || state.renderMode === 'matcap' || Boolean(state.look?.wire)
      || Boolean(state.pose) || Boolean(state.ghost?.length) || (state.healthLines?.length > 0) || (state.section?.on && state.section.also?.length > 0);
  }

  function create(gl: WebGL2RenderingContext) {
    let surface: WebGLProgram, line: WebGLProgram, point: WebGLProgram, splat: WebGLProgram;
    try {
      surface = compile(gl, SURFACE_VS, SURFACE_FS);
      line = compile(gl, LINE_VS, LINE_FS);
      point = compile(gl, POINT_VS, POINT_FS);
      splat = compile(gl, SPLAT_VS, SPLAT_FS);
    } catch (err) {
      console.warn('3D surface shaders unavailable:', err?.message || err);
      return null;
    }
    const locations = new Map<WebGLProgram, Map<string, WebGLUniformLocation>>();
    const attribLocs = new Map<WebGLProgram, Map<string, number>>();
    const u = (prog, name) => {
      let map = locations.get(prog);
      if (!map) locations.set(prog, map = new Map());
      if (!map.has(name)) map.set(name, gl.getUniformLocation(prog, name));
      return map.get(name);
    };
    const aLoc = (prog: WebGLProgram, name: string) => {
      let map = attribLocs.get(prog);
      if (!map) attribLocs.set(prog, map = new Map());
      let loc = map.get(name);
      if (loc === undefined) { loc = gl.getAttribLocation(prog, name); map.set(name, loc); }
      return loc;
    };
    const maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const FIRST_UNIT = 4; // 0-3 belong to the host renderer
    // Bind constant texture sampler units once at init instead of every frame.
    gl.useProgram(surface);
    gl.uniform1i(u(surface, 'uParts'), 0);
    gl.uniform1i(u(surface, 'uOffsets'), 1);
    ['uBaseTex', 'uRoughTex', 'uMetalTex', 'uNormalTex', 'uEmissiveTex', 'uOcclusionTex'].forEach((name, i) => gl.uniform1i(u(surface, name), FIRST_UNIT + i));
    gl.useProgram(splat);
    gl.uniform1i(u(splat, 'uPosColor'), FIRST_UNIT);
    gl.uniform1i(u(splat, 'uCovariance'), FIRST_UNIT + 1);
    const owned = { buffers: new Set<WebGLBuffer>(), textures: new Set<WebGLTexture>() };
    const buffer = (data, usage: number = gl.STATIC_DRAW) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      owned.buffers.add(b);
      return b;
    };
    const release = (b) => { if (b) { gl.deleteBuffer(b); owned.buffers.delete(b); } };
    const attribute = (prog, name, b, size, type: number = gl.FLOAT, normalized = false) => {
      const loc = aLoc(prog, name);
      if (loc < 0) return -1;
      if (!b) { gl.disableVertexAttribArray(loc); gl.vertexAttrib4f(loc, name === 'aColor' ? 1 : 0, name === 'aColor' ? 1 : 0, name === 'aColor' ? 1 : 0, name === 'aColor' ? 1 : 0); return -1; }
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, type, normalized, 0, 0);
      return loc;
    };
    const texture = (unit: number, filter: number, wrap: number) => {
      const t = gl.createTexture();
      owned.textures.add(t);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      return t;
    };
    const white = texture(FIRST_UNIT, gl.NEAREST, gl.REPEAT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    const cornerBuffer = buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    const clipsScratch = new Float32Array(12);
    const CHAN_MASKS = [
      new Float32Array([1, 0, 0, 0]),
      new Float32Array([0, 1, 0, 0]),
      new Float32Array([0, 0, 1, 0]),
      new Float32Array([0, 0, 0, 1]),
    ];

    // ----- per-scene resources -----
    let owner = null, uvBuffer = null, colorBuffer = null, runs = [], images = new Map<string, WebGLTexture>();
    const adopt = (scene) => {
      if (owner === scene) return;
      release(uvBuffer); release(colorBuffer);
      for (const t of images.values()) { gl.deleteTexture(t); owned.textures.delete(t); }
      images = new Map();
      owner = scene;
      uvBuffer = scene.uvs ? buffer(scene.uvs) : null;
      colorBuffer = scene.vertexColors ? buffer(scene.vertexColors) : null;
      runs = [];
      const mats = scene.triMaterials, n = scene.triParts.length;
      for (let t = 0; t < n; t++) {
        const m = mats ? mats[t] : -1, last = runs[runs.length - 1];
        if (last && last.material === m) last.count += 1; else runs.push({ material: m, start: t, count: 1 });
      }
    };
    const imageTexture = (scene, index, clamp) => {
      const bitmap = index >= 0 ? scene._bitmapList?.[index] : null;
      if (!bitmap) return null;
      const key = `${index}:${clamp ? 1 : 0}`;
      if (!images.has(key)) {
        const t = texture(FIRST_UNIT, gl.LINEAR_MIPMAP_LINEAR, clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
        gl.generateMipmap(gl.TEXTURE_2D);
        images.set(key, t);
      }
      return images.get(key);
    };

    const setClips = (prog, clips) => {
      clipsScratch.fill(0);
      const cnt = Math.min(3, clips.length);
      for (let i = 0; i < cnt; i++) {
        const c = clips[i];
        clipsScratch[i * 4] = c.n[0]; clipsScratch[i * 4 + 1] = c.n[1]; clipsScratch[i * 4 + 2] = c.n[2]; clipsScratch[i * 4 + 3] = c.d;
      }
      gl.uniform4fv(u(prog, 'uClips'), clipsScratch);
      gl.uniform1i(u(prog, 'uClipCount'), cnt);
    };

    const PLAIN = { baseColor: [0.62, 0.62, 0.62, 1], metallic: 0, roughness: 0.55, emissive: [0, 0, 0], normalScale: 1, occlusionStrength: 1, alphaMode: 'OPAQUE', alphaCutoff: 0.5, unlit: false, clamp: false, baseColorTex: -1, roughnessTex: -1, metallicTex: -1, normalTex: -1, emissiveTex: -1, occlusionTex: -1, roughnessChannel: 1, metallicChannel: 2 };
    const PLAIN_WHITE = { ...PLAIN, baseColor: [1, 1, 1, 1] };

    /** Draws the mesh with its authored materials (`pbr`) or a MatCap, including alpha-blended materials last. */
    function drawMesh(scene, f: SurfaceFrame) {
      adopt(scene);
      const { state, cam } = f, look = state.look || {}, matcap = state.renderMode === 'matcap';
      const p = surface;
      gl.useProgram(p);
      gl.uniformMatrix4fv(u(p, 'uVP'), false, cam.vp);
      gl.uniform2f(u(p, 'uPartShape'), f.partShape[0], f.partShape[1]);
      gl.uniform2f(u(p, 'uOffsetShape'), f.offsetShape[0], f.offsetShape[1]); gl.uniform1f(u(p, 'uExplodeOn'), f.explodeOn ? 1 : 0);
      gl.uniform3fv(u(p, 'uEye'), cam.eye); gl.uniform3fv(u(p, 'uRight'), cam.right); gl.uniform3fv(u(p, 'uUp'), cam.up);
      gl.uniform3f(u(p, 'uUpInfo'), f.upInfo[0], f.upInfo[1], f.upInfo[2]);
      gl.uniform1f(u(p, 'uLight'), f.light ? 1 : 0);
      const lightYaw = look.lightYaw || 0;
      gl.uniform2f(u(p, 'uLightRot'), Math.cos(lightYaw), Math.sin(lightYaw));
      gl.uniform1f(u(p, 'uExposure'), look.exposure || 1);
      // glTF vertex colours are linear, everything else stores display colours; -1 = linear but present.
      gl.uniform1f(u(p, 'uColorSrgb'), !scene.vertexColors ? 0 : /^(GLB|GLTF)$/.test(scene.format) ? -1 : 1);
      gl.uniform1f(u(p, 'uHasSelection'), state.selectedParts?.size ? 1 : 0);
      gl.uniform1f(u(p, 'uCavity'), look.cavity ?? (matcap ? 0.8 : 0));
      gl.uniform1f(u(p, 'uRadius'), scene.bounds.radius);
      gl.uniform1i(u(p, 'uKind'), matcap ? 1 : 0);
      gl.uniform1i(u(p, 'uChannel'), matcap ? 0 : Math.max(0, CHANNELS.indexOf(look.channel || 'lit')));
      gl.uniform1i(u(p, 'uMatcap'), Math.max(0, MATCAPS.indexOf(look.matcap || 'clay')));
      gl.uniform1i(u(p, 'uEnv'), Math.max(0, ENVIRONMENTS.indexOf(look.environment || 'studio')));
      setClips(p, f.clips);
      const b = f.buffers;
      const locs = [attribute(p, 'aPos', b.pos, 3), attribute(p, 'aNorm', b.norm, 3), attribute(p, 'aAo', b.ao, 1), attribute(p, 'aPart', b.part, 1), attribute(p, 'aGroup', b.group, 1),
        attribute(p, 'aPaint', b.paint, 4), attribute(p, 'aUv', uvBuffer, 2), attribute(p, 'aColor', colorBuffer, 4, gl.UNSIGNED_BYTE, true)];

      const useMaterial = (m) => {
        const t0 = uvBuffer ? imageTexture(scene, m.baseColorTex, m.clamp) : null;
        const t1 = uvBuffer ? imageTexture(scene, m.roughnessTex, m.clamp) : null;
        const t2 = uvBuffer ? imageTexture(scene, m.metallicTex, m.clamp) : null;
        const t3 = uvBuffer ? imageTexture(scene, m.normalTex, m.clamp) : null;
        const t4 = uvBuffer ? imageTexture(scene, m.emissiveTex, m.clamp) : null;
        const t5 = uvBuffer ? imageTexture(scene, m.occlusionTex, m.clamp) : null;
        gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT); gl.bindTexture(gl.TEXTURE_2D, t0 || white);
        gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + 1); gl.bindTexture(gl.TEXTURE_2D, t1 || white);
        gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + 2); gl.bindTexture(gl.TEXTURE_2D, t2 || white);
        gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + 3); gl.bindTexture(gl.TEXTURE_2D, t3 || white);
        gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + 4); gl.bindTexture(gl.TEXTURE_2D, t4 || white);
        gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + 5); gl.bindTexture(gl.TEXTURE_2D, t5 || white);
        gl.uniform4f(u(p, 'uHasA'), t0 ? 1 : 0, t1 ? 1 : 0, t2 ? 1 : 0, t3 ? 1 : 0);
        gl.uniform2f(u(p, 'uHasB'), t4 ? 1 : 0, t5 ? 1 : 0);
        gl.uniform4fv(u(p, 'uRoughMask'), CHAN_MASKS[m.roughnessChannel & 3]);
        gl.uniform4fv(u(p, 'uMetalMask'), CHAN_MASKS[m.metallicChannel & 3]);
        gl.uniform4fv(u(p, 'uBase'), m.baseColor); gl.uniform3fv(u(p, 'uEmissive'), m.emissive);
        gl.uniform4f(u(p, 'uMat'), m.metallic, m.roughness, m.normalScale, m.occlusionStrength);
        gl.uniform3f(u(p, 'uAlpha'), m.alphaMode === 'BLEND' ? 2 : m.alphaMode === 'MASK' ? 1 : 0, m.alphaCutoff, m.unlit ? 1 : 0);
      };
      const defaultMat = scene.vertexColors ? PLAIN_WHITE : PLAIN;
      const materialOf = (run) => (scene.materials && run.material >= 0 ? scene.materials[run.material] : null) || defaultMat;
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1, 1);
      if (matcap) {
        useMaterial(PLAIN_WHITE);
        gl.disable(gl.BLEND); gl.depthMask(true);
        gl.drawArrays(gl.TRIANGLES, 0, b.count);
      } else {
        for (const blended of [false, true]) {
          if (blended) { gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); } else { gl.disable(gl.BLEND); gl.depthMask(true); }
          let bound = null;
          for (const run of runs) {
            const m = materialOf(run);
            if ((m.alphaMode === 'BLEND') !== blended) continue;
            if (bound !== m) { useMaterial(m); bound = m; }
            gl.drawArrays(gl.TRIANGLES, run.start * 3, run.count * 3);
          }
        }
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      for (const loc of locs) if (loc >= 0) gl.disableVertexAttribArray(loc);
      gl.activeTexture(gl.TEXTURE0);
    }

    // ----- lines: topology wires, open-edge highlights -----
    const lineBuffers = new Map<string, { source: any; buffer: WebGLBuffer; count: number }>();
    function drawLines(key: string, positions: Float32Array, rgba: number[], f: SurfaceFrame, { xray = false, bias = 2e-5 } = {}) {
      let entry = lineBuffers.get(key);
      if (entry?.source !== positions) {
        release(entry?.buffer);
        entry = { source: positions, buffer: buffer(positions), count: positions.length / 3 };
        lineBuffers.set(key, entry);
      }
      if (!entry.count) return;
      gl.useProgram(line);
      gl.uniformMatrix4fv(u(line, 'uVP'), false, f.cam.vp);
      gl.uniform4fv(u(line, 'uColor'), rgba);
      gl.uniform1f(u(line, 'uBias'), bias);
      setClips(line, f.clips);
      gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      if (xray) gl.disable(gl.DEPTH_TEST);
      const loc = attribute(line, 'aPos', entry.buffer, 3);
      gl.drawArrays(gl.LINES, 0, entry.count);
      if (loc >= 0) gl.disableVertexAttribArray(loc);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
    }

    /** Authored polygon edges where the file has them, otherwise every triangle edge. */
    function wireEdges(scene): Float32Array {
      if (scene.wireEdges) return scene.wireEdges;
      if (scene._triWire) return scene._triWire;
      const pos = scene.positions, n = Math.min(scene.triParts.length, 1200000), out = new Float32Array(n * 18);
      for (let t = 0; t < n; t++) for (let e = 0; e < 3; e++) for (let c = 0; c < 3; c++) {
        out[t * 18 + e * 6 + c] = pos[t * 9 + e * 3 + c];
        out[t * 18 + e * 6 + 3 + c] = pos[t * 9 + ((e + 1) % 3) * 3 + c];
      }
      scene._triWire = out;
      return out;
    }

    let ghostSource = null, ghostBuffer = null;
    /** Surfaces that exist only in the previous revision, as a red veil. The timeline passes a tint for the unloaded shape. */
    function drawGhost(positions: Float32Array, f: SurfaceFrame, tint: number[] | null = null) {
      const [r, g, b, a] = tint || [0.93, 0.2, 0.2, 0.34];
      if (ghostSource !== positions) { release(ghostBuffer); ghostBuffer = buffer(positions); ghostSource = positions; }
      gl.useProgram(line);
      gl.uniformMatrix4fv(u(line, 'uVP'), false, f.cam.vp);
      gl.uniform4f(u(line, 'uColor'), r, g, b, a);
      gl.uniform1f(u(line, 'uBias'), 1e-5);
      setClips(line, f.clips);
      // The canvas must stay opaque under the veil, or captures show it as a dark patch.
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      const loc = attribute(line, 'aPos', ghostBuffer, 3);
      gl.drawArrays(gl.TRIANGLES, 0, positions.length / 3);
      if (loc >= 0) gl.disableVertexAttribArray(loc);
      gl.depthMask(true); gl.disable(gl.BLEND);
    }

    // ----- point clouds and splats -----
    let cloudSource = null, colorSource = null, cloudPos = null, cloudColor = null, posColorTex = null, covarianceTex = null, indexBuffer = null, order: Uint32Array | null = null, sortedFor = '';
    const TEX_W = 2048;
    const splatPosColor = (cloud, colors) => {
      const h = Math.ceil(cloud.count / TEX_W), bits = new Uint32Array(TEX_W * h * 4);
      const pos = new Uint32Array(cloud.positions.buffer, cloud.positions.byteOffset, cloud.count * 3);
      for (let i = 0; i < cloud.count; i++) {
        bits[i * 4] = pos[i * 3]; bits[i * 4 + 1] = pos[i * 3 + 1]; bits[i * 4 + 2] = pos[i * 3 + 2];
        bits[i * 4 + 3] = (colors[i * 4] | (colors[i * 4 + 1] << 8) | (colors[i * 4 + 2] << 16) | (colors[i * 4 + 3] << 24)) >>> 0;
      }
      posColorTex ||= texture(FIRST_UNIT, gl.NEAREST, gl.CLAMP_TO_EDGE);
      gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT); gl.bindTexture(gl.TEXTURE_2D, posColorTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, TEX_W, h, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, bits);
    };
    const splatCovariance = (cloud) => {
      const h = Math.ceil(cloud.count * 2 / TEX_W), out = new Float32Array(TEX_W * h * 4), { rotations: q, scales: s } = cloud;
      for (let i = 0; i < cloud.count; i++) {
        const i4 = i * 4, i3 = i * 3;
        const w = q[i4], x = q[i4 + 1], y = q[i4 + 2], z = q[i4 + 3];
        const a = s[i3], b = s[i3 + 1], c = s[i3 + 2];
        const m0 = (1 - 2 * (y * y + z * z)) * a, m1 = 2 * (x * y - w * z) * b, m2 = 2 * (x * z + w * y) * c;
        const m3 = 2 * (x * y + w * z) * a, m4 = (1 - 2 * (x * x + z * z)) * b, m5 = 2 * (y * z - w * x) * c;
        const m6 = 2 * (x * z - w * y) * a, m7 = 2 * (y * z + w * x) * b, m8 = (1 - 2 * (x * x + y * y)) * c;
        const o = i * 8;
        out[o] = m0 * m0 + m1 * m1 + m2 * m2;
        out[o + 1] = m0 * m3 + m1 * m4 + m2 * m5;
        out[o + 2] = m0 * m6 + m1 * m7 + m2 * m8;
        out[o + 3] = m3 * m3 + m4 * m4 + m5 * m5;
        out[o + 4] = m3 * m6 + m4 * m7 + m5 * m8;
        out[o + 5] = m6 * m6 + m7 * m7 + m8 * m8;
      }
      covarianceTex ||= texture(FIRST_UNIT + 1, gl.NEAREST, gl.CLAMP_TO_EDGE);
      gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + 1); gl.bindTexture(gl.TEXTURE_2D, covarianceTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TEX_W, h, 0, gl.RGBA, gl.FLOAT, out);
    };

    let indexBufBytes = 0;
    function drawCloud(cloud, f: SurfaceFrame) {
      const { state, cam } = f, colors = state.cloudColors || cloud.colors, view = state.points || {};
      const isSplat = cloud.kind === 'splat' && !view.asPoints && cloud.count <= maxTexSize * TEX_W / 2;
      if (cloudSource !== cloud) {
        cloudSource = cloud; colorSource = null; sortedFor = ''; order = null;
        release(cloudPos); release(cloudColor); cloudPos = cloudColor = null;
        if (cloud.kind === 'splat') splatCovariance(cloud);
      }
      if (colorSource !== colors || (!isSplat && !cloudPos) || (isSplat && !posColorTex)) {
        colorSource = colors;
        cloudPos ||= isSplat ? null : buffer(cloud.positions);
        release(cloudColor);
        cloudColor = isSplat ? null : buffer(colors);
        if (cloud.kind === 'splat') splatPosColor(cloud, colors);
      }
      if (!isSplat) {
        cloudPos ||= buffer(cloud.positions);
        cloudColor ||= buffer(colors);
        gl.useProgram(point);
        gl.uniformMatrix4fv(u(point, 'uVP'), false, cam.vp);
        gl.uniform1f(u(point, 'uSize'), Math.max(1, (view.size || 2) * f.dpr));
        gl.disable(gl.BLEND); gl.depthMask(true);
        const locs = [attribute(point, 'aPos', cloudPos, 3), attribute(point, 'aColor', cloudColor, 4, gl.UNSIGNED_BYTE, true)];
        gl.drawArrays(gl.POINTS, 0, Math.max(1, Math.min(cloud.count, Math.round(cloud.count * (view.budget ?? 1)))));
        for (const loc of locs) if (loc >= 0) gl.disableVertexAttribArray(loc);
        return;
      }
      const dir = cam.forward, key = `${dir[0].toFixed(2)},${dir[1].toFixed(2)},${dir[2].toFixed(2)}`;
      // Re-sorting a million splats costs ~15 ms: small turns reuse the previous order while dragging.
      if (key !== sortedFor && !(state.dragging && order && cloud.count > 1500000)) {
        sortedFor = key;
        order ||= new Uint32Array(cloud.count);
        (globalThis as any).cadAnalysis.sortByDepth(cloud.positions, cloud.count, dir, order);
        if (!indexBuffer) {
          indexBuffer = buffer(order, gl.DYNAMIC_DRAW);
          indexBufBytes = order.byteLength;
        } else {
          gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
          if (indexBufBytes === order.byteLength) gl.bufferSubData(gl.ARRAY_BUFFER, 0, order);
          else { gl.bufferData(gl.ARRAY_BUFFER, order, gl.DYNAMIC_DRAW); indexBufBytes = order.byteLength; }
        }
      }
      gl.useProgram(splat);
      gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT); gl.bindTexture(gl.TEXTURE_2D, posColorTex);
      gl.activeTexture(gl.TEXTURE0 + FIRST_UNIT + 1); gl.bindTexture(gl.TEXTURE_2D, covarianceTex);
      gl.uniformMatrix4fv(u(splat, 'uView'), false, cam.view); gl.uniformMatrix4fv(u(splat, 'uProj'), false, cam.proj);
      gl.uniform2f(u(splat, 'uViewport'), f.width, f.height);
      gl.uniform1f(u(splat, 'uOrtho'), cam.isOrtho ? 1 : 0);
      gl.uniform1f(u(splat, 'uScale'), view.splatScale || 1);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
      const corner = attribute(splat, 'aCorner', cornerBuffer, 2);
      const idx = aLoc(splat, 'aIndex');
      gl.bindBuffer(gl.ARRAY_BUFFER, indexBuffer);
      gl.enableVertexAttribArray(idx);
      gl.vertexAttribIPointer(idx, 1, gl.UNSIGNED_INT, 0, 0);
      gl.vertexAttribDivisor(idx, 1);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cloud.count);
      gl.vertexAttribDivisor(idx, 0);
      gl.disableVertexAttribArray(idx);
      if (corner >= 0) gl.disableVertexAttribArray(corner);
      gl.depthMask(true); gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0);
    }

    function dispose() {
      for (const b of owned.buffers) gl.deleteBuffer(b);
      for (const t of owned.textures) gl.deleteTexture(t);
      for (const p of [surface, line, point, splat]) gl.deleteProgram(p);
    }
    return { drawMesh, drawLines, wireEdges, drawGhost, drawCloud, dispose };
  }

  (globalThis as any).cadLookdev = { create, prepareImages, needsSurface, CHANNELS, CHANNEL_LABELS, MATCAPS, MATCAP_LABELS, ENVIRONMENTS, ENVIRONMENT_LABELS };
})();
