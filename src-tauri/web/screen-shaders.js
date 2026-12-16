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

// Rough sea at the viewer's feet. A swell rolls in out of the picture, slops
// up against the lower part of the screen and throws spray on the glass. The
// scene above it stays in view.
const surge = `
const float PERIOD = 5.5;
// Seconds from the start of a swell until it meets the screen.
const float HIT = 1.4;
float turn() { return mod(floor(time / PERIOD), 512.); }
float since() { return mod(time, PERIOD); }
// Where the swell comes from. It hits hardest straight in front of that.
vec2 source() { return vec2(aspect * (.28 + .44 * hash(turn() + 4.2)), .17); }
// How high up the glass the water slops. No two swells are the same size.
float splashed(float x) {
  float s = turn();
  float near = (x - source().x) / .55;
  return mix(.12, .4, strength) * mix(.75, 1.15, hash(s + 1.7))
    * (.62 + .5 * exp(-near * near))
    + (.4 + strength) * (.13 * noise(x * 3.7 + s * 7.) + .05 * noise(x * 9.7 - s));
}
`;

const surgeWall = {
  count: () => 1,
  vertex: fullPicture,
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
  a = clamp(a, 0., 1.);
  under = vec4(tone * a, a) + under * (1. - a);
}
// Foam torn into strands. cover runs from bare water to solid white.
float torn(vec2 q, float cover, out float lit) {
  lit = 0.;
  if (cover < .02) return 0.;
  float tear = noise2(q * 1.3 + 40.) * .6 + noise2(q * 3.1) * .4;
  float lace = min(walls(q), walls(q * 2.3 + 9.) * 1.2 + .04)
    + smoothstep(.35, .8, tear) * .4 - .06;
  float fine = noise2(q * 7.) * .6 + noise2(q * 15.) * .4;
  lit = clamp(.6 + (cover - lace) * .45 + (fine - .5) * .6, 0., 1.);
  return smoothstep(cover + .03, cover - .17, lace + (fine - .5) * .2)
    * smoothstep(.02, .16, cover);
}

// The wave on its way in. Dividing by its distance makes it loom.
vec4 wall(vec2 p, float t, vec3 white) {
  vec4 c = vec4(0);
  float s = turn();
  float away = t < HIT ? 1. + 6. * (1. - t / HIT) : 1. / (1. + 1.6 * (t - HIT));
  vec2 w = (p - source()) * away;
  float end = smoothstep(7., .3, abs(w.x));
  float crest = mix(.07, .25, strength) * mix(.45, 1., end)
    + (noise(w.x * 1.7 + s * 5.) - .5) * .13
    + (noise(w.x * 5.3 - s + t) - .5) * .05
    + (noise2(vec2(w.x * 17., t * 5.)) - .5) * .02;
  float foot = -.22 + (noise(w.x * 2.3 + t) - .5) * .04;
  float seen = smoothstep(0., .22, t / HIT);
  float soft = pixel * away * 1.5;
  float u = (w.y - foot) / (crest - foot);

  // The sea it draws back from the foot, fading out towards the viewer.
  if (w.y < foot + .06) {
    float depth = .5 / max(.02, (source().y - p.y));
    float ripple = noise2(vec2(w.x * 3., depth * 9. + t * 5.));
    over(c, mix(color * .3, color * .8, ripple),
      seen * .7 * smoothstep(HIT + .1, HIT - .3, t));
  }
  if (w.y < crest + soft && w.y > foot - .06) {
    float on = smoothstep(crest + soft, crest - soft, w.y)
      * smoothstep(foot - .06, foot + .03, w.y);
    // Water is dragged up the face, so everything on it streams upwards.
    vec2 q = vec2(w.x + .1 * sin(w.y * 4. + s), w.y * .42 - t * .75);
    float ribs = noise2(q * vec2(9., 3.)) * .6 + noise2(q * vec2(23., 7.)) * .4;
    float next = noise2(q * vec2(9., 3.) + vec2(.35, .1)) * .6
      + noise2(q * vec2(23., 7.) + vec2(.35, .1)) * .4;
    // Dark and hollow below, glowing where the light comes through the lip.
    vec3 tone = mix(color * vec3(.07, .15, .2), color * vec3(.32, .56, .62),
      smoothstep(.05, .7, u));
    tone = mix(tone, mix(color, vec3(.75, 1., .95), .35),
      smoothstep(.55, .95, u) * .75);
    tone *= .78 + .5 * ribs;
    tone += white * pow(clamp((ribs - next) * 2.2 + .25, 0., 1.), 3.) * .55;
    over(c, tone, on * seen * .97);
    // The lip topples forward in tongues of foam, and the foot boils.
    float lip = .04 + .1 * noise(w.x * 3.7 + s * 3. + t * .8)
      + .04 * noise(w.x * 11. - t * 2.);
    float cover = smoothstep(lip * 1.5, 0., crest - w.y) * 1.25
      + smoothstep(.12, 0., w.y - foot) * .95
      + .34 * noise2(q * vec2(4., 2.4) + 7.) * smoothstep(0., .5, u);
    float lit;
    float foam = torn(q * vec2(13., 16.) + s, cover, lit);
    over(c, mix(color * .55, white, lit), foam * on * seen);
  }
  // Spray blows back off the crest.
  float above = w.y - crest;
  if (above > -.03 && above < .4) {
    float mist = exp(-max(above, 0.) * 13.)
      * (noise2(w * 4. + vec2(0., -t * 3.)) * .7 + noise2(w * 11. - t * 2.) * .5);
    over(c, white, mist * seen * .62);
    // Clots of water are flung up ahead of it.
    float clot = noise2(vec2(w.x * 19. + s, w.y * 15. - t * 5.)) * .65
      + noise2(vec2(w.x * 51., w.y * 39. - t * 11.)) * .35;
    over(c, white, smoothstep(.56, .64, clot - max(above, 0.) * 2.6) * seen * .9);
  }
  return c;
}

