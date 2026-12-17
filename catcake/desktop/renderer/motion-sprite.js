// Both WebP sets share a silhouette within each set. Coordinates are in the
// original 512 px artwork, before CSS layout, floating or rotation.
const front = {
  pivot: [178, 333], tip: [66, 355], rise: 98, baseBend: .39,
  shell: { rightEdge: 400, leftEdge: 188, stretch: 1, drop: 0 },
  tail: 'M0 310 H98 Q167 317 180 302 Q205 328 190 352 Q177 369 131 384 L94 410 H0 Z',
  cut: 'M0 310 L99 310 Q161 313 180 301 Q206 333 188 355 L165 379 V410 H0 Z',
};
const illustration = {
  pivot: [166, 364], tip: [76, 426], rise: 130, baseBend: .21,
  shell: { rightEdge: 390, leftEdge: 191, stretch: 2.3, drop: 18 },
  tail: 'M0 386 L102 384 Q144 374 157 347 Q170 326 181 344 Q194 361 188 388 L170 421 L125 475 H0 Z',
  cut: 'M0 385 L106 381 Q144 369 157 345 Q171 324 183 344 Q195 361 187 391 L182 424 V480 H0 Z',
};

function createSurface(image, width, height) {
  const canvas = image.ownerDocument.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function separateArtwork(image, layout) {
  const body = createSurface(image, 512, 512);
  const background = body.getContext('2d');
  background.drawImage(image, 0, 0);
  // Fill only the hidden area behind the lifted tail from the other side of
  // this same cake. Never mirror its eyes, paws or the rest of the costume.
  background.clip(new Path2D(layout.cut));
  background.clearRect(0, 0, 512, 512);
  const { rightEdge, leftEdge, stretch, drop } = layout.shell;
  background.translate(leftEdge, drop);
  background.scale(-stretch, 1);
  background.drawImage(image, -rightEdge, 0);

  const [pivotX, pivotY] = layout.pivot;
  const [tipX, tipY] = layout.tip;
  const length = Math.hypot(tipX - pivotX, tipY - pivotY);
  // Store the tail along +X, with padding around its root and rounded end.
  const tail = createSurface(image, 216, 144);
  const texture = tail.getContext('2d');
  texture.translate(36, 72);
  texture.rotate(-Math.atan2(tipY - pivotY, tipX - pivotX));
  texture.translate(-pivotX, -pivotY);
  texture.clip(new Path2D(layout.tail));
  texture.drawImage(image, 0, 0);
  return { source: image.currentSrc, layout, body, tail, length };
}

// Join a constant limit to free motion without a sudden change in velocity.
function smoothMinimum(value, limit, blendWidth) {
  const overlap = Math.max(0, blendWidth - Math.abs(limit - value));
  return Math.min(limit, value) - overlap ** 2 / (4 * blendWidth);
}

function projectTip(layout, frame) {
  const [horizontal, vertical] = frame.transitionTip ?? frame.points.at(-1);
  const [pivotX, pivotY] = layout.pivot;
  const [restX, restY] = layout.tip;
  if (!frame.weight) return { x: restX, y: restY };
  const travel = (horizontal + 2.32) * 96;
  const leftRoom = restX - 60;
  const targetX = restX + (travel < 0 ? leftRoom * Math.tanh(travel / leftRoom) : travel);
  // Above the forehead, ease into the available headroom rather than clipping
  // the tip on the taller illustration. Below it keep contact points exact.
  const crownHeight = 2.73;
  const rise = (Math.min(vertical, crownHeight) - .44) * layout.rise;
  const overreach = Math.max(0, vertical - crownHeight) * layout.rise;
  const targetY = restY - rise - 54 * Math.tanh(overreach / 54);
  // A close pointer can still sit over the pivot in a flat projection. Route
  // those taps around it, using each artwork's own resting length.
  const restLength = Math.hypot(restX - pivotX, restY - pivotY);
  const distance = (targetX - pivotX) / (restLength * 1.25);
  const lift = Math.exp(-distance * distance) * (restY - pivotY + restLength * 1.22);
  const projectedY = smoothMinimum(targetY, restY - lift, 24);

  if (frame.weight === 1) return { x: targetX, y: projectedY };

  // Rotate around the pivot, not through it, especially on the long return
  // from covering the face. Both layouts come to rest below the left paw.
  const restAngle = Math.atan2(restY - pivotY, restX - pivotX);
  const targetAngle = Math.atan2(projectedY - pivotY, targetX - pivotX);
  const turn = (targetAngle - restAngle + Math.PI * 2) % (Math.PI * 2);
  const angle = restAngle + turn * frame.weight;
  const reach = Math.hypot(targetX - pivotX, projectedY - pivotY);
  const radius = restLength + (reach - restLength) * frame.weight;
  // Keep the entire rounded cap inside the artwork while the shaft rises.
  const leftwardReach = smoothMinimum(-Math.cos(angle) * radius, pivotX - 54, 10);
  return { x: pivotX - leftwardReach, y: pivotY + Math.sin(angle) * radius };
}

export function sampleSpriteArc(frame, illustrated) {
  const layout = illustrated ? illustration : front;
  const tip = projectTip(layout, frame);
  const [pivotX, pivotY] = layout.pivot;
  const deltaX = tip.x - pivotX;
  const deltaY = tip.y - pivotY;
  const reach = Math.hypot(deltaX, deltaY);
  // Project the leading joints onto the chord normal. The illustration has
  // more curvature painted into it already, so it needs less additional bend.
  const [base, middle] = frame.points;
  const bow = ((middle[0] - base[0]) * deltaY + (middle[1] - base[1]) * deltaX) / reach;
  const halfAngle = frame.weight * (layout.baseBend + .46 * Math.tanh(2 * bow));
  const length = halfAngle ? reach * halfAngle / Math.sin(halfAngle) : reach;
  return { tip, heading: Math.atan2(deltaY, deltaX), halfAngle, length };
}

function drawSprite(context, artwork, arc) {
  const { body, tail, layout, length } = artwork;
  context.drawImage(body, 0, 0);
  context.translate(...layout.pivot);
  context.rotate(arc.heading - arc.halfAngle);
  context.drawImage(tail, 0, 0, 36, 144, -36, -72, 36, 144);
  // Equal arc-length strips, each tangent at its midpoint. Use the chord
  // length of each strip so their sum lands exactly at the projected tip.
  const strips = 20;
  const halfStep = arc.halfAngle / strips;
  const sliceWidth = length / strips;
  const segmentWidth = arc.length / strips * (halfStep ? Math.sin(halfStep) / halfStep : 1);
  // Cover the wedge between tangents out to the outer edge of the texture.
  const padding = 1 + 72 * Math.abs(Math.tan(halfStep));
  const sourcePadding = padding * sliceWidth / segmentWidth;
  context.rotate(halfStep);
  for (let index = 0; index < strips; index++) {
    context.drawImage(tail, 36 + index * sliceWidth - sourcePadding, 0, sliceWidth + 2 * sourcePadding, 144,
      -padding, -72, segmentWidth + 2 * padding, 144);
    context.translate(segmentWidth, 0);
    context.rotate(2 * halfStep);
  }
  context.rotate(-halfStep);
  context.drawImage(tail, 36 + length, 0, 180 - length, 144, 0, -72, 180 - length, 144);
}

export function createSpriteLayer(stage, image) {
  let artwork;
  let canvas;
  let context;

  function clear() {
    if (!canvas || canvas.hidden) return;
    canvas.hidden = true;
    delete stage.dataset.tailLayout;
  }

  function draw(frame, transform) {
    const illustrated = image.currentSrc.includes('/cakes-art/');
    const layout = illustrated ? illustration : front;
    const arc = sampleSpriteArc(frame, illustrated);
    if (!frame.weight || !image.complete || image.naturalWidth !== 512 || image.naturalHeight !== 512) {
      clear();
      return arc.tip;
    }
    if (artwork?.source !== image.currentSrc) artwork = separateArtwork(image, layout);
    if (!canvas) {
      canvas = createSurface(image, 512, 512);
      canvas.setAttribute('aria-hidden', 'true');
      canvas.className = 'tail-sprite';
      context = canvas.getContext('2d', { willReadFrequently: true });
      stage.appendChild(canvas);
    }
    const density = 512 / image.offsetWidth;
    const width = Math.round(stage.clientWidth * density);
    const height = Math.round(stage.clientHeight * density);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.clearRect(0, 0, width, height);
    context.save();
    context.scale(density, density);
    context.transform(transform.a, transform.b, transform.c, transform.d, transform.e, transform.f);
    drawSprite(context, artwork, arc);
    context.restore();
    if (canvas.hidden || !stage.dataset.tailLayout) {
      canvas.hidden = false;
      stage.dataset.tailLayout = illustrated ? 'illustration' : 'front';
    }
    return arc.tip;
  }

  function hitTest(clientX, clientY) {
    if (!canvas || canvas.hidden) return undefined;
    const bounds = canvas.getBoundingClientRect();
    if (clientX < bounds.left || clientX >= bounds.right || clientY < bounds.top || clientY >= bounds.bottom) return false;
    const column = Math.floor((clientX - bounds.left) * canvas.width / bounds.width);
    const row = Math.floor((clientY - bounds.top) * canvas.height / bounds.height);
    return context.getImageData(column, row, 1, 1).data[3] > 40;
  }

  return { draw, clear, hitTest };
}
