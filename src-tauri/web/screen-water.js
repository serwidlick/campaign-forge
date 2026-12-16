// Water is drawn on a transparent WebGL canvas above the picture. Every
// drop is a small quad whose whole life is a function of its index and the
// clock, so there is no simulation to store and two TVs that start together
// stay together. Displays without WebGL keep the simpler CSS drawing.
const waterShared = `
precision highp float;
uniform float aspect, pixel, time, strength;
uniform vec3 color;
float hash(float n) {
  n = fract(n * .1031);
  n *= n + 33.33;
  n *= n + n;
  return fract(n);
}
float hash2(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * .1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(float x) {
  float i = floor(x), f = x - i;
  return mix(hash(i), hash(i + 1.), f * f * (3. - 2. * f));
}
float noise2(vec2 p) {
  vec2 i = floor(p), f = p - i;
  f *= f * (3. - 2. * f);
  return mix(
    mix(hash2(i), hash2(i + vec2(1, 0)), f.x),
    mix(hash2(i + vec2(0, 1)), hash2(i + 1.), f.x),
    f.y);
}
`;

// Positions are in picture heights from the bottom left corner.
const waterVertex = `
attribute vec3 vertex;
varying vec2 local;
varying vec4 look;
void place(vec2 at) {
  gl_Position = vec4(at / vec2(aspect, 1) * 2. - 1., 0, 1);
}
void hide() {
  gl_Position = vec4(2, 2, 0, 1);
  look = vec4(0);
}
`;

const waterFragment = `
varying vec2 local;
varying vec4 look;
`;

// One falling drop, smeared along its path like a photograph. A dark edge
// beside the bright core keeps it visible on pale maps as well as at night.
const rainStreaks = {
  count: (strength) => 120 + strength * 9,
  vertex: `
void main() {
  float i = vertex.z;
  local = vertex.xy;
  float near = hash(i + .7);
  near *= near * near;
  float speed = mix(1.15, 2.9, near) * (.9 + .2 * hash(i + 3.1));
  float size = speed * mix(.028, .046, strength);
  float run = time * speed / (1. + 2. * size) + hash(i + 9.4) * 7.;
  float turn = floor(run);
  float born = time - (run - turn) * (1. + 2. * size) / speed;
  float y = 1. + size - (run - turn) * (1. + 2. * size);
  // Gusts change the slant of new drops. A drop keeps its own path.
  float wind = .09 + .07 * strength
    + .05 * sin(born * .55) + .03 * sin(born * 1.7) + .03 * hash(i + turn);
  float x = hash2(vec2(i, mod(turn, 512.))) * (aspect + .5) - .05;
  vec2 along = normalize(vec2(-wind, -1.));
  vec2 side = vec2(-along.y, along.x);
  float thin = mix(.0011, .0034, near);
  float wide = max(thin, pixel * 1.5);
  place(vec2(x - wind * (1. - y), y) + along * local.y * size * .5
    + side * local.x * wide);
  // Rain comes in sheets. Let the distant drops thicken and thin together.
  float sheet = noise(x * 1.8 + born * .9);
  look = vec4(mix(.34, .62, near) * mix(.45 + .75 * sheet, 1., near)
    * mix(1., thin / wide, .5),
    near, 0, 0);
}`,
  fragment: `
void main() {
  float across = local.x * (1.6 - look.y * .4);
  float bright = exp(-pow(across + .3, 2.) * 9.);
  float dark = exp(-pow(across - .5, 2.) * 10.) * .5;
  // The head is at +1 and the tail fades out behind it.
  float body = smoothstep(-1., .55, local.y) * smoothstep(1., .8, local.y);
  float light = bright * body * look.x;
  float shade = dark * body * look.x;
  vec3 tint = mix(color, vec3(1), .62);
  gl_FragColor = vec4(tint * light + color * .08 * shade,
    light + shade * (1. - light));
}`,
};

