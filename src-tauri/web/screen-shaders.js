// Water is drawn on a transparent WebGL canvas above the picture. Every
// drop is a small quad whose whole life is a function of its index and the
// clock, so there is no simulation to store and two TVs that start together
// stay together. Displays without WebGL keep the simpler CSS drawing.
const weatherShared = `
precision highp float;
uniform float aspect, pixel, time, strength, flash;
uniform vec3 color;
// The longest trail a running drop leaves, in head radii.
const float TAIL = 26.;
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
const weatherVertex = `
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

const weatherFragment = `
varying vec2 local;
varying vec4 look;
`;

// One quad over the whole picture.
const fullPicture = `
void main() {
  local = (vertex.xy + 1.) * .5 * vec2(aspect, 1);
  look = vec4(0);
  place(local);
}`;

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
  vertex: fullPicture,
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

// Water sitting on the glass. look is opacity, how far the drop has run in
// head radii, a seed for the outline and how far a new drop has splashed open.
// A running drop leaves a few small beads stuck to the glass behind it.
const waterBead = `
// A drop is a small lens: clear in the middle, dark along the top and bright
// along the bottom, because it shows the sky upside down.
vec4 lens(vec2 q, float soft) {
  float r = length(q);
  float inside = smoothstep(1., 1. - soft, r);
  float edge = smoothstep(.5, 1., r);
  float shade = edge * smoothstep(-.55, .6, q.y);
  float light = edge * smoothstep(.15, -.85, q.y) * .62
    + smoothstep(.2, .06, length(q - vec2(-.36, .42))) * .95;
  float a = .07 + .62 * shade;
  vec3 c = color * .16 * a;
  light = clamp(light, 0., 1.);
  return vec4(c * (1. - light) + light, a * (1. - light) + light) * inside;
}
void main() {
  vec2 p = local;
  float soft = clamp(pixel * 260., .12, .4);
  float run = smoothstep(0., 3., look.y);
  float angle = atan(p.y, p.x);
  float rim = .84 + .06 * sin(angle * 2. + look.z)
    + .05 * sin(angle * 3. + look.z * 2.3)
    + look.w * .08 * sin(angle * 5. + look.z);
  vec2 q = p / rim;
  if (q.y > 0.) q.y *= mix(1., .66, run);
  vec4 c = lens(q, soft);
  float tail = min(look.y, TAIL);
  if (p.y > 1.2 && tail > 1.) {
    // Rows stay put on the glass while the drop runs away from them.
    float v = (p.y - look.y) / 3.1;
    float row = floor(v) + look.z * 7.;
    float seed = hash(row);
    float size = (.12 + .3 * seed * seed) * (1. - .75 * p.y / (1. + tail))
      * step(.45, hash(row + 5.));
    vec2 at = vec2((hash(row + 11.) - .5) * .7, .3 + .4 * hash(row + 17.));
    if (size > .04)
      c = lens(vec2(p.x - at.x, (fract(v) - at.y) * 3.1) / size, .5) * .8;
  }
  gl_FragColor = c * look.x;
}`;

const rainBeads = {
  count: (strength) => 18 + strength * 1.3,
  vertex: `
void main() {
  float i = vertex.z + 2000.;
  float life = 4.5 + 5. * hash(i + .2);
  float run = time / life + hash(i + .6) + 1.;
  float turn = mod(floor(run), 512.);
  float age = fract(run) * life;
  float seed = hash2(vec2(i, turn));
  float big = hash2(vec2(i + 71., turn));
  float size = mix(.0028, .0088, big * big * big) * (.85 + strength * .3);
  vec2 at = vec2(hash2(vec2(i + 13., turn)) * aspect,
    .04 + hash2(vec2(i + 29., turn)));
  // Only the heaviest drops let go. They dart, catch and dart again.
  float slide = step(.8, big) * max(0., age - 1. - 2. * seed);
  float step1 = floor(slide * 1.3), part = fract(slide * 1.3);
  float fall = (step1 + smoothstep(.45, .95, part))
    * (.07 + .09 * hash(i + turn)) + slide * .006;
  fall *= step(.001, slide);
  at.y -= fall;
  at.x += .007 * (noise(at.y * 23. + seed * 40.) - .5)
    * smoothstep(0., .05, fall) * 2.;
  float open = exp(-age * 16.);
  float shown = smoothstep(0., .04, age) * smoothstep(life, life - .8, age);
  size *= 1. + open * .9;
  look = vec4(shown * .95, fall / size, seed * 40., open);
  local = vertex.xy;
  if (local.y > 0.) local.y *= 1.5 + min(look.y, TAIL);
  place(at + local * size);
}`,
  fragment: waterBead,
};

