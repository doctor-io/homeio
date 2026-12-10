/**
 * Which windows are open, in what stacking order, and which are minimized or
 * on their way out. Pure, so the shell, the taskbar and the launcher all agree
 * on one state and the rules can be tested without a DOM.
 *
 * `order` is back to front: the last id is the top window. Focus is always the
 * top visible window, so there is no separate focus field to fall out of sync.
 */
export type WindowManagerState<Id extends string = string> = {
  order: Id[];
  minimized: Id[];
  closing: Id[];
};

export type WindowManagerAction<Id extends string = string> =
  | { type: "open"; id: Id }
  | { type: "focus"; id: Id }
  | { type: "minimize"; id: Id }
  | { type: "close"; id: Id }
  | { type: "closed"; id: Id }
  | { type: "toggle-show-desktop" }
  /** A taskbar click: open, raise, or minimize when it is already on top. */
  | { type: "taskbar"; id: Id };

export const EMPTY_WINDOWS: WindowManagerState<never> = { order: [], minimized: [], closing: [] };

const without = <T>(list: T[], id: T) => list.filter((entry) => entry !== id);

function raise<Id extends string>(state: WindowManagerState<Id>, id: Id): WindowManagerState<Id> {
  return {
    order: [...without(state.order, id), id],
    minimized: without(state.minimized, id),
    closing: without(state.closing, id),
  };
}

export function topWindow<Id extends string>(state: WindowManagerState<Id>): Id | null {
  for (let index = state.order.length - 1; index >= 0; index -= 1) {
    const id = state.order[index];
    if (!state.minimized.includes(id) && !state.closing.includes(id)) return id;
  }
  return null;
}

export function isOpen<Id extends string>(state: WindowManagerState<Id>, id: Id) {
  return state.order.includes(id) && !state.closing.includes(id);
}

export function windowManagerReducer<Id extends string>(
  state: WindowManagerState<Id>,
  action: WindowManagerAction<Id>,
): WindowManagerState<Id> {
  switch (action.type) {
    case "open":
    case "focus":
      if (action.type === "focus" && !state.order.includes(action.id)) return state;
      if (topWindow(state) === action.id) return state;
      return raise(state, action.id);

    case "minimize":
      if (!state.order.includes(action.id) || state.minimized.includes(action.id)) return state;
      return { ...state, minimized: [...state.minimized, action.id] };

    case "close":
      if (!state.order.includes(action.id) || state.closing.includes(action.id)) return state;
      return { ...state, closing: [...state.closing, action.id] };

    case "closed":
      return {
        order: without(state.order, action.id),
        minimized: without(state.minimized, action.id),
        closing: without(state.closing, action.id),
      };

    case "toggle-show-desktop": {
      const visible = state.order.filter(
        (id) => !state.minimized.includes(id) && !state.closing.includes(id),
      );
      // Everything already out of the way: bring it all back.
      if (visible.length === 0) return { ...state, minimized: [] };
      return { ...state, minimized: [...state.minimized, ...visible] };
    }

    case "taskbar":
      if (topWindow(state) === action.id) {
        return windowManagerReducer(state, { type: "minimize", id: action.id });
      }
      return raise(state, action.id);
  }
}
