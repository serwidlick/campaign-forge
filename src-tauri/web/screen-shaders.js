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

// A wave washes up the picture from the bottom edge, slows, and drains back
// while a smaller one follows it in. It looks like surf on a beach seen from
// above: clear water, a white leading edge and lace foam left behind.
const wash = `
const float PERIOD = 8.;
const float UP = 1.7;
const float DOWN = 3.9;
const float LOW = -.14;
float turn() { return mod(floor(time / PERIOD), 512.); }
float since() { return mod(time, PERIOD); }
// The edge of a wash is a row of rounded lobes that meet in sharp notches.
float lobes(float x, float seed) {
  float best = -1., cell = floor(x);
  for (int k = -1; k < 2; k++) {
    float i = cell + float(k);
    float from = x - i - .15 - .7 * hash(i + seed * 7.3 + 90.);
    best = max(best, hash(i * 1.7 + seed * 3.1 + 70.) * .6 - from * from * .8);
  }
  return best;
}
// How far up the picture the wave gets at x.
float reach(float x, float seed) {
  return mix(.36, .9, strength) * (.74 + .58 * lobes(x * 1.35, seed)
    + .13 * lobes(x * 4.3, seed + 11.));
}
// Height of the water's edge. It slows as it climbs, then falls away.
float front(float top, float t) {
  float rise = 1. - pow(1. - clamp(t / UP, 0., 1.), 2.3);
  float fall = pow(clamp((t - UP) / DOWN, 0., 1.), 1.7);
  return LOW + (top - LOW) * (rise - fall);
}
// Some parts of the wave arrive before others.
float late(float x, float seed) { return .02 + .24 * noise(x * 1.4 + seed * 5.); }
`;

const washSheet = {
  count: () => 1,
  vertex: `
void main() {
  local = (vertex.xy + 1.) * .5 * vec2(aspect, 1);
  look = vec4(0);
  place(local);
}`,
  fragment: `
// Distance to the nearest wall between bubbles.
float walls(vec2 p) {
  vec2 i = floor(p), f = p - i;
  float a = 8., b = 8.;
  for (int y = -1; y < 2; y++) for (int x = -1; x < 2; x++) {
    vec2 g = vec2(x, y);
    float h = hash2(i + g);
    vec2 r = g + vec2(h, fract(h * 57.3)) * .9 - f;
    float d = dot(r, r);
    if (d < a) { b = a; a = d; } else if (d < b) b = d;
  }
  return sqrt(b) - sqrt(a);
}
void over(inout vec4 under, vec3 tone, float a) {
  under = vec4(tone * a, a) + under * (1. - a);
}
void main() {
  vec2 p = local;
  float s = turn();
  // Rough up the edge so it never reads as a drawn curve.
  float rough = (noise2(p * 5.3 + s) - .5) * .06 + (noise2(p * 15. - s) - .5) * .022
    + (noise2(p * 47. + s) - .5) * .007;
  float y = p.y + rough;
  float x = p.x + (noise2(p * 4.1 - s) - .5) * .07;
  float t = since() - late(x, s);
  float top = reach(x, s);
  float edge = front(top, t);
  float d = edge - y;
  // The second wave runs in over the first as it drains.
  float second = front(reach(x + 3.7, s + 40.) * .62, t - 2.7) - y;
  float body = max(d, second);
  float draining = smoothstep(UP * .8, UP + DOWN * .6, t);
  if (body < -.06 && (t < UP || y > top + .02)) discard;

  // Foam rides on the water, and is drawn out as the water runs back.
  float carried = body > 0.
    ? front(mix(.36, .9, strength) * .9, since() - .2) * .8 + edge * .2 : 0.;
  vec2 q = vec2(p.x, (p.y - carried * .85) * mix(1., .6, draining));
  q += (vec2(noise2(q * 3.1 + s), noise2(q * 3.1 - s + 9.)) - .5) * .1;
  q += (vec2(noise2(q * 11.), noise2(q * 11. + 30.)) - .5) * .026;
  // Torn walls look like foam. Whole ones look like a honeycomb.
  float tear = noise2(q * 9. + 40.) * .6 + noise2(q * 23.) * .4;
  float lace = min(walls(q * 8. + s), walls(q * 19. + s) * 1.2 + .04)
    + smoothstep(.35, .8, tear) * .42 - .06;
  float fine = noise2(q * 60.) * .6 + noise2(q * 120.) * .4;
  float patchy = noise2(q * 2.3 + s * 3.);

  vec4 c = vec4(0);
  vec3 white = mix(color, vec3(1), .9);
  float wet = smoothstep(0., mix(.012, .003, draining), body);

  // Glass the wave has left: dark and shiny, with foam dissolving on it.
  float left = t > UP && y < top
    ? t - UP - DOWN * pow(clamp((top - y) / (top - LOW), 0., 1.), 1. / 1.7)
    : -1.;
  float cover = 0.;
  if (left > 0. && wet < 1.) {
    over(c, color * .22, .2 * exp(-left * .75) * smoothstep(0., .03, top - y));
    cover = (.3 * exp(-left * 1.3) * (.3 + patchy)
      + .2 * exp(-(top - y) * 18.) * exp(-left * .8))
      * smoothstep(0., .07, top - y + (tear - .5) * .08);
  }
  if (body > 0.) {
    float deep = 1. - exp(-body * 3.2);
    vec3 tone = mix(mix(color, vec3(1), .12), color * vec3(.3, .46, .52), deep);
    over(c, tone, wet * mix(.2, .74, deep) * mix(1., .78, draining));
    // Light bent by the ripples draws a moving net on whatever is below.
    vec2 r = q * 7. + vec2(time * .16, time * .11);
    float net = 1. - abs(noise2(r) * 2. - 1.);
    net *= 1. - abs(noise2(r * 1.7 - time * .24) * 2. - 1.);
    over(c, white, wet * pow(net, 4.) * .42 * smoothstep(0., .12, body));
    cover = exp(-max(d, 0.) * 30.) * step(0., d)
        * mix(.75 + .75 * noise2(q * 9. + s), .34, draining)
      + step(0., second) * exp(-second * 20.) * (.5 + .7 * noise2(q * 9.))
      + (.1 + .56 * patchy) * exp(-body * 2.9) * mix(1., .6, draining)
      + .15 * patchy;
  }
  // A thin shadow lifts the water off the picture.
  over(c, color * .06, exp(min(body, 0.) * 70.) * .34 * (1. - wet)
    * (1. - draining));
  float foam = smoothstep(cover + .03, cover - .17, lace + (fine - .5) * .2)
    * smoothstep(.02, .16, cover);
  // Thick foam is lit from above and blue in its hollows.
  float lit = clamp(.62 + (cover - lace) * .5 + (fine - .5) * .55, 0., 1.);
  over(c, mix(color * .72, white, lit), foam * mix(.62, .97, lit)
    * (body > 0. ? wet : 1.));
  gl_FragColor = c * smoothstep(PERIOD, PERIOD - .7, since());
}`,
};

