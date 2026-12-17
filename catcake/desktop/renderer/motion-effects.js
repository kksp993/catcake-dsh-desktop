// Draw in a 220-unit short axis. The player supplies both the clock and the
// anchors; this layer owns neither a timer nor an input surface.
const ink = '#443455';
const cream = '#fffbea';
const gold = '#ffcb50';
const coral = '#fb6489';
const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const ramp = (value, start, end) => clamp((value - start) / (end - start), 0, 1);

function stroke(context, color, width) {
  context.strokeStyle = color;
  context.lineWidth = width;
  context.stroke();
}

function sticker(context, color) {
  stroke(context, cream, 4);
  stroke(context, ink, 2);
  context.fillStyle = color;
  context.fill();
}

function sparkle(context, centerX, centerY, radius, points = 4) {
  context.beginPath();
  for (let index = 0; index < points * 2; index++) {
    const angle = Math.PI * index / points - Math.PI / 2;
    const length = index % 2 ? radius * .38 : radius;
    context.lineTo(centerX + Math.cos(angle) * length, centerY + Math.sin(angle) * length);
  }
  context.closePath();
  sticker(context, gold);
}

function drawImpact(context, age) {
  if (age < 0 || age >= 1) return;
  context.save();
  context.globalAlpha = 1 - ramp(age, .48, 1);
  context.rotate(-.35 + age * .5);
  sparkle(context, 0, 0, 9 + 8 * Math.sin(age * Math.PI), 7);
  for (let index = 0; index < 5; index++) {
    context.rotate(Math.PI * .4);
    context.beginPath();
    context.moveTo(15 + age * 7, 0);
    context.lineTo(24 + age * 5, 0);
    stroke(context, cream, 4);
    stroke(context, '#eb792f', 2.2);
  }
  context.restore();
}

function drawSweep(context, age, second) {
  if (age < 0 || age >= 1) return;
  context.save();
  context.globalAlpha = ramp(age, 0, .3) * (1 - ramp(age, .5, 1));
  context.scale(.5 + .5 * ramp(age, 0, .4), 1);
  context.rotate(second ? -.14 : .08);
  const gradient = context.createLinearGradient(-80, 0, 76, 0);
  gradient.addColorStop(0, '#ffab3855');
  gradient.addColorStop(.56, '#fffad9');
  gradient.addColorStop(1, gold);
  context.beginPath();
  context.moveTo(-83, -14);
  context.bezierCurveTo(-61, 23, 50, 27, 84, -21);
  context.bezierCurveTo(75, 40, -70, 36, -83, -14);
  context.fillStyle = gradient;
  context.fill();
  stroke(context, '#fa983d', 1.4);
  context.beginPath();
  context.moveTo(-64, 16);
  context.quadraticCurveTo(-26, 35, 21, 29);
  stroke(context, cream, 2.4);
  context.restore();
}

function drawHeart(context, age, side) {
  if (age < 0 || age >= 1) return;
  context.save();
  const size = ramp(age, 0, .17) * (1 - ramp(age, .65, 1));
  context.translate(side * (7 + 12 * age), -6 - 34 * age);
  context.rotate(.28 * side);
  context.scale(size, size);
  context.beginPath();
  context.moveTo(0, 9);
  context.bezierCurveTo(-21, -3, -6, -16, 0, -6);
  context.bezierCurveTo(6, -16, 21, -3, 0, 9);
  sticker(context, side > 0 ? coral : '#ffa1ad');
  context.restore();
}

function drawRadar(context, progress, room) {
  if (progress < .14 || progress >= .92) return;
  const strength = ramp(progress, .14, .23) * (1 - ramp(progress, .81, .92));
  context.globalAlpha = strength;
  for (const moment of [.18, .37, .56]) {
    const age = (progress - moment) / .3;
    if (age < 0 || age >= 1) continue;
    context.globalAlpha = strength * (1 - age ** 2);
    context.beginPath();
    context.arc(0, 0, 6 + (Math.min(room - 4, 30) - 6) * age, 0, Math.PI * 2);
    stroke(context, '#26637c', 4 - age);
    stroke(context, '#97fff1', 2.6 - age);
  }
  context.globalAlpha = strength;
  sparkle(context, 0, 0, 7 + 4 * ramp(progress, .58, .68));
}

