(() => {
  const bubble = document.getElementById('bubble');
  let bubbleTimer;
  let completedTasksInBubble = 0;
  let previousPhase;
  let preferences = {};
  const phrases = {
    idle: '\u53cc\u51fb\u6211\uff0c\u6253\u5f00 DSH \u804a\u5929~',
    starting: '\u6536\u5230\u5566\uff0c\u6b63\u5728\u8fde\u63a5\u672c\u5730 Qwen4',
    thinking: '\u6b63\u5728\u601d\u8003\uff0c\u7a0d\u7b49\u4e00\u4e0b~',
    tool: '\u6b63\u5728\u4f7f\u7528\u5de5\u5177\u5e2e\u4f60\u529e\u4e8b',
    completed: '\u4efb\u52a1\u505a\u5b8c\u5566\uff0c\u55b5\uff5e',
    error: '\u9047\u5230\u95ee\u9898\u5566\uff0c\u53cc\u51fb\u67e5\u770b\u539f\u56e0',
    stopping: '\u6b63\u5728\u505c\u6b62\u4efb\u52a1...',
    cancelled: '\u5df2\u505c\u6b62\uff0c\u5df2\u6267\u884c\u7684\u64cd\u4f5c\u4e0d\u4f1a\u64a4\u9500',
  };
  const clearBubble = () => {
    clearTimeout(bubbleTimer);
    completedTasksInBubble = 0;
    bubble.classList.remove('show');
  };
  window.showPetBubble = (text, duration = 5000, completedTasks = 0) => {
    if (preferences.showBubble === false) return;
    completedTasksInBubble = completedTasks;
    bubble.textContent = text;
    bubble.classList.add('show');
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(clearBubble, duration);
    window.api.showBubble?.(text, duration);
  };
  const applyPreferences = (configuration) => {
    preferences = configuration;
    if (preferences.showBubble === false || (preferences.dnd && completedTasksInBubble)) {
      clearBubble();
      window.api.hideBubble?.();
    }
  };
  window.api.getConfig().then(applyPreferences);
  window.api.onPrefsChanged(applyPreferences);
  window.api.onConfigChanged(() => window.api.getConfig().then(applyPreferences));
  const updateState = (state) => {
    document.documentElement.dataset.dshPhase = state.phase;
    if (state.phase === previousPhase) return;
    previousPhase = state.phase;
    // Only a finished run, not a snapshot or history change, announces success.
    if (preferences.dnd || state.phase === 'completed') return;
    if (completedTasksInBubble && ['idle', 'thinking', 'tool'].includes(state.phase)) return;
    window.showPetBubble(phrases[state.phase] || state.phase, ['thinking', 'tool'].includes(state.phase) ? 15000 : 6000);
    if (['starting', 'tool'].includes(state.phase)) {
      window.cakeAction?.();
      window.cakeGlow?.(1800);
    }
  };
  window.api.onDshTaskCompleted((durationMs) => {
    if (preferences.dnd || preferences.showBubble === false) return;
    const count = completedTasksInBubble + 1;
    const text = count === 1 ? phrases.completed : `${count} \u4e2a${phrases.completed}`;
    window.showPetBubble(text, durationMs, count);
    if (count === 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      window.cakeAction?.('hop');
    }
  });
  window.api.onDshPetState(updateState);
  window.api.getDshPetState().then(updateState);
})();