// Rough sea slapping the picture from the sides. Each slosh is heaved in from
// the left or right edge as a sheet of water under a mass of white spray. It
// hangs, tears into drops, and leaves some on the glass.
const slosh = `
const float PERIOD = 11.4;
const float SLOSHES = 3.;
// The gaps are uneven, as they are at sea. The first slosh comes at once.
float began(float k) { return k < .5 ? 0. : k < 1.5 ? 3.7 : 7.8; }
// Seconds since slosh k erupted, or -1 before its first. turn numbers them.
float since(float k, out float turn) {
  float t = time - began(k);
  turn = k + SLOSHES * mod(floor(t / PERIOD), 100.);
  return t < 0. ? -1. : mod(t, PERIOD);
}
float side(float turn) { return mod(turn, 2.) < .5 ? -1. : 1.; }
float force(float turn) {
  return mix(.72, 1.15, hash(turn + 1.7)) * mix(.55, 1.3, strength);
}
vec2 origin(float turn) {
  return vec2(side(turn) < 0. ? -.07 : aspect + .07,
    mix(.06, .42, hash(turn + 8.8)));
}
// Mostly sideways, and a little upwards.
float climb(float turn) { return mix(.3, .72, hash(turn + 6.1)); }
vec2 heading(float turn) {
  return vec2(-side(turn) * cos(climb(turn)), sin(climb(turn)));
}
// How far water thrown at speed 1 has travelled, and how far it has dropped.
float carried(float age) { return (1. - exp(-2.1 * age)) / 1.25; }
float dropped(float age) { return .42 * age * age; }
// Big water looks slow, so its flight runs at this share of full speed.
const float HEFT = .6;
// The water leaves a wide mouth, so its strands fan out only gently.
const float MOUTH = .42;
// Where a drop is after age seconds. z is its distance: 1 where it starts and
// near 0 as it passes the viewer, so it spreads outwards and grows.
vec3 flight(float turn, float age, float lean, float speed, float rate) {
  vec2 way = heading(turn);
  vec2 thrown = way * speed + vec2(-way.y, way.x) * tan(lean) * (speed + MOUTH);
  vec2 from = origin(turn);
  vec2 at = from + thrown * carried(age) - vec2(0, dropped(age));
  float far = max(.04, 1. - rate * age);
  return vec3(from + (at - from) / far, far);
}
`;