// Fine rain too far away to see as drops, drifting across as faint curtains.
const rainHaze = {
  count: () => 1,
  vertex: `
void main() {
  local = (vertex.xy + 1.) * .5 * vec2(aspect, 1);
  look = vec4(0);
  place(local);
}`,
  fragment: `
void main() {
  vec2 p = local + vec2(local.y * .16, 0);
  float curtain = noise2(vec2(p.x * 2.1 - time * .22, p.y * .5 + time * .9))
    * .6 + noise2(vec2(p.x * 5.3 + time * .13, p.y * .9 + time * 1.7)) * .4;
  float fine = noise2(vec2(p.x * 190., p.y * 7. + time * 24.));
  float a = (.35 + strength) * (.02 + .1 * curtain * curtain
    + .07 * curtain * fine * fine);
  gl_FragColor = vec4(mix(color, vec3(.86, .92, .96), .45) * a, a);
}`,
};

// Water sitting on the glass. look is opacity, tail length in head radii,
// a seed for the outline and how far a new drop has splashed open.
const waterBead = `
void main() {
  vec2 p = local;
  float tail = 0.;
  if (p.y > 0. && look.y > 0.) {
    float up = p.y / look.y;
    float wide = mix(.62, .16, smoothstep(0., .25, up)) * (1. - up * .5);
    tail = smoothstep(wide, wide * .35, abs(p.x)) * smoothstep(1., .2, up)
      * (.55 + .45 * noise(p.y * 1.7 + look.z)) * .34;
  }
  float angle = atan(p.y, p.x);
  float rim = .78 + .07 * sin(angle * 2. + look.z)
    + .05 * sin(angle * 3. + look.z * 2.3)
    + look.w * .08 * sin(angle * 5. + look.z);
  float r = length(p) / rim;
  float soft = pixel * 260.;
  float inside = smoothstep(1., 1. - clamp(soft, .12, .4), r);
  // A drop is a small lens. It shows the bright sky upside down.
  float up = p.y / rim;
  float lens = smoothstep(.55, -.95, up);
  float edge = smoothstep(.45, 1., r);
  float spark = smoothstep(.3, .08, length(p / rim - vec2(-.32, .42)));
  float glow = smoothstep(.5, .95, r) * smoothstep(.1, -.8, up);
  vec3 tone = mix(color * .16, mix(color, vec3(1), .7), lens);
  float a = inside * mix(.2, .55, edge) * mix(1., .75, lens);
  vec3 c = tone * a;
  float light = inside * clamp(spark * .95 + glow * .5, 0., 1.);
  c = c * (1. - light) + light;
  a = a * (1. - light) + light;
  c += mix(color, vec3(1), .6) * tail * (1. - a);
  a += tail * (1. - a);
  gl_FragColor = vec4(c, a) * look.x;
}`;

const rainBeads = {
  count: (strength) => 14 + strength * 1.1,
  vertex: `
void main() {
  float i = vertex.z + 2000.;
  float life = 4.5 + 5. * hash(i + .2);
  float run = time / life + hash(i + .6) + 1.;
  float turn = mod(floor(run), 512.);
  float age = fract(run) * life;
  float seed = hash2(vec2(i, turn));
  float big = hash2(vec2(i + 71., turn));
  float size = mix(.0035, .0135, big * big * big) * (.8 + strength * .5);
  vec2 at = vec2(hash2(vec2(i + 13., turn)) * aspect,
    .04 + hash2(vec2(i + 29., turn)));
  // Only heavy drops let go. They stick, slip and wander on the way down.
  float slide = step(.55, big) * max(0., age - 1. - 2. * seed);
  float fall = slide * slide * .035
    + .05 * max(0., slide + .28 * sin(slide * 5. + seed * 6.));
  fall *= step(.001, slide);
  at.y -= fall;
  at.x += .006 * sin(at.y * 34. + seed * 40.) * smoothstep(0., .05, fall);
  float tail = min(fall / size, 26.);
  float open = exp(-age * 16.);
  float shown = smoothstep(0., .04, age) * smoothstep(life, life - .8, age);
  size *= 1. + open * .9;
  local = vertex.xy;
  if (local.y > 0.) local.y *= 1. + tail;
  look = vec4(shown * .95, tail, seed * 40., open);
  place(at + local * size);
}`,
  fragment: waterBead,
};

