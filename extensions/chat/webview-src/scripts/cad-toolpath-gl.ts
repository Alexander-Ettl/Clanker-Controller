// Draws the G-code view: moves, material, machine parts and the light on them. One key light casts real shadows, a height
// map of the work from above darkens corners and cavities, and metal reflects a small studio.
// cad-toolpath.ts decides what to show. Appended to cad-viewer.js by the build.
(() => {
  'use strict';

  type Vec3 = number[];
  interface PathFrame { cam: any; light: boolean; dpr: number; width: number; height: number; fullHeight: number }

  const G = () => (globalThis as any).cadGcode;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const SUN = ((v) => v.map((x) => x / Math.hypot(...v)))([-0.46, -0.42, 0.78]);
  const UNIT = { cells: 4, sun: 5, tool: 6, above: 7 };

  // ---------- Light ----------
  const STUDIO = `
    uniform vec3 uEye, uForward; uniform float uOrtho, uLight, uRadius;
    uniform highp sampler2DShadow uSunMap, uToolMap; uniform highp sampler2D uAboveMap;
    uniform mat4 uSun; uniform vec3 uMid; uniform vec4 uSpot;
    const vec3 SUN = vec3(${SUN.map((v) => v.toFixed(5)).join(', ')});
    vec3 viewFrom(vec3 p) { return uOrtho > 0.5 ? -uForward : normalize(uEye - p); }
    vec3 linear(vec3 c) { return c * c * (c * 0.305306 + 0.682171) + c * 0.012523; }
    /** Share of the key light that arrives: 1 lit, 0 in shadow. */
    float sunlit(vec3 p, vec3 n) {
      vec4 q = uSun * vec4(p + n * uRadius * 0.006, 1.0); vec3 s = q.xyz * 0.5 + 0.5;
      if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) return 1.0;
      s.z -= 0.0008;
      float sum = 0.0;
      for (int i = 0; i < TAPS; i++) {
        float a = float(i) * 2.39996, r = sqrt((float(i) + 0.5) / float(TAPS)) * 0.0052; vec3 at = vec3(s.xy + r * vec2(cos(a), sin(a)), s.z);
        sum += min(texture(uSunMap, at), texture(uToolMap, at));
      }
      return sum / float(TAPS);
    }
    /** Share of the sky that is free above a point: corners, pockets and infill get darker. */
    float openSky(vec3 p, vec3 n) {
      vec3 o = p + n * uRadius * (0.004 + 0.009 * (1.0 - abs(n.z))); float shut = 0.0;
      for (int i = 0; i < SKY; i++) {
        float a = float(i) * 2.39996 + 0.4, r = (float(i) + 0.6) / float(SKY); r = r * r * 0.17 + 0.006;
        vec2 uv = ((o.xy + r * uRadius * vec2(cos(a), sin(a))) - uMid.xy) / (2.6 * uRadius) + 0.5;
        float top = uMid.z + 1.3 * uRadius * (1.0 - 2.0 * texture(uAboveMap, uv).r), up = (top - o.z) / (r * uRadius) - 0.12;
        if (up > 0.0) shut += up / sqrt(1.0 + up * up);
      }
      return 1.0 - shut / float(SKY);
    }
    vec3 studio(vec3 r, float rough) {
      vec3 low = mix(vec3(0.10, 0.11, 0.135), vec3(0.42, 0.44, 0.48), uLight), mid = mix(vec3(0.36, 0.385, 0.44), vec3(0.66, 0.69, 0.74), uLight), high = mix(vec3(0.52, 0.56, 0.64), vec3(0.95, 0.97, 1.0), uLight);
      float soft = 0.12 + rough * 0.6;
      vec3 c = mix(mix(low, mid, smoothstep(-0.5 - soft, 0.15 + soft, r.z)), high, smoothstep(0.35 - soft * 0.5, 1.0, r.z));
      float box = smoothstep(0.34 + soft, 0.34 - soft, abs(dot(r, vec3(0.72, -0.69, 0.0)))) * smoothstep(0.2 - soft, 0.62 + soft, dot(r, vec3(-0.5, -0.5, 0.7)));
      float strip = smoothstep(0.16 + soft * 0.6, 0.12 - soft * 0.4, abs(dot(r, normalize(vec3(0.5, 0.8, 0.0))) - 0.1)) * smoothstep(-0.4, 0.4, dot(r, normalize(vec3(0.85, -0.5, 0.1))));
      return c + (vec3(1.05, 1.0, 0.93) * box * 0.95 + vec3(0.62, 0.76, 1.0) * strip * 0.4) * (1.0 - rough * 0.55);
    }
    vec3 shade(vec3 srgb, float metal, float rough, vec3 n, vec3 v, vec3 p) {
      vec3 base = linear(srgb);
      if (rough > 1.0) return srgb;
      float key = max(0.0, dot(n, SUN)), sun = key > 0.0 ? sunlit(p, n) : 0.0, sky = openSky(p, n), nv = clamp(dot(n, v), 0.02, 1.0);
      vec3 f0 = mix(vec3(0.04), base, metal), fres = f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
      vec3 fill = mix(mix(vec3(0.19, 0.205, 0.245), vec3(0.36, 0.38, 0.42), uLight), mix(vec3(0.44, 0.48, 0.56), vec3(0.62, 0.64, 0.68), uLight), n.z * 0.5 + 0.5) + 0.1 * max(0.0, dot(n, v));
      vec3 h = normalize(SUN + v); float a = rough * rough, a2 = a * a, nh = max(0.0, dot(n, h)), d = nh * nh * (a2 - 1.0) + 1.0;
      float glint = min(6.0, a2 / (3.14159 * d * d)) * 0.25;
      float occ = mix(0.3, 1.0, sky);
      vec3 c = base * (1.0 - metal) * (fill * occ + vec3(1.0, 0.965, 0.91) * key * sun * 0.86);
      c += fres * studio(reflect(-v, n), rough) * occ * mix(1.0, 0.42 + 0.58 * sun, step(0.001, key));
      c += (f0 * 0.9 + 0.04) * glint * key * sun * vec3(1.0, 0.96, 0.9) * 1.5;
      if (uSpot.w > 0.0) { vec3 to = uSpot.xyz - p; float far = length(to) / uSpot.w; c += vec3(1.0, 0.3, 0.12) * (0.25 + base) * 1.6 / (1.0 + 60.0 * far * far) * smoothstep(1.0, 0.2, far); }
      c = c / (1.0 + max(vec3(0.0), c - 0.72) * 0.75);
      return mix(12.92 * c, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    }`;

  // ---------- Moves ----------
  // Every move is one instanced ribbon that turns to the camera, with round ends. Printed beads have their real width and
  // height and are lit as if round; all other moves keep the same width in pixels at any zoom.
  const PATH_VS = `#version 300 es
    precision highp float; precision highp int;
    in vec3 aFrom, aTo; in vec4 aColor; in vec2 aSize;
    uniform mat4 uVP; uniform vec3 uEye, uForward; uniform float uOrtho, uPixel, uWidth, uTip, uBias; uniform int uLast; uniform uint uShow;
    out vec3 vColor, vSide, vDir, vPos; out vec3 vCap; out float vBead, vDash; flat out int vKind;
    void main() {
      int kind = int(aColor.a * 255.0 + 0.5); vKind = kind;
      vec3 to = gl_InstanceID == uLast ? mix(aFrom, aTo, uTip) : aTo, d = to - aFrom;
      float len = length(d);
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      if (((uShow >> kind) & 1u) == 0u || len < 1e-7) return;
      bool end = (gl_VertexID & 1) == 1; float s = (gl_VertexID & 2) == 2 ? 1.0 : -1.0;
      vec3 dir = d / len, p = end ? to : aFrom, view = uOrtho > 0.5 ? -uForward : normalize(uEye - p), side = cross(view, dir);
      float across = length(side), px = uPixel * (uOrtho > 0.5 ? 1.0 : max(1e-6, dot(p - uEye, uForward)));
      side = across > 1e-4 ? side / across : normalize(cross(view, abs(view.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0)));
      vBead = aSize.x > 0.0 ? 1.0 : 0.0;
      float reach = 0.5 * uWidth * px, cap = reach;
      if (vBead > 0.5) {
        vec3 flatSide = cross(dir, vec3(0.0, 0.0, 1.0)); float f = length(flatSide);
        flatSide = f > 1e-4 ? flatSide / f : vec3(1.0, 0.0, 0.0);
        reach = max(0.35 * px, 0.5 * length(vec2(aSize.x * dot(side, flatSide), aSize.y * side.z)));
        p.z -= aSize.y * 0.5; cap = 0.5 * aSize.x;
      }
      p += dir * (end ? cap : -cap) + side * s * reach;
      // Across, distance past the start, distance past the end; both in cap lengths.
      float along = end ? len + cap : -cap;
      vCap = vec3(s, -along / max(cap, 1e-9), (along - len) / max(cap, 1e-9)); vDash = along / max(px, 1e-9);
      vSide = side; vDir = dir; vColor = aColor.rgb; vPos = p;
      gl_Position = uVP * vec4(p, 1.0);
      gl_Position.z -= uBias * gl_Position.w;
    }`;
  const PATH_FS = `#version 300 es
    precision highp float; precision highp int;
    #define TAPS 6
    #define SKY 10
    in vec3 vColor, vSide, vDir, vPos; in vec3 vCap; in float vBead, vDash; flat in int vKind; uniform float uAlpha, uDash; out vec4 outColor;
    #ifndef DEPTH
    ${STUDIO}
    #endif
    void main() {
      float past = max(0.0, max(vCap.y, vCap.z)), a = vCap.x;
      if (past * past + a * a > 1.0) discard;
      #ifdef DEPTH
      if (vBead < 0.5) discard;
      outColor = vec4(1.0);
      #else
      vec3 c = vColor;
      if (vBead > 0.5) {
        vec3 v = viewFrom(vPos), up = normalize(cross(vDir, vSide)); if (dot(up, v) < 0.0) up = -up;
        float tip = vCap.z > vCap.y ? past : -past;
        vec3 n = normalize(vSide * a + up * sqrt(max(0.04, 1.0 - a * a - past * past)) + vDir * tip);
        c = shade(c, 0.0, 0.42, n, v, vPos);
      } else {
        if ((vKind == ${16} || vKind == ${21}) && fract(vDash / uDash) > 0.56) discard;
        c *= 1.06 - 0.22 * a * a;
      }
      outColor = vec4(c, uAlpha);
      #endif
    }`;

  // ---------- Material ----------
  // The block is a grid read from a texture, so a carved frame costs one small upload and no geometry. Rows are strips.
  const FIELD_VS = `#version 300 es
    precision highp float; precision highp int; precision highp sampler2D;
    uniform sampler2D uCells; uniform mat4 uVP; uniform ivec2 uSize; uniform float uCell, uFloor; uniform vec3 uMin; uniform int uSide;
    out vec3 vPos, vNorm; out vec2 vCell, vWall; out float vEdge, vTop;
    float at(ivec2 c) { return texelFetch(uCells, clamp(c, ivec2(0), uSize - 1), 0).r; }
    /** The gentler of the slopes on both sides, so a surface next to a wall stays flat. */
    float slope(float a, float m, float b) { float l = m - a, r = b - m; return l * r <= 0.0 ? 0.0 : abs(l) < abs(r) ? l : r; }
    void main() {
      ivec2 c; float z;
      if (uSide == 0 || uSide == 5) c = ivec2(gl_VertexID >> 1, gl_InstanceID + (gl_VertexID & 1));
      else { int i = gl_VertexID >> 1; c = uSide == 1 ? ivec2(i, 0) : uSide == 2 ? ivec2(i, uSize.y - 1) : uSide == 3 ? ivec2(0, i) : ivec2(uSize.x - 1, i); }
      vec2 cell = texelFetch(uCells, c, 0).rg; z = uSide == 5 || (uSide > 0 && (gl_VertexID & 1) == 0) ? uFloor : cell.r;
      float rest = mod(cell.g, 65536.0); vec2 pull = (vec2(floor(rest / 256.0), mod(rest, 256.0)) - 128.0) / 127.0;
      vNorm = vec3(-slope(at(c - ivec2(1, 0)), cell.r, at(c + ivec2(1, 0))), -slope(at(c - ivec2(0, 1)), cell.r, at(c + ivec2(0, 1))), uCell);
      // The pull points straight off the wall, so round corners get a smooth wall normal. Low corners are pulled the other way.
      bool low = dot(pull, pull) > 0.0 && at(c + ivec2(sign(pull) * step(0.38, abs(normalize(pull + 1e-9))))) > cell.r + 1e-3;
      vWall = low ? -pull : pull; vEdge = dot(pull, pull) > 0.0 ? (low ? -1.0 : 1.0) : c.x == 0 || c.y == 0 || c.x == uSize.x - 1 || c.y == uSize.y - 1 ? 1.0 : 0.0;
      vTop = cell.r; vCell = vec2(c); vPos = vec3(uMin.xy + (vec2(c) + pull) * uCell, z);
      gl_Position = uVP * vec4(vPos, 1.0);
    }`;
  const FIELD_FS = `#version 300 es
    precision highp float; precision highp int; precision highp sampler2D;
    #define TAPS 12
    #define SKY 20
    in vec3 vPos, vNorm; in vec2 vCell, vWall; in float vEdge, vTop; uniform sampler2D uCells; uniform vec3 uRaw, uCut, uTints[10]; uniform float uFloor, uTint; uniform int uSide; out vec4 outColor;
    #ifndef DEPTH
    ${STUDIO}
    #endif
    void main() {
      if (vTop <= uFloor + 1e-3 && (uSide == 0 || uSide == 5)) discard;
      #ifdef DEPTH
      outColor = vec4(1.0);
      #else
      vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos))), v = viewFrom(vPos); if (dot(n, v) < 0.0) n = -n;
      vec3 soft = normalize(vNorm); if (uSide == 0 && n.z > 0.5 && dot(n, soft) > 0.86) n = soft;
      else if (uSide == 0 && n.z < 0.35 && dot(vWall, vWall) > 0.01) { vec3 w = normalize(vec3(vWall, 0.0)); if (dot(w, v) < 0.0) w = -w; n = w; }
      float wide = fwidth(vEdge), rim = uSide == 0 && n.z > 0.5 ? smoothstep(1.0 - 1.9 * wide, 1.0 - 0.7 * wide, abs(vEdge)) * sign(vEdge) * smoothstep(0.7, 0.3, wide) : 0.0;
      float mark = floor(texelFetch(uCells, ivec2(vCell + 0.5), 0).g / 65536.0) - 1.0;
      if (mark < 0.0 && uSide == 0) { outColor = vec4(shade(vec3(0.95, 0.2, 0.2), 0.0, 0.6, n, v, vPos) * 0.55 + vec3(0.42, 0.09, 0.09), 1.0); return; }
      bool raw = uSide > 0 || mark == 0.0;
      vec3 c = raw ? uRaw : mix(uCut, uTints[(int(mark) - 1) % 10], uTint);
      c = shade(c, raw ? 0.3 : 0.45, raw ? 0.62 : 0.4, n, v, vPos);
      // Edges catch the light and inner corners hold a little shade, as on a deburred part.
      outColor = vec4(rim > 0.0 ? mix(c, vec3(1.0), rim * mix(0.4, 0.7, uLight)) : c * (1.0 + rim * 0.28), 1.0);
      #endif
    }`;
  // Turned parts are the bar profile spun round, with the quarter facing the viewer cut open to show the bore.
  const TURN_VS = `#version 300 es
    precision highp float; precision highp int; precision highp sampler2D;
    uniform sampler2D uCells; uniform mat4 uVP; uniform ivec2 uSize; uniform float uCell; uniform vec3 uMin; uniform int uSide, uRound;
    out vec3 vPos, vNorm; out vec2 vWall; out float vIn;
    vec2 at(int c) { vec2 w = texelFetch(uCells, ivec2(clamp(c, 0, uSize.x - 1), 0), 0).rg; w.r = max(w.r, w.g); return w; }
    float slope(float a, float m, float b) { float l = m - a, r = b - m; return l * r <= 0.0 ? 0.0 : abs(l) < abs(r) ? l : r; }
    void main() {
      int c = gl_VertexID >> 1, k = gl_VertexID & 1; vec2 wall = at(c), a = at(c - 1), b = at(c + 1);
      bool rim = c == 0 || c == uSize.x - 1;
      float angle, r;
      if (uSide < 2) { angle = radians(180.0 + 270.0 * float(gl_InstanceID + k) / float(uRound)); r = uSide == 0 ? (rim ? wall.g : wall.r) : wall.g; }
      else { angle = radians(uSide == 2 ? 180.0 : 90.0); r = k == 1 ? wall.r : wall.g; }
      vWall = wall; vIn = r; vPos = vec3(uMin.x + float(c) * uCell, r * cos(angle), r * sin(angle));
      float lean = uSide == 0 ? slope(a.r, wall.r, b.r) : slope(a.g, wall.g, b.g), out1 = uSide == 0 ? 1.0 : -1.0;
      vNorm = uSide < 2 ? normalize(vec3(-lean * out1, vec2(cos(angle), sin(angle)) * out1 * uCell)) : uSide == 2 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, -1.0, 0.0);
      gl_Position = uVP * vec4(vPos, 1.0);
    }`;
  const TURN_FS = `#version 300 es
    precision highp float; precision highp int;
    #define TAPS 12
    #define SKY 16
    in vec3 vPos, vNorm; in vec2 vWall; in float vIn; uniform vec3 uRaw, uCut; uniform float uBar; uniform int uSide; out vec4 outColor;
    #ifndef DEPTH
    ${STUDIO}
    #endif
    void main() {
      if (vWall.r - vWall.g < 1e-3) discard;
      #ifdef DEPTH
      outColor = vec4(1.0);
      #else
      vec3 g = normalize(cross(dFdx(vPos), dFdy(vPos))), v = viewFrom(vPos), n = normalize(vNorm);
      if (dot(g, n) < 0.0) g = -g;
      // Shoulders are steeper than the averaged normal says.
      if (uSide < 2 && abs(g.x) > 0.8 && abs(n.x) < 0.8) n = dot(g, v) < 0.0 ? -g : g;
      if (uSide > 1) {
        // The cut face: calm, evenly lit, with a fine section hatch.
        float t = vPos.x + length(vPos.yz), gap = uBar * 0.11, w = fwidth(t), line = 1.0 - smoothstep(w * 0.6, w * 1.6, abs(fract(t / gap) - 0.5) * gap);
        vec3 c = mix(uCut, vec3(0.36, 0.6, 0.9), 0.3);
        c = shade(c, 0.0, 0.7, n, v, vPos);
        outColor = vec4(mix(c, c * 0.72, line * 0.6), 1.0); return;
      }
      bool raw = uSide == 0 && vIn > uBar - 0.02;
      // Fine turning marks, only while they are wider than a pixel.
      float pitch = uBar * 0.012, seen = smoothstep(0.5, 0.15, fwidth(vPos.x) / pitch);
      if (!raw) n = normalize(n + vec3(sin(vPos.x / pitch * 6.28318) * 0.07 * seen, 0.0, 0.0));
      outColor = vec4(shade(raw ? uRaw : uCut, raw ? 0.4 : 0.85, raw ? 0.6 : 0.33, n, v, vPos), 1.0);
      #endif
    }`;

  // ---------- Machine parts ----------
  const SOLID_VS = `#version 300 es
    precision highp float; in vec3 aPos, aNorm, aPaint; in vec2 aGloss; uniform mat4 uVP; uniform vec3 uAt, uAxis; uniform vec2 uSpin; out vec3 vPos, vNorm, vPaint; out vec2 vGloss; out float vUp;
    vec3 spun(vec3 p) { return p * uSpin.x + cross(uAxis, p) * uSpin.y + uAxis * dot(uAxis, p) * (1.0 - uSpin.x); }
    void main() { vUp = dot(aPos, uAxis); vPos = spun(aPos) + uAt; vNorm = spun(aNorm); vPaint = aPaint; vGloss = aGloss; gl_Position = uVP * vec4(vPos, 1.0); }`;
  const SOLID_FS = `#version 300 es
    precision highp float; precision highp int;
    #define TAPS 6
    #define SKY 10
    in vec3 vPos, vNorm, vPaint; in vec2 vGloss; in float vUp; uniform vec2 uFade, uClose; uniform float uGlow; uniform vec3 uFrom, uLook; out vec4 outColor;
    #ifndef DEPTH
    ${STUDIO}
    #endif
    void main() {
      float left = 1.0 - smoothstep(uFade.x, uFade.y, vUp);
      left *= smoothstep(uClose.x, uClose.y, dot(vPos - uFrom, uLook));
      if (left < 0.004) discard;
      #ifdef DEPTH
      // A dissolving part throws a dissolving shadow.
      if (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) > left) discard;
      outColor = vec4(1.0);
      #else
      vec3 v = viewFrom(vPos), n = normalize(vNorm);
      if (uGlow > 0.0) { float core = pow(max(0.0, abs(dot(n, v))), 1.6); outColor = vec4(mix(vPaint, vec3(1.0, 0.9, 0.82), core * core * 0.75) * core * uGlow, 0.0); return; }
      vec3 c = shade(vPaint, vGloss.x, vGloss.y, n, v, vPos);
      // A thin edge light lifts dark machine parts off a dark backdrop.
      if (vGloss.y <= 1.0) c += mix(vec3(0.20, 0.25, 0.34), vec3(0.03), uLight) * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);
      outColor = vec4(c * left, left);
      #endif
    }`;
  // The ground under the work: only a shadow, or the plate of a printer.
  const GROUND_VS = `#version 300 es
    precision highp float; precision highp int; uniform mat4 uVP; uniform vec4 uArea; uniform float uZ; out vec3 vPos;
    void main() { vPos = vec3(mix(uArea.xy, uArea.zw, vec2(gl_VertexID & 1, gl_VertexID >> 1)), uZ); gl_Position = uVP * vec4(vPos, 1.0); }`;
  const GROUND_FS = `#version 300 es
    precision highp float; precision highp int;
    #define TAPS 16
    #define SKY 24
    in vec3 vPos; uniform vec4 uArea; uniform int uPlate; out vec4 outColor;
    ${STUDIO}
    float lines(vec2 p, float gap) { vec2 q = abs(fract(p / gap - 0.5) - 0.5) * gap, w = fwidth(p); vec2 l = 1.0 - smoothstep(w * 0.4, w * 1.3, q); return max(l.x, l.y) * smoothstep(0.35, 0.1, max(w.x, w.y) / gap); }
    void main() {
      vec3 v = viewFrom(vPos), n = vec3(0.0, 0.0, 1.0); float away = length(vPos.xy - uMid.xy) / uRadius;
      if (uPlate == 0) {
        float dark = 1.0 - (1.0 - (1.0 - sunlit(vPos, n)) * mix(0.6, 0.3, uLight)) * (1.0 - (1.0 - openSky(vPos, n)) * mix(0.75, 0.42, uLight));
        outColor = vec4(mix(vec3(0.01, 0.014, 0.022), vec3(0.12, 0.15, 0.22), uLight) , 1.0) * dark * smoothstep(2.4, 1.2, away);
        return;
      }
      vec2 half2 = (uArea.zw - uArea.xy) * 0.5, q = abs(vPos.xy - (uArea.xy + uArea.zw) * 0.5) - half2; float round1 = min(min(half2.x, half2.y) * 0.3, 8.0), w = max(fwidth(vPos.x), fwidth(vPos.y));
      float edge = length(max(q + round1, 0.0)) + min(max(q.x + round1, q.y + round1), 0.0) - round1, inside = 1.0 - smoothstep(-w, w * 0.2, edge);
      vec3 c = mix(vec3(0.205, 0.222, 0.262), vec3(0.80, 0.815, 0.84), uLight);
      vec3 mark = mix(vec3(0.36, 0.40, 0.48), vec3(0.62, 0.66, 0.72), uLight);
      c = mix(c, mark, 0.35 * lines(vPos.xy, 10.0) + 0.35 * lines(vPos.xy, 50.0));
      c = mix(c, mark * 1.15, smoothstep(w * 1.8, w * 0.6, abs(edge + w * 1.2)) * 0.7);
      float a = inside * smoothstep(4.6, 2.0, away) * (v.z > 0.0 ? 0.97 : 0.25);
      outColor = vec4(shade(c, 0.0, 0.55, n, v, vPos) * a, a);
    }`;

  // ---------- Renderer ----------
  function createRenderer(gl: WebGL2RenderingContext) {
    const FIXED: Record<string, number> = { aFrom: 0, aTo: 1, aColor: 2, aSize: 3, aPos: 0, aNorm: 1, aPaint: 2, aGloss: 3 };
    // Without a graphics card (previews on a server), fewer samples keep a frame quick.
    const info = gl.getExtension('WEBGL_debug_renderer_info'), slow = /swiftshader|llvmpipe|software/i.test(String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ''));
    const lighter = (src: string) => (slow ? src.replace(/#define (TAPS|SKY) (\d+)/g, (_, name, n) => `#define ${name} ${Math.ceil(Number(n) / 2)}`) : src);
    const compile = (vs: string, fs: string, depth = false): WebGLProgram => {
      const prog = gl.createProgram()!;
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, depth ? fs.replace('300 es', '300 es\n#define DEPTH') : lighter(fs)]] as [number, string][]) {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src); gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(`Toolpath shader: ${gl.getShaderInfoLog(sh)}`);
        gl.attachShader(prog, sh); gl.deleteShader(sh);
      }
      for (const [name, at] of Object.entries(FIXED)) if (new RegExp(`\\b${name}\\b`).test(vs)) gl.bindAttribLocation(prog, at, name);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`Toolpath link: ${gl.getProgramInfoLog(prog)}`);
      return prog;
    };
    type Pair = { lit: WebGLProgram; depth: WebGLProgram };
    let path: Pair, field: Pair, turn: Pair, solid: Pair, ground: WebGLProgram;
    const pair = (vs: string, fs: string): Pair => ({ lit: compile(vs, fs), depth: compile(vs, fs, true) });
    try { path = pair(PATH_VS, PATH_FS); field = pair(FIELD_VS, FIELD_FS); turn = pair(TURN_VS, TURN_FS); solid = pair(SOLID_VS, SOLID_FS); ground = compile(GROUND_VS, GROUND_FS); } catch (err) { console.warn('G-code view unavailable:', (err as Error).message); return null; }
    const u = (p: WebGLProgram, name: string) => { const map: Map<string, any> = (p as any).__u ||= new Map(); if (!map.has(name)) map.set(name, gl.getUniformLocation(p, name)); return map.get(name); };
    const buffers = new Set<WebGLBuffer>(), make = (data: ArrayBufferView) => { const b = gl.createBuffer()!; gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); buffers.add(b); return b; };
    const drop = (b: WebGLBuffer | null) => { if (b) { gl.deleteBuffer(b); buffers.delete(b); } };
    const vao = gl.createVertexArray()!, empty = gl.createVertexArray()!;

    /** A depth picture of the scene, from the light or from above. */
    const target = (size: number, compare: boolean) => {
      const tex = gl.createTexture()!, fbo = gl.createFramebuffer()!, filter = compare ? gl.LINEAR : gl.NEAREST;
      gl.activeTexture(gl.TEXTURE0 + UNIT.above); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      if (compare) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.activeTexture(gl.TEXTURE0);
      return { tex, fbo, size };
    };
    const sunMap = target(slow ? 1024 : 2048, true), toolMap = target(1024, true), aboveMap = target(1024, false);

    let source: any = null, points: WebGLBuffer | null = null, sizes: WebGLBuffer | null = null, colors: WebGLBuffer | null = null, colorSource: any = null;
    let cells: WebGLTexture | null = null, cellsFor: any = null, cellsVersion = -1, castKey = '', castTo = 0;
    const models = new Map<string, any>();
    /** Light and top view of this scene: matrices, centre and size. */
    let rig: { sun: Float32Array; above: Float32Array; mid: Vec3; radius: number } = null as any;

    function aim(scene: any): void {
      const b = scene.bounds, r = b.radius * 1.3, mid = b.center as Vec3, right = ((v) => v.map((x) => x / Math.hypot(...v)))([-SUN[1], SUN[0], 0]), up = [SUN[1] * right[2] - SUN[2] * right[1], SUN[2] * right[0] - SUN[0] * right[2], SUN[0] * right[1] - SUN[1] * right[0]];
      const dot = (a: Vec3) => a[0] * mid[0] + a[1] * mid[1] + a[2] * mid[2], deep = 5 * r;
      rig = {
        mid, radius: b.radius,
        sun: Float32Array.from([right[0] / r, up[0] / r, -SUN[0] / deep, 0, right[1] / r, up[1] / r, -SUN[1] / deep, 0, right[2] / r, up[2] / r, -SUN[2] / deep, 0, -dot(right) / r, -dot(up) / r, dot(SUN) / deep, 1]),
        above: Float32Array.from([1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, -1 / r, 0, -mid[0] / r, -mid[1] / r, mid[2] / r, 1]),
      };
    }
    /** A picture is taken either by the camera or by one of the depth maps. */
    type Shot = { frame: PathFrame; lens: Float32Array | null; dir: Vec3; spot: number[]; fade?: (m: any) => number[] };
    const sees = (p: WebGLProgram, s: Shot) => {
      gl.useProgram(p);
      gl.uniformMatrix4fv(u(p, 'uVP'), false, s.lens || s.frame.cam.vp); gl.uniform3fv(u(p, 'uEye'), s.frame.cam.eye); gl.uniform3fv(u(p, 'uForward'), s.lens ? s.dir : s.frame.cam.forward); gl.uniform1f(u(p, 'uOrtho'), s.lens || s.frame.cam.isOrtho ? 1 : 0);
      if (s.lens) return;
      gl.uniform1f(u(p, 'uLight'), s.frame.light ? 1 : 0); gl.uniform1f(u(p, 'uRadius'), rig.radius); gl.uniform3fv(u(p, 'uMid'), rig.mid); gl.uniformMatrix4fv(u(p, 'uSun'), false, rig.sun); gl.uniform4fv(u(p, 'uSpot'), s.spot);
      gl.uniform1i(u(p, 'uSunMap'), UNIT.sun); gl.uniform1i(u(p, 'uToolMap'), UNIT.tool); gl.uniform1i(u(p, 'uAboveMap'), UNIT.above);
    };
    const blend = (on: boolean) => { if (on) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); } else gl.disable(gl.BLEND); };

    function moves(tp: any, s: Shot, from: number, to: number, tip: number, look: { alpha: number; width: number; show: number }) {
      const n = Math.ceil(to) - from, f = s.frame, p = s.lens ? path.depth : path.lit;
      if (n <= 0) return;
      sees(p, s);
      gl.uniform1f(u(p, 'uPixel'), s.lens ? 0 : f.cam.isOrtho ? f.cam.worldPerPx / f.dpr : 2 * Math.tan(f.cam.fov / 2) / f.fullHeight);
      const unit = Math.max(f.dpr, f.fullHeight / 900);
      gl.uniform1f(u(p, 'uWidth'), look.width * unit); gl.uniform1f(u(p, 'uDash'), 9 * unit); gl.uniform1f(u(p, 'uTip'), tip); gl.uniform1f(u(p, 'uAlpha'), look.alpha);
      gl.uniform1f(u(p, 'uBias'), tp.machine === 'print' || s.lens ? 0 : 2e-4); gl.uniform1i(u(p, 'uLast'), tip < 1 ? n - 1 : -1); gl.uniform1ui(u(p, 'uShow'), look.show >>> 0);
      if (look.alpha < 1) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
      gl.bindVertexArray(vao);
      const bind = (at: number, b: WebGLBuffer | null, size: number, stride: number, offset: number, type: number = gl.FLOAT) => {
        if (!b) { gl.disableVertexAttribArray(at); gl.vertexAttrib4f(at, 0, 0, 0, 0); return; }
        gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, size, type, type !== gl.FLOAT, stride, offset); gl.vertexAttribDivisor(at, 1);
      };
      bind(0, points, 3, 12, from * 12); bind(1, points, 3, 12, from * 12 + 12); bind(2, colors, 4, 4, from * 4, gl.UNSIGNED_BYTE); bind(3, sizes, 2, 8, from * 8);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      gl.bindVertexArray(null);
      if (look.alpha < 1) { gl.disable(gl.BLEND); gl.depthMask(true); }
    }

    function loadCells(stock: any, version: number): void {
      gl.activeTexture(gl.TEXTURE0 + UNIT.cells);
      if (cellsFor !== stock) {
        if (cells) gl.deleteTexture(cells);
        cells = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, cells);
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, stock.nx, stock.ny, 0, gl.RG, gl.FLOAT, stock.data);
        cellsFor = stock; cellsVersion = version;
      }
      gl.bindTexture(gl.TEXTURE_2D, cells);
      if (cellsVersion !== version) { gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, stock.nx, stock.ny, gl.RG, gl.FLOAT, stock.data); cellsVersion = version; }
      gl.activeTexture(gl.TEXTURE0);
    }
    function block(stock: any, tp: any, s: Shot, byTool: boolean) {
      const kind = stock.mode === 'mill' ? field : turn, p = s.lens ? kind.depth : kind.lit, side = u(p, 'uSide'), light = s.frame.light;
      sees(p, s);
      gl.uniform1i(u(p, 'uCells'), UNIT.cells); gl.uniform2i(u(p, 'uSize'), stock.nx, stock.ny); gl.uniform1f(u(p, 'uCell'), stock.cell); gl.uniform3fv(u(p, 'uMin'), stock.min);
      gl.uniform3fv(u(p, 'uRaw'), light ? [0.60, 0.635, 0.69] : [0.52, 0.565, 0.64]); gl.uniform3fv(u(p, 'uCut'), light ? [0.76, 0.79, 0.84] : [0.80, 0.835, 0.895]);
      gl.bindVertexArray(empty);
      gl.enable(gl.POLYGON_OFFSET_FILL); if (s.lens) gl.polygonOffset(1.5, 2); else gl.polygonOffset(1, 1);
      if (stock.mode === 'mill') {
        gl.uniform1f(u(p, 'uFloor'), stock.min[2]); gl.uniform1f(u(p, 'uTint'), byTool ? 0.62 : 0.035);
        const tints = new Float32Array(30);
        for (let i = 0; i < 10; i++) tints.set(rgb((tp.toolTable[i % Math.max(1, tp.toolTable.length)] || { color: '#35a7ff' }).color), i * 3);
        gl.uniform3fv(u(p, 'uTints'), tints);
        gl.uniform1i(side, 0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, stock.nx * 2, stock.ny - 1);
        if (!s.lens && s.frame.cam.eye[2] < stock.min[2]) { gl.uniform1i(side, 5); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, stock.nx * 2, stock.ny - 1); }
        for (const k of [1, 2, 3, 4]) { gl.uniform1i(side, k); gl.drawArrays(gl.TRIANGLE_STRIP, 0, (k < 3 ? stock.nx : stock.ny) * 2); }
      } else {
        const round = 108;
        gl.uniform1i(u(p, 'uRound'), round); gl.uniform1f(u(p, 'uBar'), stock.max[2]);
        for (const k of [0, 1]) { gl.uniform1i(side, k); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, stock.nx * 2, round); }
        for (const k of [2, 3]) { gl.uniform1i(side, k); gl.drawArrays(gl.TRIANGLE_STRIP, 0, stock.nx * 2); }
      }
      gl.disable(gl.POLYGON_OFFSET_FILL); gl.bindVertexArray(null);
    }

    /** Builds a machine part once and keeps it on the graphics card. */
    function model(key: string, build: () => any) {
      let m = models.get(key);
      if (!m) {
        const made = build(), load = (data: Float32Array) => (data.length ? { buffer: make(data), count: data.length / (globalThis as any).cadTools.STRIDE } : null);
        models.set(key, m = { still: load(made.still), spin: load(made.spin), beam: load(made.beam), axis: made.axis, fade: made.fade });
      }
      return m;
    }
    function solids(part: { buffer: WebGLBuffer; count: number } | null, m: any, at: Vec3, angle: number, s: Shot, glow = 0) {
      if (!part) return;
      const p = s.lens ? solid.depth : solid.lit;
      sees(p, s);
      gl.uniform3fv(u(p, 'uAt'), at); gl.uniform3fv(u(p, 'uAxis'), m.axis); gl.uniform2f(u(p, 'uSpin'), Math.cos(angle), Math.sin(angle)); gl.uniform2fv(u(p, 'uFade'), s.fade ? s.fade(m) : m.fade); gl.uniform1f(u(p, 'uGlow'), glow);
      // Parts right in front of the lens dissolve too, as long as the camera is a perspective one.
      const c = s.frame.cam, clear = !s.lens && !c.isOrtho && m.fade[0] < 1e7; gl.uniform3fv(u(p, 'uFrom'), c.eye); gl.uniform3fv(u(p, 'uLook'), c.forward); gl.uniform2f(u(p, 'uClose'), clear ? c.dist * 0.5 : -1e9, clear ? c.dist * 0.76 : -1e8);
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
      [[0, 3, 0], [1, 3, 12], [2, 3, 24], [3, 2, 36]].forEach(([loc, size, offset]) => { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 44, offset); gl.vertexAttribDivisor(loc, 0); });
      gl.drawArrays(gl.TRIANGLES, 0, part.count);
      gl.bindVertexArray(null);
    }
    const whole = (m: any, at: Vec3, angle: number, s: Shot) => { solids(m.spin, m, at, angle, s); solids(m.still, m, at, 0, s); };
    /** Depth first, then colour: the dissolving end shows the scene behind it, never the part's own inside. */
    function machine(m: any, at: Vec3, angle: number, s: Shot) {
      gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
      gl.colorMask(false, false, false, false); whole(m, at, angle, s); gl.colorMask(true, true, true, true);
      blend(true); gl.depthMask(false); whole(m, at, angle, s); blend(false); gl.depthMask(true); gl.disable(gl.CULL_FACE);
    }

    function draw(scene: any, state: any, f: PathFrame) {
      const T = (globalThis as any).cadToolpath, tp = scene.toolpath, look = state.program || (scene._look ||= T.defaults(tp)), print = tp.machine === 'print', laser = tp.machine === 'laser';
      if (source !== tp) {
        for (const b of [points, sizes, colors]) drop(b);
        for (const m of models.values()) for (const k of ['still', 'spin', 'beam']) drop(m[k]?.buffer);
        models.clear(); colorSource = null; castKey = ''; source = tp; points = make(tp.points); sizes = tp.sizes ? make(tp.sizes) : null;
        aim(scene);
      }
      const wanted = look.colors ||= T.colorsFor(tp, look.color);
      if (colorSource !== wanted) { drop(colors); colors = make(wanted); colorSource = wanted; castKey = ''; }
      gl.disable(gl.BLEND); gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
      const at = Math.min(tp.count, look.at ?? tp.count), full = Math.floor(at), tip = at - full || 1, running = at < tp.count, now = Math.min(full, tp.count - 1), radius = scene.bounds.radius;
      const from = look.only && tp.layerStart.length ? tp.layerStart[Math.max(0, G().layerAt(tp, at - 1e-6))] : 0;
      const stock = look.block && look.stock ? look.block : null, here = G().positionAt(tp, at) as Vec3;
      if (stock) loadCells(stock, look.version);
      const sheet = laser && look.stock ? model('sheet', () => sheetModel(tp, scene, f.light)) : null;
      const grip = tp.machine === 'lathe' && look.machine && stock ? gripOf(tp) : 0, clampOn = grip > 0 ? model('chuck', () => (globalThis as any).cadTools.chuck(tp.stock.max[2], grip)) : null, clampAt = clampOn ? [tp.stock.min[0], 0, 0] : [0, 0, 0];
      const tool = running && look.tool ? model(`tool:${tp.tools[now]}`, () => (globalThis as any).cadTools.tool(tp, tp.tools[now], radius, reachOf(tp))) : null;
      const angle = (state.motion?.time ?? 0) * Math.PI * 3.2, lit = laser && running && G().KINDS[tp.kinds[now]].cut;
      const spot = lit ? [here[0], here[1], here[2] + radius * 0.01, radius * 0.42] : [0, 0, 0, 0], half = f.cam.worldPerPx * f.fullHeight / f.dpr / 2;
      // Zoomed in, a machine part dissolves before it fills the picture, so the cut stays in view.
      const fade = (m: any) => { const end = Math.min(m.fade[1], half * 0.98); return [Math.min(m.fade[0], end * 0.62), end]; }, shot: Shot = { frame: f, lens: null, dir: [0, 0, 0], spot, fade };

      // ----- Shadows: the work is redrawn only when it changed, and a growing print only adds its new lines -----
      for (const unit of Object.values(UNIT)) if (unit !== UNIT.cells) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, null); }
      gl.activeTexture(gl.TEXTURE0);
      const key = [look.show >>> 0, from, stock ? look.version : 'none', Boolean(sheet), Boolean(clampOn)].join('|'), grows = print && key === castKey && at >= castTo;
      const views: [any, Float32Array, Vec3][] = [[sunMap, rig.sun, SUN.map((v) => -v)], [aboveMap, rig.above, [0, 0, -1]]];
      if (key !== castKey || (print && at !== castTo)) {
        for (const [map, lens, dir] of views) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, map.fbo); gl.viewport(0, 0, map.size, map.size);
          if (!grows) gl.clear(gl.DEPTH_BUFFER_BIT);
          const s: Shot = { frame: f, lens, dir, spot };
          if (print) moves(tp, s, grows ? Math.max(from, Math.floor(castTo) - 1) : from, at, tip, { alpha: 1, width: 1, show: look.show });
          if (stock) block(stock, tp, s, false);
          if (sheet) whole(sheet, [0, 0, 0], 0, s);
          if (clampOn) whole(clampOn, clampAt, 0, s);
        }
        castKey = key; castTo = at;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, toolMap.fbo); gl.viewport(0, 0, toolMap.size, toolMap.size); gl.clear(gl.DEPTH_BUFFER_BIT);
      if (tool) whole(tool, here, angle, { frame: f, lens: rig.sun, dir: SUN.map((v) => -v), spot, fade });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, f.width, f.height);
      for (const [unit, map] of [[UNIT.sun, sunMap], [UNIT.tool, toolMap], [UNIT.above, aboveMap]] as [number, any][]) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, map.tex); }
      gl.activeTexture(gl.TEXTURE0);

      // ----- The picture -----
      const R = radius * 2.4, low = scene.bounds.min[2], areas: [number, number[], number][] = [[0, [rig.mid[0] - R, rig.mid[1] - R, rig.mid[0] + R, rig.mid[1] + R], low - radius * 0.004]];
      if (print && look.machine) areas[0] = [1, plateOf(tp, scene), Math.min(low, 0) - radius * 0.002];
      for (const [plate, area, z] of areas) {
        sees(ground, shot); gl.uniform4fv(u(ground, 'uArea'), area); gl.uniform1f(u(ground, 'uZ'), z); gl.uniform1i(u(ground, 'uPlate'), plate);
        blend(true); gl.depthMask(false); gl.bindVertexArray(empty); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.bindVertexArray(null); blend(false); gl.depthMask(true);
      }
      if (stock) block(stock, tp, shot, look.color === 'tool');
      if (sheet) whole(sheet, [0, 0, 0], 0, shot);
      if (clampOn) machine(clampOn, clampAt, 0, shot);
      if (print || laser) moves(tp, shot, from, at, tip, { alpha: 1, width: laser ? 2.2 : 1, show: look.show });
      else {
        // The material already shows what is done, so finished steps step back and only the current one is drawn strongly.
        const begin = running ? tp.operations[G().lastBefore(tp.operations.map((o: any) => o.seg), now)]?.seg ?? 0 : tp.count, calm = look.show & ~(1 << G().K.RAPID);
        // Dense finishing passes would paint the surface over, so there only the last stretch stays strong.
        const thin = thinned(tp, radius);
        moves(tp, shot, 0, begin, 1, running ? { alpha: 0.2 * thin, width: 1.2, show: calm } : { alpha: 0.62 * thin, width: 1.4, show: look.show });
        if (running) {
          const seconds = tp.times[begin], tail = (share: number) => Math.min(full, Math.max(begin, Math.floor(G().moveAt(tp, G().timeOf(tp, at) - share * Math.max(4, (G().timeOf(tp, at) - seconds) * 0.12))))), cuts = thin > 0.95 ? [begin] : [begin, tail(3), tail(2), tail(1)];
          cuts.forEach((start, i) => { const last = i === cuts.length - 1; moves(tp, shot, start, last ? at : cuts[i + 1], last ? tip : 1, { alpha: last ? 1 : thin + (1 - thin) * i / cuts.length, width: 1.9, show: look.show }); });
        }
      }
      if (!running) return;
      if (look.ahead && !print) moves(tp, shot, full, tp.count, 1, { alpha: 0.2, width: 1.2, show: look.show });
      if (tool) {
        machine(tool, here, angle, shot);
        if (lit && tool.beam) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE); gl.depthMask(false); solids(tool.beam, tool, here, 0, shot, 1.15); gl.disable(gl.BLEND); gl.depthMask(true); }
      }
    }

    /** How strongly finished lines are drawn: 1 when they are far apart, less when they would cover the surface. */
    const thinned = (tp: any, radius: number): number => { const b = tp.stock; if (!b || tp.machine !== 'mill') return 1; return clamp((((b.max[0] - b.min[0]) * (b.max[1] - b.min[1])) / Math.max(1, tp.stats.cutMm) / radius - 0.008) / 0.026, 0.14, 1); };
    /** How deep the program cuts, so the holder is drawn above the block. */
    const reachOf = (tp: any): number => { if (tp._reach === undefined) { let low = Infinity; for (let i = 0; i < tp.count; i++) if (G().KINDS[tp.kinds[i]].cut) low = Math.min(low, tp.points[i * 3 + 5]); tp._reach = tp.stock ? Math.max(0, tp.stock.max[2] - Math.max(low, tp.stock.min[2])) : 0; } return tp._reach; };
    /** Length of bar the jaws can hold without meeting a cut; 0 hides the chuck. */
    const gripOf = (tp: any): number => { if (tp._grip === undefined) { let low = Infinity; for (let i = 0; i < tp.count; i++) if (G().KINDS[tp.kinds[i]].cut) low = Math.min(low, tp.points[i * 3 + 3]); const free = (low - tp.stock.min[0]) * 0.72, bar = tp.stock.max[2]; tp._grip = free > bar * 0.12 ? Math.min(free, bar * 0.8) : 0; } return tp._grip; };
    const plateOf = (tp: any, scene: any): number[] => { const b = scene.bounds, pad = Math.max(8, b.radius * 0.5); return tp.bed || [b.min[0] - pad, b.min[1] - pad, b.max[0] + pad, b.max[1] + pad]; };
    const sheetModel = (tp: any, scene: any, light: boolean) => {
      const C = (globalThis as any).cadTools, s = scene.bounds, b = tp.stock || { min: [s.min[0] - 4, s.min[1] - 4, s.min[2] - 1], max: [s.max[0] + 4, s.max[1] + 4, s.min[2]] }, out: number[] = [];
      const round = Math.min(2, (b.max[0] - b.min[0]) * 0.02);
      C.add(out, C.slab(C.rect(b.min[0], b.min[1], b.max[0], b.max[1], round), b.min[2], b.max[2] - 0.02, Math.min(0.25, (b.max[2] - b.min[2]) * 0.12)), [light ? '#e4cfa9' : '#cdb28c', 0, 0.7]);
      return { still: Float32Array.from(out), spin: new Float32Array(0), beam: new Float32Array(0), axis: [0, 0, 1], fade: [1e8, 1e9] };
    };
    return {
      draw,
      dispose() {
        for (const b of buffers) gl.deleteBuffer(b);
        if (cells) gl.deleteTexture(cells);
        for (const m of [sunMap, toolMap, aboveMap]) { gl.deleteTexture(m.tex); gl.deleteFramebuffer(m.fbo); }
        gl.deleteVertexArray(vao); gl.deleteVertexArray(empty);
        for (const p of [path, field, turn, solid]) { gl.deleteProgram(p.lit); gl.deleteProgram(p.depth); }
        gl.deleteProgram(ground);
      },
    };
  }

  const api = { createRenderer };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else (globalThis as any).cadToolpathGl = api;
})();