// The water itself. Each point is traced back to the angle and speed it was
// thrown at, so the pattern stretches and tears as the water flies.
const sloshSheet = {
  count: () => 1,
  vertex: fullPicture,
  fragment: `
// How deep the water is at p, and the smoother surface that catches light.
float depth(vec2 p, float t, float s, out float froth, out float surface) {
  froth = surface = 0.;
  vec2 from = origin(s);
  float far = 1. - .26 * min(t, 2.);
  vec2 thrown = ((p - from) * far + vec2(0, dropped(t))) / (carried(t) * force(s));
  vec2 way = heading(s);
  float ahead = dot(thrown, way), across = dot(thrown, vec2(-way.y, way.x));
  float lean = atan(across, max(.02, ahead + MOUTH));
  float speed = ahead;
  if (speed > 1.35 || abs(lean) > .9) return -1.;
  // Fingers reach further than the water between them.
  float fingers = noise2(vec2(lean * 4.7 + s * 7., s)) * .5
    + noise2(vec2(lean * 12. - s * 3., s + 4.)) * .32
    + noise2(vec2(lean * 31. + s, s + 9.)) * .18;
  float reach = (.16 + 1.15 * fingers) * smoothstep(.82, .3, abs(lean + .08));
  // Strands run the way the water flies, wandering as they go.
  float wander = noise2(vec2(lean * 3. + s, speed * 2.4 + s)) - .5;
  vec2 q = vec2(lean * 10. + wander * 2.6 + s * 5., speed * 3.1);
  float bend = noise2(q * 1.3 + 30.) - .5;
  float strands = noise2(q + vec2(bend * 1.3, 0)) * .42
    + noise2(vec2(q.x * 2.1 + bend * 1.8, q.y * 2.1) + 9.) * .34
    + noise2(vec2(q.x * 4.7 + bend * 2.4, q.y * 4.1) + 17.) * .24;
  float torn = smoothstep(.1, 1.1, t);
  // Finer lumps take over as it tears, so it ends as drops, not blobs.
  vec2 grain = vec2(across, ahead * .55 + wander * .1);
  float soft = noise2(grain * 19. + s);
  float fine = noise2(mat2(.8, .6, -.6, .8) * grain * 47.) * .6
    + noise2(mat2(.6, .8, -.8, .6) * grain * 97. + s) * .4;
  float lumps = soft * .5 + fine * .5;
  float tip = smoothstep(.34, .0, reach - speed);
  froth = strands * .5 + lumps * .5 + .2 * tip * (1. - torn);
  float water = min((reach - speed) * 2.4, .85)
    + (strands - .5) * mix(1.1, 3., torn) + (soft - .5) * mix(.25, 1.2, torn)
    - torn * mix(.3, 1.2, smoothstep(0., .5, speed)) - max(0., t - .85) * 1.3;
  surface = water + (fine - .5) * mix(.12, .4, torn);
  return water + (fine - .5) * mix(.3, 2.5, torn * torn);
}
void main() {
  vec4 c = vec4(0);
  vec3 white = mix(color, vec3(1), .94);
  for (int k = 0; k < 3; k++) {
    float s;
    float t = since(float(k), s) * HEFT;
    if (t <= .02 || t > 1.7) continue;
    float f, top, up, skip;
    float h = depth(local, t, s, f, top);
    if (h <= -.05) continue;
    float e = max(pixel * 1.6, .0022);
    depth(local + vec2(0, e), t, s, skip, up);
    float slope = (up - top) / e;
    vec3 n = normalize(vec3(0, -slope * .022 * smoothstep(1.5, .1, h), 1));
    float body = smoothstep(0., .4, h);
    float thick = smoothstep(0., .9, h);
    // Clear water: dark where it turns away, bright where it faces the sky.
    float sky = clamp(.42 + n.y * .62, 0., 1.);
    float glint = pow(max(dot(n, normalize(vec3(-.35, .62, .7))), 0.), 22.);
    float rim = 1. - n.z;
    vec3 water = mix(color * vec3(.12, .24, .3), color * vec3(.72, .92, .98), sky * sky);
    // Broken water is full of air, and speckled rather than smooth.
    vec2 far = local - vec2(0, .3 * t);
    float speck = noise2(far * 120. + s) * .55
      + noise2(mat2(.8, .6, -.6, .8) * far * 230.) * .45;
    float air = smoothstep(.3, .8, f + (speck - .5) * .5);
    vec3 tint = mix(water, mix(color * vec3(.5, .66, .74), white, smoothstep(.1, .8, sky)), air);
    tint = mix(tint, white, glint * .25);
    float a = body * clamp(mix(.1, .34, thick) + rim * .3 + air * .6, 0., .9);
    a *= smoothstep(1.7, .8, t);
    c = vec4(tint * a, a) + c * (1. - a);
  }
  gl_FragColor = c;
}`,
};