// The wave itself stays out of sight. What shows is the water it throws at
// the screen: splats land together, scatter drops around them and drip.
const splatter = `
const float PERIOD = 6.6;
float turn() { return mod(floor(time / PERIOD), 512.); }
float since() { return mod(time, PERIOD) - .04; }
// The water comes from somewhere below the screen.
vec2 origin() { return vec2(aspect * (.2 + .6 * hash(turn() + 4.2)), -.5); }
// Where a splat lands, its radius and when it arrives. Fixed steps spread
// the splats out, where plain random numbers would bunch them up.
vec4 splat(float i) {
  float s = turn();
  float size = i < 3. ? mix(.75, 1., hash2(vec2(i + 61., s)))
    : mix(.2, .62, pow(hash2(vec2(i + 61., s)), 2.));
  vec2 at = vec2(fract(i * .618 + hash(s + 1.3)) * aspect,
    .06 + .9 * fract(i * .7549 + hash(s + 2.9)));
  float late = .09 * distance(at, origin()) + .14 * hash2(vec2(i + 83., s));
  return vec4(at, size * mix(.12, .36, strength), late);
}
`;

const splats = {
  count: (strength) => 9 + strength * 0.31,
  vertex: `
void main() {
  float i = vertex.z;
  vec4 drop = splat(i);
  float clock = since() - drop.w;
  if (clock <= 0. || clock > 5.4) { hide(); return; }
  // Leave room below for the drips.
  local = vertex.xy * vec2(1.7, 2.9) - vec2(0, 1.2);
  vec2 thrown = drop.xy - origin();
  look = vec4(hash2(vec2(i + 7., turn())) * 60., clock,
    atan(thrown.y, thrown.x), drop.z);
  // What is left of the pool loses its grip and slides.
  float slip = max(clock - 1.1 - hash2(vec2(i + 17., turn())), 0.);
  place(drop.xy + local * drop.z - vec2(0, slip * slip * .016));
}`,
  fragment: `
// Join two shapes with a neck of water instead of a hard corner.
float join(float a, float b, float soft) {
  float h = max(soft - abs(a - b), 0.) / soft;
  return min(a, b) - h * h * soft * .25;
}
// A pool with fingers thrown out of it. Each finger ends in a heavier
// blob, and some of those hang and run down the glass.
float field(vec2 q) {
  float seed = look.x, t = look.y;
  float open = 1. - exp(-t * 18.);
  q += (vec2(noise2(q * 2.7 + seed), noise2(q * 2.7 - seed)) - .5) * .3;
  q += (vec2(noise2(q * 7.9 - seed), noise2(q * 7.9 + seed)) - .5) * .07;
  vec2 ahead = vec2(cos(look.z), sin(look.z));
  float along = dot(q, ahead), across = dot(q, vec2(-ahead.y, ahead.x));
  float shape = length(vec2(along * .8, across)) - .4 * open;
  for (int k = 0; k < 9; k++) {
    float n = float(k) + seed;
    float turned = (hash(n * 3.7) - .5) * 6.283;
    turned *= mix(.3, 1., hash(n * 5.1 + 2.));
    vec2 way = mat2(cos(turned), sin(turned), -sin(turned), cos(turned))
      * ahead;
    float far = hash(n * 7.3 + 4.);
    vec2 tip = way * (.38 + .85 * far * (1. - abs(turned) * .16)) * open;
    float heavy = hash(n * 9.1 + 6.);
    float blob = (.05 + .13 * heavy * heavy) * open;
    float part = clamp(dot(q, tip) / max(dot(tip, tip), .001), 0., 1.);
    float neck = length(q - tip * part) - mix(.15, .012 + blob * .25, part)
      * open;
    shape = join(shape, neck, .12);
    // Wet weight gathers in the blob before it lets go.
    float hang = step(.4, heavy) * (1.1 + far) * 1.15
      * (1. - exp(-max(t - .3 - far * .7, 0.) * .8));
    float down = clamp(tip.y - q.y, 0., hang);
    float bulb = blob * mix(1., .42, smoothstep(0., .35, down))
      + blob * .42 * smoothstep(hang - .22, hang, down) * step(.05, hang);
    shape = join(shape, length(q - tip + vec2(0, down)) - bulb, .07);
  }
  // The film thins unevenly as it drains.
  float dry = smoothstep(.5, 4.8, t) * (.16 + .3 * noise2(q * 1.5 + seed * 2.));
  return -shape - dry;
}
void main() {
  float t = look.y, e = max(.016, pixel * 1.5 / look.w);
  vec3 around = vec3(-1.);
  for (int i = 0; i < 3; i++) {
    vec3 at = vec3(i == 0, i == 1, i == 2);
    around += at * (field(local + at.yz * e) + 1.);
    if (around.x < -.05) break;
  }
  if (around.x < -.05) { gl_FragColor = vec4(0); return; }
  float h = around.x;
  // A flat pool with a rounded rim, held up by surface tension.
  vec3 pool = 1. - exp(-max(around, 0.) * 16.);
  vec2 slope = (pool.yz - pool.x) / e;
  float wrinkle = noise2(local * 5.3 + look.x + t * .3);
  slope += (vec2(noise2(local * 5.3 + vec2(.2, 0) + look.x + t * .3),
    noise2(local * 5.3 + vec2(0, .2) + look.x + t * .3)) - wrinkle) * 1.6;
  vec3 n = normalize(vec3(-slope * .34, 1.));
  float on = smoothstep(0., max(.025, pixel * 2. / look.w), h);
  float rim = exp(-h * 15.);
  // Seen through a drop, the light from above appears along the bottom.
  float lit = clamp(.5 - n.y * .7 + n.x * .15, 0., 1.);
  vec3 pale = mix(color, vec3(.97, .99, 1.), .8);
  vec3 tone = mix(color * .2, pale, lit);
  float a = on * mix(.13, .5, rim);
  vec3 c = tone * a;
  float shine = pow(max(dot(n, normalize(vec3(-.4, .62, .68))), 0.), 34.);
  float light = on * clamp(shine * .95 + rim * smoothstep(.55, 1., lit) * .4,
    0., 1.);
  c = c * (1. - light) + pale * light;
  a = a * (1. - light) + light;
  // It arrives full of air, so it is white for a moment and then clears.
  float fizz = exp(-t * 2.6);
  float grain = noise2(local * 11. + look.x) * .65 + noise2(local * 29.) * .35;
  float froth = on * fizz * smoothstep(.7 - fizz * .85, 1.2 - fizz * .5,
    grain * .6 + wrinkle * .3 + rim * .35) * .9;
  c = c * (1. - froth) + pale * froth;
  a = a * (1. - froth) + froth;
  gl_FragColor = vec4(c, a) * smoothstep(5.4, 4.4, t);
}`,
};

