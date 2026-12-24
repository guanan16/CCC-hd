/**
 * Post-processing for the finished emulator picture, on the emulator's own
 * WebGL 2 context. While any effect is on, what the core draws to the canvas is
 * redirected into a texture; after each loop tick the passes run from that
 * texture to the canvas. Nothing is read back to the CPU, and with every effect
 * off the hooks are removed so the core draws straight to the canvas again.
 */
(() => {
  "use strict";

  const param = (key, name, min, max, step, def) => ({ key, name, min, max, step, def });
  const EFFECTS = [
    { id: "fxaa", name: "FXAA 抗鋸齒", note: "柔化輪廓鋸齒，文字也會稍微變軟",
      params: [param("amount", "強度", 0, 1, 0.05, 1)] },
    { id: "cas", name: "CAS 銳化", note: "依對比調整銳化程度，開太強文字和線條會變硬",
      params: [param("sharpness", "銳利度", 0, 1, 0.05, 0.3), param("amount", "強度", 0, 1, 0.05, 0.8)] },
    { id: "deband", name: "Deband 去色帶", note: "撫平天空、暗處漸層的一圈圈色階",
      params: [param("threshold", "判定範圍", 1, 12, 0.5, 4), param("radius", "取樣距離", 4, 64, 2, 24), param("grain", "顆粒", 0, 4, 0.25, 0.5)] },
    { id: "bloom", name: "Bloom 光暈", note: "讓亮部微微發光",
      params: [param("amount", "強度", 0, 1, 0.05, 0.25), param("threshold", "亮度門檻", 0, 0.95, 0.05, 0.7), param("radius", "擴散", 0.5, 3, 0.1, 1.5)] },
    { id: "color", name: "色彩", note: "亮度、對比、飽和度、Gamma、色溫",
      params: [param("brightness", "亮度", 0.5, 1.5, 0.01, 1), param("contrast", "對比", 0.5, 1.5, 0.01, 1), param("saturation", "飽和度", 0, 2, 0.02, 1),
        param("gamma", "Gamma", 0.5, 2, 0.01, 1), param("temperature", "色溫", -1, 1, 0.05, 0)] },
  ];
  const byId = Object.fromEntries(EFFECTS.map(effect => [effect.id, effect]));

  /* ── Settings (no DOM, no GL) ─────────────────────────────────── */
  const defaults = () => ({
    enabled: true, order: EFFECTS.map(e => e.id),
    fx: Object.fromEntries(EFFECTS.map(e => [e.id, { on: false, ...Object.fromEntries(e.params.map(p => [p.key, p.def])) }])),
  });
  const withEffects = changes => {
    const settings = defaults();
    for (const [id, values] of Object.entries(changes)) Object.assign(settings.fx[id], { on: true }, values);
    return settings;
  };
  const PRESETS = {
    original: { name: "原始畫面", make: () => withEffects({}) },
    clear: { name: "清晰", make: () => withEffects({ cas: {}, deband: {} }) },
    glow: { name: "華麗", make: () => withEffects({ cas: {}, deband: {}, bloom: {}, color: { saturation: 1.1, contrast: 1.04 } }) },
    lowres: { name: "低解析度", make: () => withEffects({ fxaa: {}, cas: {}, deband: {} }) }, // FXAA adds little above 1x or 2x.
  };
  // Stored and imported JSON is untrusted: keep known keys, clamp every number.
  function normalize(input) {
    const settings = defaults();
    if (!input || typeof input !== "object") return settings;
    settings.enabled = input.enabled !== false;
    if (Array.isArray(input.order)) {
      const known = [...new Set(input.order)].filter(id => typeof id === "string" && Object.hasOwn(byId, id));
      settings.order = [...known, ...settings.order.filter(id => !known.includes(id))];
    }
    for (const effect of EFFECTS) {
      const from = input.fx?.[effect.id];
      if (!from || typeof from !== "object") continue;
      settings.fx[effect.id].on = from.on === true;
      for (const p of effect.params) {
        const value = from[p.key];
        if (typeof value === "number" && Number.isFinite(value)) settings.fx[effect.id][p.key] = Math.min(p.max, Math.max(p.min, value));
      }
    }
    return settings;
  }
  const sameLook = (a, b) => JSON.stringify([a.order, a.fx]) === JSON.stringify([b.order, b.fx]);

  /* ── Shaders ──────────────────────────────────────────────────── */
  const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0); }`;
  const HEAD = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D src;
uniform sampler2D extra;
uniform vec2 srcPx;   // 1 / source size
uniform vec2 outPx;   // 1 / target size
uniform vec4 p0;
uniform vec4 p1;
out vec4 color;
const vec3 LUMA = vec3(0.299, 0.587, 0.114);
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec3 dither() { return vec3((hash(gl_FragCoord.xy + 17.0) - 0.5) / 255.0); }
vec3 at(ivec2 p) { return texelFetch(src, clamp(p, ivec2(0), textureSize(src, 0) - 1), 0).rgb; }
`;
  // An effect is a function from the colour so far to the new colour, so several fit in one pass.
  // cas and deband return how far they move the source pixel; that adds up to within rounding,
  // because deband only acts where the picture is flat and cas only where it is not.
  const SHADERS = {
    copy: `void main() { color = vec4(at(ivec2(gl_FragCoord.xy)), 1.0); }`,

    // Adapted from PPSSPP assets/shaders/fxaa.fsh (GPL 2.0+), after nVidia's
    // FXAA white paper. Adds an early exit for flat areas and a strength control.
    fxaa: `uniform vec4 fxaa0;
vec3 fxaa(vec3 base) {
  vec2 uv = gl_FragCoord.xy * outPx;
  vec3 m = texture(src, uv).rgb;
  float nw = dot(texture(src, uv + vec2(-1.0, -1.0) * srcPx).rgb, LUMA), ne = dot(texture(src, uv + vec2(1.0, -1.0) * srcPx).rgb, LUMA);
  float sw = dot(texture(src, uv + vec2(-1.0, 1.0) * srcPx).rgb, LUMA), se = dot(texture(src, uv + srcPx).rgb, LUMA);
  float l = dot(m, LUMA);
  float lo = min(l, min(min(nw, ne), min(sw, se))), hi = max(l, max(max(nw, ne), max(sw, se)));
  if (hi - lo < max(0.03, hi * 0.08)) return m;
  vec2 dir = vec2(-((nw + ne) - (sw + se)), (nw + sw) - (ne + se));
  float reduce = max((nw + ne + sw + se) * 0.25 * 0.125, 1.0 / 128.0);
  dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + reduce), -8.0, 8.0) * srcPx;
  vec3 a = 0.5 * (texture(src, uv + dir * (1.0 / 3.0 - 0.5)).rgb + texture(src, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
  vec3 b = 0.5 * a + 0.25 * (texture(src, uv - dir * 0.5).rgb + texture(src, uv + dir * 0.5).rgb);
  float lb = dot(b, LUMA);
  return mix(m, lb < lo || lb > hi ? a : b, fxaa0.x);
}`,

    /* CAS: GLSL ES port of CasFilter(noScaling) with CAS_BETTER_DIAGONALS from
       https://github.com/GPUOpen-Effects/FidelityFX-CAS (commit 9fabcc9).
       Copyright (c) 2017-2019 Advanced Micro Devices, Inc. All rights reserved.
       Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
       documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
       rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
       persons to whom the Software is furnished to do so, subject to the following conditions:
       The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
       Software.
       THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
       WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
       COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
       OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
    cas: `uniform vec4 cas0;
vec3 lin(ivec2 p) { vec3 c = at(p); return c * c; } // gamma 2.0 approximation, as CAS recommends for UNORM input
vec3 cas(vec3 base) {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 a = lin(p + ivec2(-1, -1)), b = lin(p + ivec2(0, -1)), c = lin(p + ivec2(1, -1));
  vec3 d = lin(p + ivec2(-1, 0)), e = lin(p), f = lin(p + ivec2(1, 0));
  vec3 g = lin(p + ivec2(-1, 1)), h = lin(p + ivec2(0, 1)), i = lin(p + ivec2(1, 1));
  vec3 mn = min(min(min(d, e), min(f, b)), h), mx = max(max(max(d, e), max(f, b)), h);
  mn += min(min(mn, min(a, c)), min(g, i));
  mx += max(max(mx, max(a, c)), max(g, i));
  vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, 1e-5), 0.0, 1.0));
  vec3 w = amp * (-1.0 / mix(8.0, 5.0, cas0.x));
  vec3 sharp = clamp(((b + d + f + h) * w + e) / (1.0 + 4.0 * w), 0.0, 1.0);
  return base + (sqrt(sharp) - sqrt(e)) * cas0.y;
}`,

    // Averages four samples at a random distance, only where all four are within
    // the threshold, so outlines and text are left alone.
    deband: `uniform vec4 deband0;
vec3 deband(vec3 base) {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 e = at(p);
  float angle = hash(gl_FragCoord.xy) * 6.2831853, reach = (hash(gl_FragCoord.xy + 71.0) * 0.75 + 0.25) * deband0.y;
  ivec2 u = ivec2(round(vec2(cos(angle), sin(angle)) * reach)), v = ivec2(-u.y, u.x);
  vec3 a = at(p + u), b = at(p - u), c = at(p + v), d = at(p - v);
  vec3 far = max(max(abs(a - e), abs(b - e)), max(abs(c - e), abs(d - e)));
  float near = step(max(far.r, max(far.g, far.b)), deband0.x / 255.0);
  float grain = (hash(gl_FragCoord.xy + 131.0) - 0.5) * deband0.z / 255.0 * smoothstep(0.0, 0.06, dot(e, LUMA));
  return base + ((a + b + c + d) * 0.25 - e + dither() + grain) * near;
}`,

    bloomBright: `void main() {
  vec2 uv = gl_FragCoord.xy * outPx;
  vec3 c = 0.25 * (texture(src, uv + srcPx).rgb + texture(src, uv - srcPx).rgb
    + texture(src, uv + vec2(srcPx.x, -srcPx.y)).rgb + texture(src, uv + vec2(-srcPx.x, srcPx.y)).rgb);
  float peak = max(c.r, max(c.g, c.b));
  color = vec4(c * smoothstep(p0.y, p0.y + 0.3, peak), 1.0);
}`,
    bloomBlur: `void main() {
  vec2 uv = gl_FragCoord.xy * outPx, s = p1.xy * srcPx * p0.z;
  vec3 c = texture(src, uv).rgb * 0.227027;
  c += (texture(src, uv + s * 1.384615).rgb + texture(src, uv - s * 1.384615).rgb) * 0.316216;
  c += (texture(src, uv + s * 3.230769).rgb + texture(src, uv - s * 3.230769).rgb) * 0.070270;
  color = vec4(c, 1.0);
}`,
    bloom: `uniform vec4 bloom0;
vec3 bloom(vec3 c) {
  vec3 glow = texture(extra, gl_FragCoord.xy * outPx).rgb * bloom0.x;
  float lit = step(0.004, max(glow.r, max(glow.g, glow.b)));
  return c + glow * (1.0 - c) + dither() * lit;
}`,

    color: `uniform vec4 color0;
uniform vec4 color1;
vec3 grade(vec3 c) {
  c *= color0.x;
  vec3 tint = vec3(1.0 + 0.15 * color1.x, 1.0, 1.0 - 0.15 * color1.x);
  c *= tint / dot(tint, LUMA);
  c = (c - 0.5) * color0.y + 0.5;
  c = mix(vec3(dot(c, LUMA)), c, color0.z);
  return pow(clamp(c, 0.0, 1.0), vec3(1.0 / color0.w));
}`,
  };
  const HELPERS = { bloom: ["bloomBright", "bloomBlur"] };
  // "cas+deband+color" names one program that runs those effects in that order.
  const source = name => SHADERS[name]?.includes("void main") && !byId[name] ? SHADERS[name]
    : name.split("+").map(id => SHADERS[id]).join("\n") + `
void main() {
  vec3 c = at(ivec2(gl_FragCoord.xy));
${name.split("+").map(id => `  c = ${id === "color" ? "grade" : id}(c);`).join("\n")}
  color = vec4(c, 1.0);
}`;
  // Splits the wanted effects into as few passes as give the right picture: cas, deband and
  // fxaa read neighbouring pixels, so they cannot follow an effect that has not been drawn yet.
  function planPasses(ids) {
    const passes = [];
    for (const id of ids) {
      const pass = passes.at(-1), has = (...names) => names.some(name => pass.includes(name));
      const joins = pass && (id === "color" || id === "bloom" && !has("color") || (id === "cas" || id === "deband") && !has("fxaa", "bloom", "color"));
      if (joins) pass.push(id); else passes.push([id]);
    }
    return passes;
  }
  const UNIFORMS = {
    fxaa: v => [[v.amount, 0, 0, 0]],
    cas: v => [[v.sharpness, v.amount, 0, 0]],
    deband: v => [[v.threshold, v.radius, v.grain, 0]],
    bloom: v => [[v.amount, v.threshold, v.radius, 0]],
    color: v => [[v.brightness, v.contrast, v.saturation, v.gamma], [v.temperature, 0, 0, 0]],
  };

  /* ── Pipeline ─────────────────────────────────────────────────── */
  class Pipeline {
    constructor(gl, onChange = () => {}) {
      this.gl = gl; this.onChange = onChange;
      this.settings = defaults();
      this.compare = null;        // null, or the split position 0..1 (left = original)
      this.showOriginal = false;
      this.measuring = false;
      this.programs = new Map();  // name -> { program, state, uniforms, error }
      this.plan = null;           // Passes in use; null asks for a new plan.
      this.failed = "";
      this.redirect = false; this.touched = false; this.dirty = false; this.verify = false;
      this.targets = {};
      this.stats = { frames: 0, cpuMs: null, gpuMs: null, passes: 0 };
      this.parallel = gl.getExtension("KHR_parallel_shader_compile");
      this.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
      this.query = null;
      this.vao = gl.createVertexArray();
    }

    configure(settings) { this.settings = settings; this.plan = null; this.dirty = true; }
    setCompare(position) { this.compare = position; this.dirty = true; }
    setShowOriginal(on) { this.showOriginal = on; this.dirty = true; }
    // Clears a failure so the person can try again.
    retry() {
      this.failed = "";
      for (const [name, entry] of this.programs) if (entry.state === "failed") this.programs.delete(name);
      this.plan = null; this.dirty = true;
    }
    wanted() {
      if (this.failed || !this.settings.enabled) return [];
      return this.settings.order.filter(id => this.settings.fx[id].on && this.effectState(id) !== "failed");
    }

    /* Programs compile in the background where the browser allows it. */
    program(name) {
      let entry = this.programs.get(name);
      if (entry) return entry;
      const { gl } = this;
      const shader = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
      const program = gl.createProgram(), vertex = shader(gl.VERTEX_SHADER, VERTEX), fragment = shader(gl.FRAGMENT_SHADER, HEAD + source(name));
      gl.attachShader(program, vertex); gl.attachShader(program, fragment); gl.linkProgram(program);
      entry = { program, vertex, fragment, state: "pending", uniforms: null, last: {}, error: "" };
      this.programs.set(name, entry);
      return entry;
    }
    poll(entry) {
      const { gl } = this;
      if (entry.state !== "pending") return entry.state;
      if (this.parallel && !gl.getProgramParameter(entry.program, this.parallel.COMPLETION_STATUS_KHR)) return "pending";
      if (gl.getProgramParameter(entry.program, gl.LINK_STATUS)) {
        entry.state = "ready";
        entry.uniforms = {};
        for (let i = gl.getProgramParameter(entry.program, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
          const { name } = gl.getActiveUniform(entry.program, i);
          entry.uniforms[name] = gl.getUniformLocation(entry.program, name);
        }
      } else {
        entry.state = "failed";
        entry.error = (gl.getShaderInfoLog(entry.fragment) || gl.getProgramInfoLog(entry.program) || "unknown").trim();
        console.warn("Image effect shader failed:", entry.error);
        gl.deleteProgram(entry.program);
      }
      gl.deleteShader(entry.vertex); gl.deleteShader(entry.fragment);
      this.onChange();
      return entry.state;
    }
    // Only "failed" and "ready" matter outside: an effect fails when it does not compile on its own.
    effectState(id) {
      return [id, ...HELPERS[id] || []].some(name => this.programs.get(name)?.state === "failed") ? "failed" : "ready";
    }
    // Chooses the passes and starts compiling them. A joined program that fails is taken apart,
    // which shows the effect at fault; the others are then joined again without it.
    makePlan() {
      const passes = planPasses(this.wanted()).flatMap(ids => this.programs.get(ids.join("+"))?.state === "failed" ? ids.map(id => [id]) : [ids]);
      this.plan = passes.map(ids => ({ ids, name: ids.join("+") }));
      this.ready = false;
    }
    planReady() {
      if (this.ready) return true;
      const names = ["copy", ...this.plan.flatMap(({ ids, name }) => [name, ...ids.flatMap(id => HELPERS[id] || [])])];
      const states = names.map(name => this.poll(this.program(name)));
      if (states[0] === "failed") throw new Error(this.program("copy").error);
      if (states.includes("failed")) { this.plan = null; return false; }
      return this.ready = states.every(state => state === "ready");
    }

    /* Framebuffer redirection. Own properties shadow the context's methods. */
    begin() {
      const { gl } = this;
      if (this.redirect) return;
      if (!this.resize()) return;
      this.draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
      this.read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      this.inherited = Object.hasOwn(gl, "bindFramebuffer") ? gl.bindFramebuffer : null;
      this.bind = (this.inherited || gl.bindFramebuffer).bind(gl);
      gl.bindFramebuffer = (target, framebuffer) => {
        if (target !== gl.READ_FRAMEBUFFER) { this.draw = framebuffer || null; if (!framebuffer) this.touched = true; }
        if (target !== gl.DRAW_FRAMEBUFFER) this.read = framebuffer || null;
        this.bind(target, framebuffer || this.targets.scene.fbo);
      };
      this.redirect = true;
      this.restoreBindings();
      this.verify = true;
    }
    end() {
      const { gl } = this;
      if (!this.redirect) return;
      if (this.stats.frames) { try { gl.activeTexture(gl.TEXTURE0); gl.bindVertexArray(this.vao); this.pass("copy", this.targets.scene, null); } catch (_) { /* The core redraws the canvas next frame. */ } }
      this.redirect = false;
      if (this.inherited) gl.bindFramebuffer = this.inherited; else delete gl.bindFramebuffer;
      this.restoreBindings();
      this.restoreState();
      for (const name of Object.keys(this.targets)) this.release(name);
      Object.assign(this.stats, { frames: 0, cpuMs: null, gpuMs: null, passes: 0 });
    }
    restoreBindings() {
      const { gl } = this, screen = this.redirect ? this.targets.scene.fbo : null;
      this.bind(gl.DRAW_FRAMEBUFFER, this.draw || screen);
      this.bind(gl.READ_FRAMEBUFFER, this.read || screen);
    }
    // GLQueueRunner sets program, textures, viewport and vertex state for every
    // pass and leaves these defaults at the end of a tick, so put them back.
    restoreState() {
      const { gl } = this;
      for (const unit of [gl.TEXTURE1, gl.TEXTURE0]) { gl.activeTexture(unit); gl.bindTexture(gl.TEXTURE_2D, null); }
      gl.bindVertexArray(null);
      gl.useProgram(null);
      gl.disable(gl.SCISSOR_TEST);
    }

    target(name, w, h, format, depth = false) {
      const { gl } = this, old = this.targets[name];
      if (old && old.w === w && old.h === h) return old;
      this.release(name);
      const t = this.targets[name] = { w, h, tex: gl.createTexture(), fbo: gl.createFramebuffer(), depth: null };
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
      for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
        gl.texParameteri(gl.TEXTURE_2D, key, value);
      const bind = this.bind || gl.bindFramebuffer.bind(gl);
      bind(gl.FRAMEBUFFER, t.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
      if (depth) {
        t.depth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, t.depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, t.depth);
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      }
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindTexture(gl.TEXTURE_2D, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error("framebuffer 0x" + status.toString(16));
      this.verify = true;
      return t;
    }
    release(name) {
      const t = this.targets[name], { gl } = this;
      if (!t) return;
      gl.deleteFramebuffer(t.fbo); gl.deleteTexture(t.tex); if (t.depth) gl.deleteRenderbuffer(t.depth);
      delete this.targets[name];
    }
    resize() {
      const { gl } = this, w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, scene = this.targets.scene;
      if (scene && scene.w === w && scene.h === h) return true;
      if (!w || !h) return false;
      const draw = this.redirect ? null : gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), read = this.redirect ? null : gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      this.target("scene", w, h, gl.RGBA8, true);
      this.stats.frames = 0; // Contents are undefined until the core draws again.
      if (this.redirect) this.restoreBindings();
      else { gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read); }
      return true;
    }

    // Draws `from` into `to` (null = canvas) with one program. Uniforms keep their value in the
    // program, so only changed ones are sent.
    pass(name, from, to, values = {}, extra = null) {
      const { gl } = this, entry = this.programs.get(name), { program, uniforms, last } = entry;
      const w = to ? to.w : gl.drawingBufferWidth, h = to ? to.h : gl.drawingBufferHeight;
      this.bind(gl.FRAMEBUFFER, to ? to.fbo : null);
      gl.viewport(0, 0, w, h);
      gl.useProgram(program);
      if (extra) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, extra.tex); gl.activeTexture(gl.TEXTURE0); }
      gl.bindTexture(gl.TEXTURE_2D, from.tex);
      if (!last.units) { last.units = true; if (uniforms.src) gl.uniform1i(uniforms.src, 0); if (uniforms.extra) gl.uniform1i(uniforms.extra, 1); }
      if (last.fw !== from.w || last.fh !== from.h) { last.fw = from.w; last.fh = from.h; if (uniforms.srcPx) gl.uniform2f(uniforms.srcPx, 1 / from.w, 1 / from.h); }
      if (last.w !== w || last.h !== h) { last.w = w; last.h = h; if (uniforms.outPx) gl.uniform2f(uniforms.outPx, 1 / w, 1 / h); }
      for (const key in values) {
        const value = values[key], old = last[key];
        if (!uniforms[key] || old && old[0] === value[0] && old[1] === value[1] && old[2] === value[2] && old[3] === value[3]) continue;
        gl.uniform4fv(uniforms[key], value); last[key] = value;
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.stats.passes++;
    }

    render(plan) {
      const { gl, targets } = this, scene = targets.scene, { w, h } = scene;
      gl.disable(gl.SCISSOR_TEST);
      gl.bindVertexArray(this.vao);
      gl.activeTexture(gl.TEXTURE0);
      this.stats.passes = 0;
      if (this.showOriginal || !plan.length) { this.pass("copy", scene, null); return; }
      let from = scene;
      plan.forEach(({ ids, name }, index) => {
        const to = index === plan.length - 1 ? null : this.target(from === targets.a ? "b" : "a", w, h, gl.RGBA8);
        const values = {};
        for (const id of ids) UNIFORMS[id](this.settings.fx[id]).forEach((value, i) => { values[id + i] = value; });
        let extra = null;
        if (ids.includes("bloom")) {
          const qw = Math.max(1, w >> 2), qh = Math.max(1, h >> 2), p0 = values.bloom0;
          const q1 = this.target("q1", qw, qh, gl.RGB10_A2), q2 = this.target("q2", qw, qh, gl.RGB10_A2);
          this.pass("bloomBright", from, q1, { p0 });
          for (const step of [1, 2.5]) {
            this.pass("bloomBlur", q1, q2, { p0, p1: [step, 0, 0, 0] });
            this.pass("bloomBlur", q2, q1, { p0, p1: [0, step, 0, 0] });
          }
          extra = q1;
        }
        this.pass(name, from, to, values, extra);
        from = to;
      });
      if (this.compare !== null) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, 0, Math.round(w * this.compare), h);
        this.pass("copy", scene, null);
        gl.disable(gl.SCISSOR_TEST);
      }
    }

    beforeTick() {
      if (this.redirect && !this.gl.isContextLost()) this.guard(() => this.resize());
    }
    // Runs after every emulator loop tick, about 250 times a second, and on a paused loop when
    // `force` is set. Most ticks bring no new picture and leave at the first line.
    afterTick(force = false) {
      const { gl } = this;
      if (!this.touched && !this.dirty && !force && !this.query) return;
      if (gl.isContextLost()) return;
      this.guard(() => {
        this.collectTiming();
        if (!this.touched && !this.dirty && !force) return;
        if (!this.plan) this.makePlan();
        if (!this.plan.length) { this.dirty = false; this.end(); return; }
        const ready = this.planReady();
        if (!this.plan) return; // Something failed to compile; the next tick plans without it.
        if (ready) this.shown = this.plan;
        if (!this.redirect) { if (ready) this.begin(); return; } // First full frame arrives next tick.
        if (!this.touched && !(this.stats.frames && ready)) return;
        const fresh = this.touched, plan = ready ? this.plan : this.shown.filter(pass => pass.ids.every(id => this.effectState(id) !== "failed"));
        this.touched = false; this.dirty = !ready;
        const start = performance.now();
        if (this.verify) while (gl.getError()); // Ignore errors raised by the core.
        const timed = this.measuring && this.timer && !this.query;
        if (timed) { this.query = gl.createQuery(); gl.beginQuery(this.timer.TIME_ELAPSED_EXT, this.query); }
        try { this.render(plan); } finally {
          if (timed) gl.endQuery(this.timer.TIME_ELAPSED_EXT);
          this.restoreBindings(); this.restoreState();
        }
        if (this.verify) { // getError waits for the GPU process, so only after a change.
          this.verify = false;
          const error = gl.getError();
          if (error) throw new Error("WebGL 0x" + error.toString(16));
        }
        if (fresh) this.stats.frames++;
        const ms = performance.now() - start;
        this.stats.cpuMs = this.stats.cpuMs === null ? ms : this.stats.cpuMs * 0.95 + ms * 0.05;
      });
    }
    collectTiming() {
      const { gl, query, timer } = this;
      if (!query || !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return;
      if (!gl.getParameter(timer.GPU_DISJOINT_EXT)) {
        const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
        this.stats.gpuMs = this.stats.gpuMs === null ? ms : this.stats.gpuMs * 0.8 + ms * 0.2;
      }
      gl.deleteQuery(query); this.query = null;
    }
    // Any failure returns the person to the untouched picture.
    guard(work) {
      try { work(); } catch (error) {
        console.warn("Image effects disabled:", error);
        this.failed = error.message || String(error);
        try { this.end(); } catch (_) { /* Hooks are already removed below. */ }
        if (this.redirect) { this.redirect = false; delete this.gl.bindFramebuffer; }
        this.onChange();
      }
    }
  }

  window.PPSSPPImageEffects = { EFFECTS, PRESETS, SHADERS, planPasses, Pipeline, defaults, normalize, sameLook };
})();
