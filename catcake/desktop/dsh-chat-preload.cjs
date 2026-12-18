const { contextBridge, ipcRenderer, webUtils } = require('electron');

const MAX_MEMORY_ATTACHMENT_BYTES = 25 * 1024 * 1024;

contextBridge.exposeInMainWorld('dshChat', {
  snapshot: () => ipcRenderer.invoke('dsh:snapshot'),
  setPetBounds: (bounds) => ipcRenderer.send('dsh:pet-bounds', bounds),
  interactWithPet: () => ipcRenderer.send('dsh:pet-interact'),
  onPetBubble: (callback) => ipcRenderer.on('dsh:pet-bubble', (_event, payload) => callback(payload)),
  send: (payload) => ipcRenderer.invoke('dsh:send', payload),
  pickFiles: () => ipcRenderer.invoke('dsh:pick-files'),
  stageFiles: async (fileList) => {
    const paths = [];
    const buffers = [];
    for (const file of Array.from(fileList || [])) {
      let filePath = '';
      try {
        filePath = webUtils?.getPathForFile ? webUtils.getPathForFile(file) : '';
      } catch {
        filePath = '';
      }
      if (filePath) {
        paths.push(filePath);
      } else {
        if (file.size > MAX_MEMORY_ATTACHMENT_BYTES) {
          throw new Error(`内存附件「${file.name || '文件'}」超过 25 MiB 传输上限，请改用「添加附件」按钮选择磁盘文件。`);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        buffers.push({ name: file.name || '', mimeType: file.type || '', bytes });
      }
    }
    return ipcRenderer.invoke('dsh:stage-files', { paths, buffers });
  },
  removeAttachment: (id) => ipcRenderer.invoke('dsh:remove-attachment', id),
  clearAttachments: () => ipcRenderer.invoke('dsh:clear-attachments'),
  cancel: (archiveKey) => ipcRenderer.invoke('dsh:cancel', archiveKey),
  newConversation: () => ipcRenderer.invoke('dsh:new'),
  setMemoryMode: (archiveKey, mode) => ipcRenderer.invoke('dsh:memory-mode', { archiveKey, mode }),
  manageMemory: (request) => ipcRenderer.invoke('dsh:memory', request),
  selectConversation: (conversationId) => ipcRenderer.invoke('dsh:select-conversation', conversationId),
  forkConversation: (conversationId) => ipcRenderer.invoke('dsh:fork-conversation', conversationId),
  quoteConversation: (conversationId) => ipcRenderer.invoke('dsh:quote-conversation', conversationId),
  inspectConversationDelete: (conversationId) => ipcRenderer.invoke('dsh:inspect-conversation-delete', conversationId),
  deleteConversation: (payload) => ipcRenderer.invoke('dsh:delete-conversation', payload),
  inspectRecall: (payload) => ipcRenderer.invoke('dsh:inspect-recall', payload),
  recallConversation: (payload) => ipcRenderer.invoke('dsh:recall-conversation', payload),
  openConversationFolder: (conversationId) => ipcRenderer.invoke('dsh:open-conversation-folder', conversationId),
  resolveWorkspaceMedia: (payload) => ipcRenderer.invoke('dsh:resolve-workspace-media', payload),
  revealWorkspaceFile: (payload) => ipcRenderer.invoke('dsh:reveal-workspace-file', payload),
  openWorkspaceFile: (payload) => ipcRenderer.invoke('dsh:open-workspace-file', payload),
  scanOrphanWorkspaces: () => ipcRenderer.invoke('dsh:scan-orphan-workspaces'),
  cleanOrphanWorkspaces: (folderNames) => ipcRenderer.invoke('dsh:clean-orphan-workspaces', folderNames),
  openBilibiliCredentials: () => ipcRenderer.invoke('dsh:manage-bilibili-credentials'),
  openToolsManager: (options) => ipcRenderer.invoke('dsh:open-tools', options),
  setMaxSearchQueries: (count) => ipcRenderer.invoke('dsh:set-search-queries', count),
  setLocalConcurrency: (count) => ipcRenderer.invoke('dsh:set-local-concurrency', count),
  setModelIdleUnloadMinutes: (minutes) => ipcRenderer.invoke('dsh:set-model-idle-unload', minutes),
  setCompactionRatio: (ratio) => ipcRenderer.invoke('dsh:set-compaction-ratio', ratio),
  setReasoningConfig: (payload) => ipcRenderer.invoke('dsh:set-reasoning-config', payload),
  answerQuestion: (payload) => ipcRenderer.invoke('dsh:answer-question', payload),
  getSystemPrompt: () => ipcRenderer.invoke('dsh:get-system-prompt'),
  saveSystemPrompt: (payload) => ipcRenderer.invoke('dsh:save-system-prompt', payload),
  resetSystemPrompt: () => ipcRenderer.invoke('dsh:reset-system-prompt'),
  openExternal: (url) => ipcRenderer.invoke('dsh:open-external', url),
  copyText: (text) => ipcRenderer.invoke('dsh:copy-text', String(text ?? '')),
  copyQaImage: (payload) => ipcRenderer.invoke('dsh:copy-qa-image', payload),
  hideChat: () => ipcRenderer.invoke('dsh:hide-chat'),
  minimizeToTray: () => ipcRenderer.invoke('dsh:minimize-to-tray'),
  restartApp: () => ipcRenderer.invoke('dsh:restart-app'),
  quitApp: () => ipcRenderer.invoke('dsh:quit-app'),
  mobileStatus: () => ipcRenderer.invoke('dsh:mobile-status'),
  mobileStart: (options) => ipcRenderer.invoke('dsh:mobile-start', options),
  mobileStop: () => ipcRenderer.invoke('dsh:mobile-stop'),
  mobileSetScope: (scope) => ipcRenderer.invoke('dsh:mobile-set-scope', scope),
  mobileResume: () => ipcRenderer.invoke('dsh:mobile-resume'),
  mobileRefreshQr: () => ipcRenderer.invoke('dsh:mobile-refresh-qr'),
  mobileApprovePair: (requestId) => ipcRenderer.invoke('dsh:mobile-approve-pair', requestId),
  mobileRejectPair: (requestId) => ipcRenderer.invoke('dsh:mobile-reject-pair', requestId),
  mobileRevoke: () => ipcRenderer.invoke('dsh:mobile-revoke'),
  mobileIssueCredential: (payload) => ipcRenderer.invoke('dsh:mobile-issue-credential', payload),
  onState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('dsh:state', listener);
    return () => ipcRenderer.removeListener('dsh:state', listener);
  },
  onLiveAnswer: (callback) => {
    const listener = (_event, answer) => callback(answer);
    ipcRenderer.on('dsh:live-answer', listener);
    return () => ipcRenderer.removeListener('dsh:live-answer', listener);
  },
  onAppearance: (callback) => {
    const listener = (_event, appearance) => callback(appearance);
    ipcRenderer.on('dsh:appearance', listener);
    return () => ipcRenderer.removeListener('dsh:appearance', listener);
  },
  onSystemPromptUpdated: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('dsh:system-prompt-updated', listener);
    return () => ipcRenderer.removeListener('dsh:system-prompt-updated', listener);
  },
  onMobileStatus: (callback) => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('dsh:mobile-status', listener);
    return () => ipcRenderer.removeListener('dsh:mobile-status', listener);
  },
});

