// Minimal stand-in for playwright-core used by tests/sit-guard.test.mjs.
// It records the handlers sit-guard registers so tests can drive the real guard logic without a browser.
export const state = { route: null, ws: null, events: {}, launched: null };

const context = {
  routeWebSocket: async (_pattern, handler) => { state.ws = handler; },
  route: async (_pattern, handler) => { state.route = handler; },
  addInitScript: async () => {},
  on: (event, handler) => { state.events[event] = handler; },
  newPage: async () => ({ on: () => {} }),
};

export const chromium = {
  launch: async (options) => {
    state.launched = options;
    return { newContext: async () => context, close: async () => {} };
  },
};
