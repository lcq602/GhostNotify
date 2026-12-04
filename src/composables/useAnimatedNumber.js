import { ref, watch, onBeforeUnmount } from 'vue';

export function useAnimatedNumber(sourceGetter, duration = 480) {
  const display = ref(Number(sourceGetter()) || 0);
  let rafId = null;

  watch(
    sourceGetter,
    (targetRaw) => {
      const target = Number(targetRaw) || 0;
      const start = display.value;
      if (Math.abs(target - start) < 0.05) {
        display.value = target;
        return;
      }

      if (rafId) {
        cancelAnimationFrame(rafId);
      }

      const startTime = performance.now();
      const step = (now) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        display.value = start + (target - start) * eased;
        if (progress < 1) {
          rafId = requestAnimationFrame(step);
        } else {
          display.value = target;
          rafId = null;
        }
      };

      rafId = requestAnimationFrame(step);
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    if (rafId) cancelAnimationFrame(rafId);
  });

  return display;
}