// Drops scattered around each splat, mostly further along its path. They
// cling to the glass, and the heavy ones let go and run.
const splatBeads = {
  count: (strength) => 200 + strength * 7,
  vertex: `
void main() {
  float i = vertex.z + 5000.;
  float s = turn();
  float seed = hash2(vec2(i, s));
  float big = hash2(vec2(i + 71., s));
  vec4 from = splat(floor(hash2(vec2(i + 13., s)) * (9. + strength * 31.)));
  float clock = since() - from.w - .03 - .1 * seed;
  if (clock <= 0.) { hide(); return; }
  vec2 ahead = normalize(from.xy - origin());
  float way = (hash2(vec2(i + 29., s)) - .5) * 6.283;
  way *= mix(.35, 1., hash2(vec2(i + 31., s)));
  vec2 dir = mat2(cos(way), sin(way), -sin(way), cos(way)) * ahead;
  float far = hash2(vec2(i + 37., s));
  vec2 at = from.xy + dir * from.z * (.75 + 2.1 * far * far)
    * (1. - exp(-clock * 16.));
  float size = mix(.0022, .0165, big * big * big * big)
    * mix(1.25, .7, far);
  float slide = step(.55, big) * max(0., clock - .5 - 2.6 * seed);
  float fall = slide * slide * .045 + .05 * slide;
  at.y -= fall;
  at.x += .006 * sin(at.y * 31. + seed * 40.) * smoothstep(0., .05, fall);
  float tail = min(fall / size, 24.);
  float end = PERIOD - .5 - 1.8 * hash(i + s);
  float shown = smoothstep(end, end - .8, since());
  if (shown <= 0.) { hide(); return; }
  local = vertex.xy;
  if (local.y > 0.) local.y *= 1. + tail;
  look = vec4(shown * .92, tail, seed * 40., exp(-clock * 14.));
  place(at + local * size);
}`,
  fragment: waterBead,
};