// The white water thrown up with the sheet. It wears away into specks, so it
// ends as fine spray and not as smoke.
const sloshSpray = {
  count: (strength) => 400 + strength * 3.2,
  vertex: `
void main() {
  float i = vertex.z + 100.;
  float turn;
  float t = since(mod(i, SLOSHES), turn) * HEFT;
  float plume = floor(i / 36.) * SLOSHES + mod(i, SLOSHES);
  float a = hash2(vec2(i, turn)), b = hash2(vec2(i + 11., turn));
  float c = hash2(vec2(i + 23., turn)), d = hash2(vec2(i + 37., turn));
  float p1 = hash2(vec2(plume + 3., turn + 50.)), p2 = hash2(vec2(plume + 9., turn + 90.));
  // The push lasts a while, and its front goes furthest.
  float late = .34 * a * a;
  float age = t - late;
  // Clumps thrown wide of the rest do not linger.
  float last = (.7 + .75 * d) * mix(1., .55, smoothstep(.22, .5, abs(p1 - .5)));
  if (t < 0. || age <= 0. || age > last) { hide(); return; }
  float lean = (p1 - .5) * .85 + (b - .5) * .42;
  float speed = force(turn) * mix(.45, 1.12, p2) * mix(.12, 1., sqrt(c)) * (1. - late);
  vec3 at = flight(turn, age, lean, speed, .26);
  vec2 gone = at.xy - flight(turn, age - .02, lean, speed, .26).xy;
  vec2 along = normalize(gone + vec2(0, 1e-5));
  float size = mix(.018, .05, d * d) * mix(1.15, .7, c) * (1. + 1.7 * age) / at.z;
  local = vertex.xy;
  // Thick plumes are white and thin ones start out worn, so the water shows
  // through. The far tips are the most broken. Each is in shade
  // below and behind, where the light does not reach.
  float thick = hash2(vec2(plume + 17., turn + 30.));
  float shade = clamp(.5 + lean * -side(turn) * .55 + (c - .5) * .5 + (d - .5) * .3, 0., 1.);
  float worn = mix(.45 * (1. - thick) + .25 * c * c, 1., age / last);
  look = vec4(smoothstep(0., .05, age), b * 60., worn, shade);
  place(at.xy + along * local.y * size * 1.45 + vec2(along.y, -along.x) * local.x * size);
}`,
  fragment: `
void main() {
  float r = length(local);
  if (r > 1.) discard;
  vec2 q = local * vec2(1.5, 1.) + look.y;
  float big = noise2(q * 1.9) * .6 + noise2(mat2(.8, .6, -.6, .8) * q * 4.3) * .4;
  float worn = look.z * look.z;
  float left = (1. - r) * 1.1 + (big - .5) - mix(.12, .8, look.z);
  float rough = mix(.8, 1.6, worn);
  if (left + rough * .5 <= 0.) discard;
  float grain = noise2(mat2(.6, .8, -.8, .6) * q * 12.) * .45
    + noise2(mat2(.8, .6, -.6, .8) * q * 29.) * .35 + noise2(mat2(.28, .96, -.96, .28) * q * 53.) * .2;
  left += (grain - .5) * rough;
  float a = smoothstep(0., mix(.5, .62, worn), left) * look.x * smoothstep(1., .75, r)
    * .9 * (1. - worn * look.z);
  float lit = clamp(look.w * .75 + .24 + (big - .5) * .8 + (grain - .5) * .5, 0., 1.);
  gl_FragColor = vec4(mix(color * vec3(.4, .52, .6), vec3(.97, .985, 1.), lit) * a, a);
}`,
};

// Drops torn off the sheet. Strands of them leave together.
const sloshDrops = {
  count: (strength) => 3600 + strength * 50,
  vertex: `
void main() {
  float i = vertex.z;
  float turn;
  float t = since(mod(i, SLOSHES), turn) * HEFT;
  float strand = floor(i / 60.) * SLOSHES + mod(i, SLOSHES);
  float a = hash2(vec2(i, turn)), b = hash2(vec2(i * .37 + 11., turn));
  float c = hash2(vec2(i * .61 + 23., turn)), d = hash2(vec2(i * .83 + 37., turn));
  float s1 = hash2(vec2(strand + 3., turn + 50.)), s2 = hash2(vec2(strand + 9., turn + 90.));
  float age = t - .3 * s1 * s1 - .08 * a;
  float last = .7 + .95 * b;
  if (t < 0. || age <= 0. || age > last) { hide(); return; }
  float lean = (s2 - .5) * 1.05 + (b - .5) * mix(.08, .45, c * c);
  float speed = force(turn) * mix(1.15, .7, s1) * mix(.3, 1.3, c);
  // Most keep their distance. A few come straight at the glass.
  float rate = mix(0., 1.2, d * d);
  vec3 at = flight(turn, age, lean, speed, rate);
  if (at.z < .09) { hide(); return; }
  vec2 gone = at.xy - flight(turn, age - .014, lean, speed, rate).xy;
  float size = mix(.0008, .0052, pow(a, 7.)) / at.z;
  float seen = max(size, pixel * .8);
  vec2 along = normalize(gone + vec2(0, 1e-5));
  float blur = smoothstep(.6, .15, at.z);
  float smear = 1. + min(length(gone) * .6 / seen, mix(2.4, .45, blur));
  look = vec4(smoothstep(last, last * .55, age) * mix(.95, .55, blur)
    * min(1., size / seen + .25), blur, b * 40., 0);
  local = vertex.xy;
  place(at.xy + along * local.y * seen * smear + vec2(along.y, -along.x) * local.x * seen);
}`,
  fragment: `
void main() {
  // Drops close to the eye are uneven and out of focus.
  float around = atan(local.y, local.x);
  float r = length(local) * (1.12 + look.y * .12 * sin(around * 3. + look.z)
    + look.y * .08 * sin(around * 5. - look.z));
  float body = smoothstep(1., mix(.6, .15, look.y), r);
  // Clear in the middle, with a lit rim and a glint.
  float rim = smoothstep(.35, .95, r) * (.55 - .45 * local.y);
  float glint = smoothstep(.5, .1, length(local - vec2(-.25, .35)));
  float lit = clamp(.5 + rim * .4 + glint * .5, 0., 1.);
  float a = body * look.x * mix(.45, 1., lit);
  gl_FragColor = vec4(mix(color * vec3(.42, .56, .62), vec3(.95, .98, 1.), lit) * a, a);
}`,
};