// The water that slops up the glass, hangs for a moment and runs back down.
vec4 slop(vec2 p, float t, vec3 white) {
  vec4 c = vec4(0);
  float s = turn();
  // It shoots up in tongues. Some hang on longer than others.
  float uneven = noise(p.x * 3.3 + s * 3.) * .45 + noise(p.x * 9.1 - s) * .35
    + noise(p.x * 23. + s) * .2;
  float fall = max(0., t - .16 - .5 * uneven);
  float level = splashed(p.x) * (1. - .55 * exp(-t * mix(6., 14., uneven)))
    - .07 * fall - .06 * fall * fall;
  // The sea keeps rocking against the glass after the blow.
  level += (.02 * sin(t * 3.3 + p.x * 3.1 + s) + .012 * sin(t * 5.1 - p.x * 7.3))
    * exp(-t * .45) * smoothstep(0., .5, t);
  if (p.y - level > .6) return c;
  // The top breaks into clots and droplets while it is still flying.
  float wild = exp(-t * 2.6);
  vec2 fly = vec2(p.x, p.y - .55 * t + .5 * t * t);
  float broken = noise2(fly * vec2(19., 13.) + s) * .45
    + noise2(fly * vec2(41., 31.) - s) * .33 + noise2(fly * 87.) * .22 - .5;
  float d = level - p.y + broken * mix(.03, .42, wild);
  float wet = smoothstep(-.004, .01, d);

  // A puff of fine spray goes up ahead of the water.
  float puff = exp(-max(p.y - level, 0.) * 6.) * exp(-t * 2.2)
    * smoothstep(0., .12, t);
  if (puff > .01) {
    // Turn each layer, or the grain lines up into squares.
    vec2 turned = mat2(.8, .6, -.6, .8) * fly;
    float mist = noise2(fly * 5. + s) * .5 + noise2(turned * 12. - s) * .3
      + noise2(mat2(.6, .8, -.8, .6) * fly * 29.) * .2;
    over(c, white, puff * smoothstep(.28, .8, mist) * mix(.6, 1., strength));
  }
  if (wet <= 0.) return c;

  // It tumbles at first, then slides down and is drawn out into streaks.
  float drawn = smoothstep(.15, 1.3, t);
  vec2 q = vec2(p.x + (noise2(p * vec2(5., 3.) + s) - .5) * .05,
    p.y - .12 * exp(-t * 5.) + .07 * t + .05 * t * t);
  vec2 f = q * vec2(1., mix(1., .38, drawn));

  // Clear water shows as a tint, with a bright and a dark side to each fold.
  float fold = noise2(f * 13. + s) * .6 + noise2(f * 31.) * .4;
  float side = noise2(f * 13. + s + vec2(.25, .2)) * .6
    + noise2(f * 31. + vec2(.3, .25)) * .4;
  float bend = (fold - side) * 2.6;
  float deep = smoothstep(0., .22, d);
  over(c, mix(color * vec3(.14, .3, .37), color * vec3(.62, .85, .9),
    clamp(.42 + bend, 0., 1.)),
    wet * mix(.35, .8, deep) * mix(1., .42, smoothstep(.3, 2.4, t)));
  over(c, white, wet * smoothstep(.45, 1., bend) * .45);

  // Foam is solid where the water breaks, then tears open and is left in
  // strands that slide down with it.
  float cover = 1.25 * exp(-t * 2.4) * mix(1., .55, deep)
    + .62 * exp(-max(d, 0.) * 13.) * exp(-t * .55)
    + .42 * exp(-t * .5) * (noise2(f * 4.7 + s * 2.) - .22);
  // Leave it in patches, or the strands show as an even net.
  float patch1 = noise2(f * 6.1 + 50.) * .6 + noise2(f * 14. + s) * .4;
  cover *= mix(1., 1.9 * smoothstep(.3, .68, patch1), drawn);
  vec2 kink = vec2(noise2(f * 17.) - .5, noise2(f * 17. + 70.) - .5);
  float lit;
  float foam = torn(f * 18. + kink * .55 + s, cover, lit);
  over(c, mix(color * .55, white, lit), foam * wet * mix(.7, .96, lit));
  over(c, white, wet * exp(-abs(d - .008) * 130.) * .35
    * smoothstep(.4, 1., t) * noise(p.x * 23. + s));
  return c;
}