// A moment of fine spray as the water hits: streaks crossing the screen
// away from the wave, and a few soft puffs of mist behind them.
const splatSpray = {
  count: (strength) => 90 + strength * 2.6,
  vertex: `
void main() {
  float i = vertex.z + 9000.;
  float s = turn();
  float seed = hash2(vec2(i, s));
  float big = hash2(vec2(i + 5., s));
  float mist = step(vertex.z, 13.5);
  float clock = since() - seed * .2;
  float last = mix(.22 + .3 * hash2(vec2(i + 17., s)), 1.2, mist);
  if (clock <= 0. || clock > last) { hide(); return; }
  vec2 from = vec2(hash2(vec2(i + 3., s)) * aspect,
    hash2(vec2(i + 7., s)) * .85);
  vec2 aim = normalize(from - origin());
  float drag = mix(5., 2.5, mist);
  float gone = exp(-drag * clock);
  float power = mix(.22, .5, big) * mix(1., .4, mist);
  vec2 at = from + aim * power * (1. - gone);
  float size = mix(mix(.0011, .004, big * big * big),
    .1 + .16 * big + clock * .1, mist);
  size = max(size, pixel * .9);
  float smear = mix(1. + power * drag * gone * 5., 1., mist);
  vec2 along = mix(aim, vec2(0, 1), mist);
  local = vertex.xy;
  look = vec4(smoothstep(0., .03, clock) * smoothstep(last, last * .3, clock),
    mist, seed * 40., big);
  place(at + along * local.y * size * smear
    + vec2(along.y, -along.x) * local.x * size);
}`,
  fragment: `
void main() {
  float r = length(local);
  if (look.y > .5) {
    float puff = noise2(local * 2.1 + look.z) * .6
      + noise2(local * 5.3 - look.z) * .4;
    float a = smoothstep(1., .1, r + (puff - .5) * .7) * puff * .34
      * look.x * (.5 + strength * .5);
    gl_FragColor = vec4(mix(color, vec3(.97, .99, 1.), .8) * a, a);
    return;
  }
  float body = smoothstep(1., .5, r);
  float light = smoothstep(.95, .2, length(local - vec2(-.18, .1)));
  float a = body * mix(.35, .9, light) * look.x;
  gl_FragColor = vec4(mix(color * .62, vec3(.97, .99, 1.), light) * a, a);
}`,
};

// still is the moment shown when the display prefers reduced motion.
const waterEffects = {
  rain: {
    passes: [rainHaze, rainStreaks, rainBeads],
    common: "",
    still: 8,
    pixels: 2_100_000,
  },
  waves: {
    passes: [splatSpray, splats, splatBeads],
    common: splatter,
    still: 0.9,
    pixels: 1_400_000,
  },
};

function waterProgram(gl, common, { vertex, fragment }) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, waterVertex + common + vertex],
    [gl.FRAGMENT_SHADER, waterFragment + common + fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, waterShared + source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "vertex");
  gl.linkProgram(program);
  return program;
}

// Two triangles per quad, each corner tagged with the index of its drop.
function waterQuads(count) {
  const corners = [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1];
  const data = new Float32Array(count * 18);
  for (let i = 0; i < count * 6; ++i) {
    data[i * 3] = corners[(i % 6) * 2];
    data[i * 3 + 1] = corners[(i % 6) * 2 + 1];
    data[i * 3 + 2] = Math.floor(i / 6);
  }
  return data;
}

