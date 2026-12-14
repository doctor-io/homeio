/** Settings asks the shell, which owns the lock state, to lock the screen or sign out. */
export const SESSION_ACTION_EVENT = "homeio:session-action";

export type SessionAction = "lock" | "sign-out";

export function requestSessionAction(action: SessionAction) {
  window.dispatchEvent(new CustomEvent<SessionAction>(SESSION_ACTION_EVENT, { detail: action }));
}
