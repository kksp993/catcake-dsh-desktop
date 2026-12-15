'use strict';

const { QqDigest } = require('./dsh-qq-digest.cjs');
const { QqChatAccess } = require('./dsh-qq-query.cjs');

// Separate credentials, inboxes and cursors. Only the primary subscription can run unattended.
class QqSubscriptions {
  constructor(options) {
    this.primary = new QqDigest(options);
    this.single = new QqDigest({ ...options, single: true });
    this.chat = new QqChatAccess(options.connectors, [this.primary, this.single]);
  }

  select(slot = 'primary') {
    if (slot === 'primary') return this.primary;
    if (slot === 'single') return this.single;
    throw new Error('无效的简报订阅。');
  }

  status() {
    const primary = this.primary.status();
    const single = this.single.status();
    const preferred = primary.saved || primary.unreadable ? primary : single;
    return { ...preferred, busy: Boolean(this.running), singleReady: Boolean(this.single.state?.digests.length) };
  }

  async perform(method, input = {}) {
    const selected = this.select(input.slot);
    if (['run', 'refreshPool'].includes(method) && this.running && !selected.running) {
      throw new Error('另一个订阅正在读取，请稍后再试。');
    }
    if (method === 'chatAccess') {
      this.chat.setEnabled(input.enabled, input.confirmed === true);
      return this.perform('inbox', { slot: input.slot });
    }
    const result = await selected.perform(method, input);
    if (['enable', 'addGroups', 'removeGroup'].includes(method) && this.chat.grant) this.chat.setEnabled(false);
    if (result.digests) {
      result.chatAccess = this.chat.status();
      if (selected === this.primary) result.singleReports = this.single.state?.digests.length || 0;
    }
    return result;
  }

  disconnect(slot) {
    const selected = this.select(slot);
    if (this.chat.grant) this.chat.setEnabled(false);
    selected.disconnect();
  }

  get running() {
    return this.primary.running || this.single.running;
  }

  tick() {
    if (!this.running) return this.primary.tick();
  }

  cancel() {
    this.primary.cancel();
    this.single.cancel();
  }

  async yieldToForeground() {
    await Promise.all([this.primary.yieldToForeground(), this.single.yieldToForeground()]);
  }
}

module.exports = { QqSubscriptions };