// Returns nothing when this display has no WebGL. lost reports a later
// failure, so the caller can put a simpler drawing in its place. Choose
// between still and animated water before the next frame. settled runs once
// still water is drawn.
export function createWater(element, kind, color, lost, settled) {
  const { passes, common, still, pixels } = waterEffects[kind];
  const view = element.ownerDocument.defaultView;
  if (!view.WebGLRenderingContext || !view.ResizeObserver) return;
  const canvas = element.ownerDocument.createElement("canvas");
  canvas.width = canvas.height = 0;
  const gl = canvas.getContext("webgl", {
    antialias: false,
    depth: false,
    powerPreference: "low-power",
  });
  if (!gl) return;
  const release = () => gl.getExtension("WEBGL_lose_context")?.loseContext();
  // Compiling can take half a second the first time. Where the browser can do
  // it in the background, wait for it without holding up the picture.
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const programs = passes.map((pass) => waterProgram(gl, common, pass));
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    waterQuads(Math.ceil(Math.max(...passes.map((p) => p.count(100))))),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
  let strength = 50,
    quality = 1,
    moving = false,
    uniforms,
    frame,
    start,
    previous,
    slow = 0;

  function ready() {
    if (uniforms) return true;
    const every = (status) =>
      programs.every((program) => gl.getProgramParameter(program, status));
    if (parallel && !every(parallel.COMPLETION_STATUS_KHR)) return false;
    if (!every(gl.LINK_STATUS)) {
      fail();
      return false;
    }
    uniforms = programs.map((program) =>
      Object.fromEntries(
        ["aspect", "pixel", "time", "strength", "color"].map((name) => [
          name,
          gl.getUniformLocation(program, name),
        ]),
      ),
    );
    return true;
  }

  function draw(time) {
    if (!uniforms || !canvas.width || !canvas.height) return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    programs.forEach((program, i) => {
      const at = uniforms[i];
      gl.useProgram(program);
      gl.uniform1f(at.aspect, canvas.width / canvas.height);
      gl.uniform1f(at.pixel, 1 / canvas.height);
      gl.uniform1f(at.time, time);
      gl.uniform1f(at.strength, strength / 100);
      gl.uniform3fv(at.color, rgb);
      gl.drawArrays(gl.TRIANGLES, 0, Math.round(passes[i].count(strength)) * 6);
    });
  }

  function redraw() {
    if (!moving) draw(still);
    else if (previous !== undefined) draw((previous - start) / 1000);
  }

  function resize() {
    const ratio = view.devicePixelRatio || 1;
    const width = canvas.clientWidth * ratio;
    const height = canvas.clientHeight * ratio;
    const scale =
      Math.min(1, Math.sqrt(pixels / Math.max(1, width * height))) * quality;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    redraw();
  }

  // A slow TV gets a softer picture before it gets a jerky one. Ignore the
  // single long gap left by a hidden tab or by another effect starting.
  function pace(gap) {
    if (gap >= 500) return;
    slow = gap > 40 ? slow + gap : Math.max(0, slow - gap);
    if (slow < 800) return;
    slow = 0;
    if (quality > 0.4) {
      quality *= 0.75;
      resize();
    } else if (gap > 60) fail();
  }

  function tick(now) {
    frame = view.requestAnimationFrame(tick);
    if (!ready()) return;
    if (!moving) {
      view.cancelAnimationFrame(frame);
      redraw();
      settled?.();
      return;
    }
    start ??= now;
    const gap = now - (previous ?? now);
    previous = now;
    draw((now - start) / 1000);
    pace(gap);
  }

  const observer = new view.ResizeObserver(resize);
  function dispose() {
    view.cancelAnimationFrame(frame);
    observer.disconnect();
    canvas.removeEventListener("webglcontextlost", fail);
    canvas.remove();
    release();
  }
  function fail() {
    dispose();
    lost();
  }

  Object.assign(canvas.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
  });
  canvas.addEventListener("webglcontextlost", fail);
  element.append(canvas);
  observer.observe(canvas);
  frame = view.requestAnimationFrame(tick);
  return {
    setStrength(value) {
      strength = value;
      redraw();
    },
    animate(elapsed = 0) {
      if (elapsed > 0) start = view.performance.now() - elapsed;
      moving = true;
      canvas.dataset.moving = "true";
    },
    dispose,
  };
}