// Water left on the glass. It gathers pace, runs down in one smooth slide and
// thins away before the next slosh.
const sloshRuns = {
  count: (strength) => 90 + strength * 2.4,
  vertex: `
void main() {
  float i = vertex.z + 5000.;
  float s;
  float t = since(mod(i, SLOSHES), s);
  float seed = hash2(vec2(i, s));
  float big = hash2(vec2(i + 71., s));
  float way = 6.283 * hash2(vec2(i + 13., s));
  float far = hash2(vec2(i + 37., s));
  vec2 at = origin(s) + heading(s) * force(s) * .6
    + vec2(cos(way) * 1.1, sin(way) * .75) * far * force(s);
  float clock = t - .55 - .8 * far - .25 * seed;
  float last = 1.7 + 1.5 * seed;
  if (t < 0. || clock <= 0. || clock > last) { hide(); return; }
  // Heavier drops run faster. None of them stop or change course.
  float pace = mix(.03, .2, big * big);
  at.y -= pace * (clock - (1. - exp(-1.6 * clock)) / 1.6);
  float speed = pace * (1. - exp(-1.6 * clock));
  float size = mix(.002, .0105, big * big * big) * (1. - .45 * clock / last);
  look = vec4(smoothstep(0., .12, clock) * smoothstep(last, last * .45, clock),
    speed * 5., 0, 0);
  local = vertex.xy;
  place(at + local * size * vec2(1., 1.1 + speed * 3.5));
}`,
  fragment: `
void main() {
  // Round below and drawn out above as it runs.
  vec2 q = local;
  q.x *= 1. + look.y * .55 * smoothstep(-.3, 1., q.y);
  float r = length(q);
  float body = smoothstep(1., .35, r);
  float lit = clamp(.45 - q.y * .45, 0., 1.) * smoothstep(.1, .8, r)
    + smoothstep(.5, .0, length(q - vec2(-.2, .25))) * .55;
  float a = body * look.x * (.2 + .65 * clamp(lit, 0., 1.));
  gl_FragColor = vec4(mix(color * .55, vec3(.95, .98, 1.), clamp(lit, 0., 1.)) * a, a);
}`,
};

// Fog in three drifting depths. Each is folded by slower noise, so it curls
// and tears as it rolls instead of sliding past as one sheet.
const fogBanks = {
  count: () => 1,
  vertex: fullPicture,
  fragment: `
float cloud(vec2 p) {
  return noise2(p) * .5 + noise2(p * 2.1 + 7.) * .26
    + noise2(p * 4.3 + 19.) * .15 + noise2(p * 8.9 + 31.) * .09;
}
void main() {
  vec2 p = local;
  vec4 c = vec4(0);
  vec3 bright = mix(color, vec3(1), .42);
  for (int k = 0; k < 3; k++) {
    float n = float(k);
    float scale = 2.6 - n * .75;
    vec2 q = vec2(p.x * scale * .8 - time * (.06 + .05 * n), p.y * scale * 1.2)
      + n * 13.7;
    vec2 fold = vec2(noise2(q * .8 + vec2(time * .07, 3.)),
      noise2(q * .8 + vec2(17., -time * .09))) - .5;
    vec2 curl = vec2(noise2(q * 2.3 + vec2(5., time * .13)),
      noise2(q * 2.3 + vec2(-time * .11, 23.))) - .5;
    q += fold * .62 + curl * .26 + vec2(0, -time * .025);
    float body = cloud(q);
    // Fog lies low and thins upwards, with an uneven top.
    float top = mix(.42, 1.35, strength) - n * .13 + fold.y * .5;
    float lying = smoothstep(top, top - .75, p.y);
    float thick = smoothstep(.3, .78, body + lying * .16) * lying;
    // Compare with the fog towards the light to find the lit side of a billow.
    float lit = clamp(.52 + (body - cloud(q + vec2(-.16, .24))) * 2.6, 0., 1.);
    float a = thick * mix(.34, .66, strength);
    vec3 tone = mix(color * .6, bright, lit);
    c = vec4(tone * a, a) + c * (1. - a);
  }
  // A little grain hides the steps in such soft gradients.
  c += c.a * (hash2(gl_FragCoord.xy) - .5) / 90.;
  gl_FragColor = clamp(c, 0., 1.);
}`,
};