// A little spray jumps off the leading edge while the wave is climbing.
const washSpray = {
  count: (strength) => 60 + strength * 2.2,
  vertex: `
void main() {
  float i = vertex.z + 9000.;
  float s = turn();
  float seed = hash2(vec2(i, s));
  float big = hash2(vec2(i + 5., s));
  float x = hash2(vec2(i + 3., s)) * aspect;
  float born = late(x, s) + UP * mix(.12, .62, seed);
  float clock = since() - born;
  float last = .34 + .4 * big;
  if (clock <= 0. || clock > last) { hide(); return; }
  float from = front(reach(x, s), born - late(x, s));
  vec2 speed = vec2((hash2(vec2(i + 7., s)) - .5) * .5,
    mix(.5, 1., hash2(vec2(i + 11., s))) * (.5 + .4 * strength));
  vec2 at = vec2(x, from) + speed * clock - vec2(0, .75 * clock * clock);
  vec2 going = speed - vec2(0, 1.5 * clock);
  float size = max(mix(.0018, .0078, big * big * big), pixel);
  float smear = 1. + min(length(going) * 1.6, 1.6);
  vec2 along = normalize(going);
  local = vertex.xy;
  look = vec4(smoothstep(0., .04, clock) * smoothstep(last, last * .5, clock),
    0, 0, 0);
  place(at + along * local.y * size * smear
    + vec2(along.y, -along.x) * local.x * size);
}`,
  fragment: `
void main() {
  float r = length(local);
  float body = smoothstep(1., .55, r);
  float light = smoothstep(.95, .2, length(local - vec2(-.2, .15)));
  float a = body * mix(.4, .95, light) * look.x;
  gl_FragColor = vec4(mix(color * .5, vec3(.97, .99, 1.), light) * a, a);
}`,
};

// Spatter that lands just past the highest reach of the wave. Most drops
// stay put and dry, and the heavy ones run back down.
const washBeads = {
  count: (strength) => 30 + strength * 1.3,
  vertex: `
void main() {
  float i = vertex.z + 5000.;
  float s = turn();
  float seed = hash2(vec2(i, s));
  float big = hash2(vec2(i + 71., s));
  float far = hash2(vec2(i + 37., s));
  float x = hash2(vec2(i + 13., s)) * aspect;
  float clock = since() - late(x, s) - UP * mix(.4, .85, seed);
  float end = PERIOD - .4 - 2. * hash(i + s);
  float shown = smoothstep(end, end - .8, since());
  if (clock <= 0. || shown <= 0.) { hide(); return; }
  vec2 at = vec2(x, reach(x, s) + .015 + .26 * far * far * (.5 + strength));
  float size = mix(.0022, .0125, big * big * big) * mix(1.1, .7, far);
  float slide = step(.66, big) * max(0., clock - .6 - 2. * seed);
  float fall = slide * slide * .04 + .05 * slide;
  at.y -= fall;
  at.x += .006 * sin(at.y * 31. + seed * 40.) * smoothstep(0., .05, fall);
  float tail = min(fall / size, 20.);
  local = vertex.xy;
  if (local.y > 0.) local.y *= 1. + tail;
  look = vec4(shown * .92, tail, seed * 40., exp(-clock * 14.));
  place(at + local * size);
}`,
  fragment: waterBead,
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
    passes: [washSheet, washSpray, washBeads],
    common: wash,
    still: 1.9,
    pixels: 1_400_000,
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
