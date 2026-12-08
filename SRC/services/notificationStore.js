/** Shared list of the signed-in person's notifications (filled by NotificationCenter). */
let state = { items: [], unread: 0, loaded: false };
const listeners = new Set();

export function getNotificationState() {
  return state;
}

export function setNotificationState(next) {
  state = { ...state, ...next };
  listeners.forEach((fn) => {
    try {
      fn(state);
    } catch {
      /* ignore */
    }
  });
}

export function subscribeNotifications(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Marks items read locally (the server is told separately). */
export function markLocalRead(ids) {
  const set = new Set(ids);
  const t = new Date().toISOString();
  const items = state.items.map((i) => (set.has(i.id) && !i.readAt ? { ...i, readAt: t } : i));
  setNotificationState({ items, unread: items.filter((i) => !i.readAt).length });
}

/** Ask the open app to check for new notifications now. */
export function requestNotificationCheck() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('eh-notifications-check'));
}