// A storm: cloud gathers along the top, and a forked bolt lights it up.
// There is one bright flash every four seconds, never a flicker.
const storm = {
  count: () => 1,
  vertex: fullPicture,
  fragment: `
const float GAP = 4.1;
float kink(float x) {
  float i = floor(x);
  return mix(hash(i), hash(i + 1.), x - i) - .5;
}
// Sharp corners at every size, from the long reaches to the small jitter.
float jagged(float y, float seed) {
  return kink(y * 3.1 + seed * 13. + 100.) * .24
    + kink(y * 8.3 + seed * 29. + 100.) * .1
    + kink(y * 22. + seed * 47. + 100.) * .036
    + kink(y * 57. + seed * 61. + 100.) * .012;
}
float trunk(float y, float seed) {
  float side = mod(seed, 2.) < 1. ? .3 : .68;
  return aspect * (side + .2 * (hash(seed + 3.) - .5))
    + (1. - y) * .5 * (hash(seed + 5.) - .5)
    + jagged(y, seed) - jagged(1., seed);
}
float branch(float y, float seed, float n, float from) {
  float away = hash(seed * 3. + n * 7.) < .5 ? -1. : 1.;
  float down = from - y;
  return trunk(from, seed) + away * down * mix(.35, 1.05, hash(seed + n * 5.))
    + (jagged(y, seed + n + 20.) - jagged(from, seed + n + 20.)) * .8;
}
void over(inout vec4 under, vec3 tone, float a) {
  under = vec4(tone * a, a) + under * (1. - a);
}
// Light adds to what is below it and hides little of it.
void glow(inout vec4 under, vec3 tone, float light) {
  light = clamp(light, 0., 1.);
  under = vec4(tone * light, light * .8) + under * (1. - light * .8);
}
void main() {
  vec2 p = local;
  float seed = mod(floor(time / GAP), 512.) + 1.;
  float t = mod(time, GAP) - .06;
  vec3 hot = mix(color, vec3(1), .88);
  vec4 c = vec4(0);

  vec2 q = vec2(p.x * 1.5 - time * .05, p.y * 2.6);
  q += (vec2(noise2(q + time * .06), noise2(q + 9.)) - .5) * .9;
  float puff = noise2(q) * .52 + noise2(q * 2.2 + 5.) * .27
    + noise2(q * 4.7 + 11.) * .14 + noise2(q * 9.7) * .07;
  float high = smoothstep(.42, 1.05, p.y + (puff - .5) * .5);
  float gather = smoothstep(0., .5, time);
  over(c, vec3(.035, .045, .075),
    gather * (.06 + .12 * strength + high * (.17 + .25 * strength)));

  // The channel burns out, and one weaker stroke follows down it.
  float life = t < 0. ? 0. : exp(-t * 3.4) + .5 * exp(-(t - .34) * 4.5)
    * smoothstep(.3, .36, t);
  life *= smoothstep(1.7, 1.1, t);
  if (life > .004) {
    float power = mix(.6, 1., strength);
    float tip = 1. - (1. - mix(.3, .02, strength)) * clamp(t / .07, 0., 1.);
    float x = trunk(p.y, seed);
    float lean = (trunk(p.y + .004, seed) - trunk(p.y - .004, seed)) / .008;
    float d = abs(p.x - x) / sqrt(1. + lean * lean);
    d = length(vec2(d, max(tip - p.y, 0.)));
    float width = max(mix(.0017, .0034, strength)
      * mix(.35, 1., smoothstep(tip, tip + .2, p.y)), pixel * .8);
    float core = smoothstep(width * 1.6, width * .5, d);
    // The wide glow follows a smoothed path, or every kink would streak it.
    float far = 0.;
    for (int k = -2; k < 3; k++)
      far += abs(p.x - trunk(p.y + float(k) * .035, seed)) * .2;
    far = length(vec2(far, max(tip - p.y, 0.)));
    float halo = exp(-max(d, far * .5) * 60.) * .5 + exp(-far * 13.) * .28;
    for (int k = 0; k < 6; k++) {
      float n = float(k) + 1.;
      float from = .95 - .72 * hash(seed * 5. + n * 11.);
      float size = mix(.1, .36, hash(seed * 7. + n * 3.)) * power;
      float end = from - size;
      if (p.y > from + .03 || p.y < end - .03 || from < tip) continue;
      float bx = branch(p.y, seed, n, from);
      float slant = (branch(p.y + .003, seed, n, from) - bx) / .003;
      float b = abs(p.x - bx) / sqrt(1. + slant * slant);
      b = max(b, max(p.y - from, end - p.y));
      float thin = clamp((p.y - end) / size, 0., 1.);
      float w = max(width * mix(.25, .62, thin), pixel * .6);
      core = max(core, smoothstep(w * 1.6, w * .4, b) * mix(.25, .85, thin));
      halo = max(halo, (exp(-b * 90.) * .4 + exp(-b * 24.) * .12) * thin);
    }
    // The cloud around the top of the bolt glows from inside.
    float near = length((p - vec2(trunk(1., seed), 1.02)) * vec2(.62, 1.15));
    glow(c, mix(color, vec3(1), .4), life * power * exp(-near * 3.1)
      * (.25 + .9 * puff) * mix(.3, .9, flash));
    // Keep the edge of the bolt readable on a pale map.
    over(c, color * vec3(.1, .12, .24), exp(-far * 26.) * .4 * min(life * 1.6, 1.));
    glow(c, mix(color, vec3(1), .25), halo * min(life * 1.25, 1.) * power);
    glow(c, hot, core * min(life * 2.4, 1.));
    // One bounded flash over the whole scene, for the first stroke only.
    glow(c, vec3(.95, .97, 1.), flash * .14 * power
      * smoothstep(0., .05, t) * exp(-t * 7.));
  }
  gl_FragColor = c;
}`,
};