function drawQuestion(context, progress) {
  if (progress < .16 || progress >= .91) return;
  const size = ramp(progress, .16, .3) * (1 - ramp(progress, .75, .91));
  const bounce = Math.sin(Math.PI * ramp(progress, .23, .4));
  context.translate(0, 8 * (1 - size) - 3 * bounce);
  context.rotate(.15 - .35 * (1 - size) + .05 * Math.sin(progress * 17));
  context.scale(size, size);
  // Draw the hook and dot together so the mark is independent of installed fonts.
  context.beginPath();
  context.moveTo(-10, -8);
  context.bezierCurveTo(-9, -22, 14, -22, 11, -8);
  context.bezierCurveTo(10, -1, 0, -2, 0, 6);
  context.moveTo(0, 17);
  context.lineTo(0, 17.5);
  stroke(context, cream, 14);
  stroke(context, ink, 11);
  stroke(context, gold, 7);
  if (progress < .52) sparkle(context, -20, 6, 4 + bounce * 2);
}

function drawTicks(context, progress, down) {
  const age = down ? (progress - .47) / .36 : (progress - .26) / .48;
  if (age < 0 || age >= 1) return;
  context.globalAlpha = ramp(age, 0, .12) * (1 - ramp(age, .8, 1));
  const offset = down ? 6 * age : 4 * Math.cos(6 * Math.PI * age);
  context.translate(0, offset);
  context.rotate(down ? .1 : -.38);
  for (const index of [-1, 0, 1]) {
    const position = index * 7;
    context.beginPath();
    context.moveTo(position, -8);
    context.quadraticCurveTo(position + (down ? 0 : 3), 0, position, 9 - Math.abs(index) * 5);
    stroke(context, cream, 5);
    stroke(context, down ? '#76649a' : ink, 2.8);
  }
}

function paint(context, frame, width, height, tip, head) {
  const { name, progress } = frame;
  const scale = Math.min(width, height) / 220;
  const right = width / scale;
  const bottom = height / scale;
  context.scale(scale, scale);
  context.lineJoin = context.lineCap = 'round';
  const tipX = tip.x / scale;
  const tipY = tip.y / scale;
  const headX = head.x / scale;
  const headY = head.y / scale;
  function anchor(horizontal, vertical, margin, topMargin = margin) {
    context.translate(clamp(horizontal, margin, right - margin), clamp(vertical, topMargin, bottom - margin));
  }
  if (name === 'question') {
    anchor(headX + 41, headY - 16, 32);
    drawQuestion(context, progress);
  } else if (name === 'secret') {
    anchor(tipX, tipY, 33, 54);
    drawHeart(context, (progress - .21) / .34, 1);
    drawHeart(context, (progress - .39) / .34, -1);
    drawHeart(context, (progress - .55) / .34, 1);
  } else if (name === 'radar') {
    anchor(tipX, tipY, 15);
    const room = Math.min(tipX, tipY, right - tipX, bottom - tipY);
    drawRadar(context, progress, Math.max(15, room));
  } else if (name === 'scratch') {
    anchor(tipX - 17, tipY - 10, 22);
    drawTicks(context, progress, false);
  } else if (name === 'facepalm' && progress >= .47) {
    anchor(headX + 28, headY + 10, 21);
    drawTicks(context, progress, true);
  } else {
    if (name === 'sweep') {
      context.save();
      anchor(right / 2, tipY + 4, 46);
      drawSweep(context, (progress - .22) / .24, false);
      drawSweep(context, (progress - .61) / .24, true);
      context.restore();
    }
    anchor(tipX, tipY, 33);
    const moments = name === 'tap' ? [.37, .67] : name === 'sweep' ? [.31, .7] : [.32];
    for (const moment of moments) drawImpact(context, (progress - moment) / .15);
  }
}

export function createMotionEffects(stage) {
  let canvas;
  let context;
  function clear() {
    if (!canvas || canvas.hidden) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    canvas.hidden = true;
  }
  function draw(frame, tip, head) {
    if (!canvas) {
      canvas = stage.ownerDocument.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:1';
      context = canvas.getContext('2d');
      stage.appendChild(canvas);
    }
    const width = stage.clientWidth;
    const height = stage.clientHeight;
    if (!width || !height) return clear();
    const density = Math.min(3, devicePixelRatio * stage.getBoundingClientRect().width / width);
    const pixelWidth = Math.max(1, Math.round(width * density));
    const pixelHeight = Math.max(1, Math.round(height * density));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    canvas.hidden = false;
    canvas.dataset.motion = frame.name;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.save();
    context.scale(density, density);
    paint(context, frame, width, height, tip, head);
    context.restore();
  }
  return { draw, clear };
}