void main() {
  float t = since();
  vec3 white = mix(color, vec3(1), .92);
  vec4 c = vec4(0);
  if (local.y < .85 && t < HIT + .16) {
    c = wall(local, t, white);
    // The swell is spent once its water is on the glass.
    c *= smoothstep(HIT + .16, HIT + .06, t);
  }
  if (t > HIT) {
    vec4 hit = slop(local, t - HIT, white);
    c = hit + c * (1. - hit.a);
  }
  gl_FragColor = c;
}`,
};

// Water thrown up off the swell as it hits.
const surgeSpray = {
  count: (strength) => 160 + strength * 4.5,
  vertex: `
void main() {
  float i = vertex.z + 9000.;
  float s = turn();
  float seed = hash2(vec2(i, s));
  float big = hash2(vec2(i + 5., s));
  float clock = since() - HIT - .22 * hash2(vec2(i + 23., s));
  float last = .45 + .75 * hash2(vec2(i + 17., s));
  if (clock <= 0. || clock > last) { hide(); return; }
  // Most of it comes from where the swell hits hardest.
  float x = mix(hash2(vec2(i + 3., s)) * aspect,
    source().x + (seed - .5) * .9, step(.35, big));
  vec2 speed = vec2((seed - .5) * 1.1 + (x - source().x) * .4,
    mix(.5, 1.75, hash2(vec2(i + 29., s))) * (.55 + .6 * strength));
  vec2 at = vec2(x, splashed(x) * .55) + speed * clock
    - vec2(0, 1.15 * clock * clock);
  float size = max(mix(.0015, .0078, big * big * big * big) * (1. + clock), pixel);
  vec2 along = normalize(speed - vec2(0, 2.3 * clock));
  float smear = 1.1 + 2.6 * length(speed - vec2(0, 2.3 * clock));
  local = vertex.xy;
  look = vec4(smoothstep(last, last * .5, clock), 0, 0, 0);
  place(at + along * local.y * size * smear
    + vec2(along.y, -along.x) * local.x * size);
}`,
  fragment: `
void main() {
  // Round at the front and drawn out to a point behind.
  float r = length(vec2(local.x * (1.5 - local.y * .6), local.y));
  float body = smoothstep(1., .5, r);
  float light = smoothstep(.95, .2, length(local - vec2(-.2, .15)));
  float a = body * mix(.4, .95, light) * look.x;
  gl_FragColor = vec4(mix(color * .5, vec3(.97, .99, 1.), light) * a, a);
}`,
};

// Spray that lands on the glass. The heavy drops run back down.
const surgeBeads = {
  count: (strength) => 45 + strength * 2.2,
  vertex: `
void main() {
  float i = vertex.z + 5000.;
  float s = turn();
  float seed = hash2(vec2(i, s));
  float big = hash2(vec2(i + 71., s));
  float far = hash2(vec2(i + 37., s));
  vec2 at = vec2(hash2(vec2(i + 13., s)) * aspect, 0.);
  float high = splashed(at.x);
  at.y = high * .5 + far * far * (.35 + .6 * strength);
  // Below the top of the water they only show once it has drained away.
  float clock = since() - HIT - .12 - .5 * at.y - .25 * seed
    - 1.2 * smoothstep(high + .02, high - .06, at.y);
  float end = PERIOD - .2 - 1.6 * hash(i + s);
  float shown = smoothstep(0., .04, clock) * smoothstep(end, end - .8, since());
  if (clock <= 0. || shown <= 0.) { hide(); return; }
  float open = exp(-clock * 13.);
  float size = mix(.0032, .019, big * big * big) * (1. + open * .8);
  float slide = step(.7, big) * max(0., clock - .3 - 1.4 * seed) * 1.3;
  float fall = (floor(slide) + smoothstep(.45, .95, fract(slide)))
    * (.07 + .09 * hash(i + s)) + slide * .008;
  at.y -= fall;
  at.x += .012 * (noise(at.y * 23. + seed * 40.) - .5) * smoothstep(0., .05, fall);
  look = vec4(shown * .95, fall / size, seed * 40., open);
  local = vertex.xy;
  if (local.y > 0.) local.y *= 1.5 + min(look.y, TAIL);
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
    passes: [surgeWall, surgeSpray, surgeBeads],
    common: surge,
    still: 1.75,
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