// still is the moment shown when the display prefers reduced motion.
const weatherEffects = {
  rain: {
    passes: [rainHaze, rainStreaks, rainBeads],
    common: "",
    still: 8,
    pixels: 2_100_000,
  },
  waves: {
    passes: [sloshSheet, sloshSpray, sloshDrops, sloshRuns],
    common: slosh,
    still: 0.95,
    pixels: 1_100_000,
  },
  mist: {
    passes: [fogBanks],
    common: "",
    still: 6,
    pixels: 400_000,
  },
  thunder: {
    passes: [storm],
    common: "",
    still: 0.55,
    pixels: 1_400_000,
  },
};

function weatherProgram(gl, common, { vertex, fragment }) {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, weatherVertex + common + vertex],
    [gl.FRAGMENT_SHADER, weatherFragment + common + fragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, weatherShared + source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "vertex");
  gl.linkProgram(program);
  return program;
}

// Two triangles per quad, each corner tagged with the index of its drop.
function weatherQuads(count) {
  const corners = [-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1];
  const data = new Float32Array(count * 18);
  for (let i = 0; i < count * 6; ++i) {
    data[i * 3] = corners[(i % 6) * 2];
    data[i * 3 + 1] = corners[(i % 6) * 2 + 1];
    data[i * 3 + 2] = Math.floor(i / 6);
  }
  return data;
}

// Some TVs can run the full weather programs only at a smaller resolution.
// Treat software rendering as a starting budget. A receiver can switch
// adapters while it is open, so check each new context independently.
function softwareRenderer(gl) {
  try {
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    return (
      !!info &&
      /SwiftShader|llvmpipe|Microsoft Basic Render Driver/i.test(
        gl.getParameter(info.UNMASKED_RENDERER_WEBGL),
      )
    );
  } catch {
    // Browsers may restrict this optional probe.
    return false;
  }
}

