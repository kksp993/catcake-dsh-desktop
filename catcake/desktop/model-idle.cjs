'use strict';

const DEFAULT_IDLE_MINUTES = 10;
const IDLE_MINUTES = [3, 5, 10, 15, 20, 30, 0]; // Zero disables automatic unloading.

function normalizeModelIdleUnloadMinutes(value) {
  return IDLE_MINUTES.find(minutes => value === minutes || value === String(minutes)) ?? DEFAULT_IDLE_MINUTES;
}

module.exports = { normalizeModelIdleUnloadMinutes };
