const { contextBridge, ipcRenderer, webUtils } = require('electron');

const MAX_MEMORY_ATTACHMENT_BYTES = 25 * 1024 * 1024;

contextBridge.exposeInMainWorld('dshChat', {
  snapshot: () => ipcRenderer.invoke('dsh:snapshot'),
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
  quoteConversation: (conversationId) => ipcRenderer.invoke('dsh:quote-conversation', conversationId),
  inspectConversationDelete: (conversationId) => ipcRenderer.invoke('dsh:inspect-conversation-delete', conversationId),
  deleteConversation: (payload) => ipcRenderer.invoke('dsh:delete-conversation', payload),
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