// Decoding can fall behind even when animation frames arrive on time.
// Sample the receiver once per half second across all effects, taking the
// worst of simultaneous films. Keep counters local to the mounted players.
// 0 = no measured loss, 1/2/3 = mild/moderate/severe frame loss.
const decoderSamples = new WeakMap();
export function videoPressure(doc) {
  const film = doc.getElementById?.("film");
  if (!film || film.hidden) return 0;
  const now = doc.defaultView.performance.now();
  const previous = decoderSamples.get(film);
  if (previous && now - previous.at < 500) return previous.level;
  const readings = new WeakMap();
  let active = false;
  let level = 0;
  for (const player of film.querySelectorAll("video")) {
    if (player.hidden || player.paused || player.ended) continue;
    active = true;
    let current;
    try {
      current = player.getVideoPlaybackQuality?.();
    } catch {
      // Optional statistics can be disabled by the receiver.
    }
    if (!current) continue;
    readings.set(player, current);
    const before = previous?.readings.get(player);
    if (!before) continue;
    const frames = current.totalVideoFrames - before.totalVideoFrames;
    const dropped = current.droppedVideoFrames - before.droppedVideoFrames;
    if (frames < 4 || dropped <= 0) continue;
    // A single lost frame in a short sample warrants only the mild step.
    const loss = dropped / frames;
    const severity = dropped === 1 ? 1 : loss > 0.15 ? 3 : loss > 0.05 ? 2 : 1;
    level = Math.max(level, severity);
  }
  // Step up immediately, recover in stages after consecutive healthy samples.
  const restore = active && previous && level < previous.level;
  const good = restore ? previous.good + 1 : 0;
  const next = {
    at: now,
    readings,
    level: restore ? previous.level - Number(good >= 4) : level,
    good: good >= 4 ? 0 : good,
  };
  decoderSamples.set(film, next);
  return next.level;
}

const softwarePixels = {
  rain: 400_000,
  waves: 320_000,
  mist: 130_000,
  thunder: 225_000,
};

// Returns nothing when this display has no WebGL. lost reports a later
// failure, so the caller can put a simpler drawing in its place. Choose
// between still and animated water before the next frame. settled runs once
// still water is drawn.
export function createWeatherCanvas(
  element,
  { kind, color, flash = true },
  lost,
  settled,
) {
  const { passes, common, still, pixels } = weatherEffects[kind];
  const view = element.ownerDocument.defaultView;
  if (!view.WebGLRenderingContext || !view.ResizeObserver) return;
  const canvas = element.ownerDocument.createElement("canvas");
  canvas.width = canvas.height = 0;
  const options = {
    antialias: false,
    depth: false,
  };
  let gl = canvas.getContext("webgl", {
    ...options,
    failIfMajorPerformanceCaveat: true,
  });
  const limited = !gl || softwareRenderer(gl);
  gl ??= canvas.getContext("webgl", {
    ...options,
    failIfMajorPerformanceCaveat: false,
  });
  if (!gl) return;
  const budget = limited ? softwarePixels[kind] : pixels;
  let pressure = videoPressure(element.ownerDocument);
  const release = () => gl.getExtension("WEBGL_lose_context")?.loseContext();
  // Compiling can take half a second the first time. Where the browser can do
  // it in the background, wait for it without holding up the picture.
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const programs = passes.map((pass) => weatherProgram(gl, common, pass));
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    weatherQuads(Math.ceil(Math.max(...passes.map((p) => p.count(100))))),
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
    lastDraw,
    slow = 0,
    stalled = false;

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
        ["aspect", "pixel", "time", "strength", "flash", "color"].map(
          (name) => [name, gl.getUniformLocation(program, name)],
        ),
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
      gl.uniform1f(at.flash, flash && moving ? 1 : 0);
      gl.uniform3fv(at.color, rgb);
      gl.drawArrays(gl.TRIANGLES, 0, Math.round(passes[i].count(strength)) * 6);
    });
    canvas.dataset.weatherRenderer ??= limited ? "webgl-limited" : "webgl";
  }

  function redraw() {
    if (!moving) draw(still);
    else if (previous !== undefined) draw((previous - start) / 1000);
  }

  function resize() {
    const ratio = view.devicePixelRatio || 1;
    const width = canvas.clientWidth * ratio;
    const height = canvas.clientHeight * ratio;
    const pixels = budget * [1, 0.75, 0.38, 0.18][pressure];
    const scale =
      Math.min(1, Math.sqrt(pixels / Math.max(1, width * height))) * quality;
    const w = Math.round(width * scale);
    const h = Math.round(height * scale);
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    redraw();
    return true;
  }

  // A slow TV gets a softer picture before it gets a jerky one. Ignore the
  // single long gap left by a hidden tab or by another effect starting, but
  // not a run of them.
  function pace(gap) {
    const first = gap >= 500 && !stalled;
    stalled = gap >= 500;
    if (first) return;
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
    // Keep every shader pass on the host clock. Change resolution and
    // cadence together, preserving the running decoder and cue lifetime.
    const next = videoPressure(element.ownerDocument);
    if (pressure !== next) {
      pressure = next;
      if (resize()) lastDraw = now;
    }
    const interval = [limited ? 32 : 0, 32, 49, 65][pressure];
    if (lastDraw === undefined || now - lastDraw >= interval) {
      draw((now - start) / 1000);
      lastDraw = now;
    }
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
