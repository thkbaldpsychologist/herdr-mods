// State the worker and the open dialog share: both are copies of this mod in the same runtime.
// Only plain data here; what other mods need goes through shared("approvals.pending").
export const store = {
  items: new Map(),        // id -> pending item
  opinions: new Map(),     // assessment key -> { claude, codex } (each { result | error, model, ms } or "running")
  machines: {},            // name -> hc machine ls row
  actions: [],             // clicks for the worker to carry out
  beat: 0,                 // when the worker last ran
  owner: null,             // the Worker that runs now
  open: 0,                 // dialogs showing
  relay: [],               // last relayed messages, for the dialog's footer
  waiters: [],
};

// Resolves the next time anything above changes; each copy then redraws itself.
export const changed = () => new Promise(resolve => store.waiters.push(resolve));
export function bump() {
  const waiting = store.waiters;
  store.waiters = [];
  for (const resolve of waiting) resolve();
}

export function ask(action) { store.actions.push(action); }