// Only compiled into the Windows build. Keep leases, texture IPC and the
// receiver in the isolated world, never in window.dshChat or chat history.
if (typeof CATCAKE_CAST_BUILD !== 'undefined' && CATCAKE_CAST_BUILD) {
  const { createSharedTextureClientExport } = require('dsh-preload');
  const { adaptFrameForwardingBridge } = require('dsh-frame-client/wire.ts');
  const { FrameRx } = require('dsh-frame-client/rx.ts');
  const { frameAttacher } = require('dsh-cast-client/display.ts');
  const { CastFloats } = require('dsh-cast-client/floats.ts');
  const { FloatLayer } = require('dsh-cast-client/FloatLayer.tsx');
  const { zh } = require('dsh-cast-client/locales.ts');
  const { Pointer } = require('dsh-pointer');
  const { ICON_SYMBOLS } = require('@deepseek-ai/dsh-client-ui-primitives/client');
  const { createElement, Fragment, useSyncExternalStore } = require('react');
  const { createRoot } = require('react-dom/client');
  const textures = createSharedTextureClientExport(ipcRenderer);

  window.addEventListener('DOMContentLoaded', () => {
    const container = document.createElement('div');
    container.id = 'catcake-app-cast';
    document.body.append(container);
    // The upstream panel references the two symbols normally supplied by ui-theme.
    const sprite = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    sprite.setAttribute('width', '0');
    sprite.setAttribute('height', '0');
    for (const symbolId of ['dsw-icon-close-outline-regular', 'dsw-icon-loading-outline-regular']) {
      const source = new DOMParser().parseFromString(ICON_SYMBOLS[symbolId], 'image/svg+xml').documentElement;
      const symbol = document.createElementNS(sprite.namespaceURI, 'symbol');
      symbol.id = symbolId;
      symbol.setAttribute('viewBox', source.getAttribute('viewBox'));
      symbol.append(...source.childNodes);
      sprite.append(symbol);
    }
    document.body.append(sprite);
    const root = createRoot(container);
    const panels = new CastFloats(() => ({ top: 0, width: window.innerWidth, height: window.innerHeight }));
    window.addEventListener('resize', () => panels.refresh());
    const bridge = adaptFrameForwardingBridge(textures, {
      viewport: (receiver, viewport) => ipcRenderer.invoke('dsh:cast-viewport', receiver, viewport),
    });
    const attach = frameAttacher({ connect: receiver => new FrameRx(receiver, bridge) }, console.warn);
    ipcRenderer.on('dsh:cast-frame-event', (_event, update) => bridge.apply(update));
    ipcRenderer.on('dsh:cast-windows', (_event, windows) => {
      panels.sync(windows);
      root.render(createElement(FloatLayer, {
        useDocumentPortal: () => Fragment,
        useWindows: select => select(windows),
        useFloats: select => select(useSyncExternalStore(panels.state.subscribe, panels.state.getSnapshot)),
        raise: panels.raise.bind(panels), move: panels.move.bind(panels), resize: panels.resize.bind(panels),
        dismiss: state => ipcRenderer.send('dsh:cast-control', 'dismiss', state.id),
        retry: state => ipcRenderer.send('dsh:cast-control', 'retry', state.id),
        openPermissions: () => ipcRenderer.invoke('dsh:open-tools', { tab: 'computerUse' }),
        reducedMotion: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        renderSlot: (_slot, data, { entryKey }) => entryKey === 'cua-pointer' ? createElement(Pointer, data) : null,
        t: (key, values) => zh[key].replace('{name}', () => values?.name || ''), attach,
      }));
    });
    window.addEventListener('pagehide', () => { root.unmount(); bridge.dispose(); }, { once: true });
  }, { once: true });
}
