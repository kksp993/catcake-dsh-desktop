import { createMotionEffects } from './motion-effects.js';
import { createSpriteLayer } from './motion-sprite.js';
import { sampleTail } from './motion-tail.js';

// Map the WebP, its moving tip and the comic accents through the same sampled
// CSS transform. The parent app applies desktop zoom or sidebar fitting once.
function getImageTransform(image) {
  const style = getComputedStyle(image);
  const matrix = new DOMMatrix(style.transform === 'none' ? undefined : style.transform);
  const size = image.offsetWidth;
  const floatOffset = parseFloat(style.translate.split(' ')[1]) || 0;
  return new DOMMatrix().translate(image.offsetLeft + size / 2, image.offsetTop + size / 2 + floatOffset)
    .multiply(matrix).scale(size / 512).translate(-256, -256);
}

export function createCssPlayer({ stage, image }) {
  let current = null;
  let disposed = false;
  const effects = createMotionEffects(stage);
  const sprite = createSpriteLayer(stage, image);

  function settle(playId, status, reason) {
    if (!current || current.playId !== playId) return false;
    const { className, finish, frameId } = current;
    current = null;
    if (frameId != null) cancelAnimationFrame(frameId);
    sprite.clear();
    effects.clear();
    stage.classList.remove(className);
    finish({ playId, status, reason });
    return true;
  }

  function start({ css, tail, pointer }, playId) {
    if (disposed || current) throw new Error('CSS player unavailable');
    const { className, animationName } = css;
    // Flush the old class first: a second preview of the same action needs a new CSSAnimation.
    image.getAnimations();
    stage.classList.add(className);
    const animation = image.getAnimations().find(item => item.animationName === animationName);
    if (!animation) {
      stage.classList.remove(className);
      throw new Error(`Missing animation: ${animationName}`);
    }
    return new Promise(finish => {
      current = { playId, className, finish };
      if (tail) {
        const draw = () => {
          if (current?.playId !== playId) return;
          const { progress } = animation.effect.getComputedTiming();
          if (progress != null && image.offsetWidth) {
            const frame = sampleTail(tail, progress, pointer);
            const transform = getImageTransform(image);
            const tip = sprite.draw(frame, transform);
            const head = { x: 276, y: image.currentSrc.includes('/cakes-art/') ? 72 : 123 };
            effects.draw(frame, transform.transformPoint(tip), transform.transformPoint(head));
          }
          current.frameId = requestAnimationFrame(draw);
        };
        current.frameId = requestAnimationFrame(draw);
      }
      animation.finished.then(() => settle(playId, 'completed'), () => settle(playId, 'cancelled', 'css-cancelled'));
    });
  }

  return {
    capabilities: () => ({ backend: '2d', ready: !disposed, generation: 0, clipKeys: [] }), start,
    hitTest: sprite.hitTest,
    cancel: (playId, reason) => settle(playId, 'cancelled', reason),
    dispose() { disposed = true; if (current) settle(current.playId, 'cancelled', 'disposed'); },
  };
}
