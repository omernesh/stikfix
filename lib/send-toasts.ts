/**
 * Which errors a new note takes off the page. All messages lie on the same spot, so an old one
 * left behind would look like the result of the new note. Pure apart from the given root.
 */

export type ShowToast = (msg: string, isError: boolean, details?: string) => void;

/** `failed`: a note was not saved. `saved`: it was, with a warning (git sync is failing). */
type Kind = 'failed' | 'saved';

function clear(root: ParentNode, kind: Kind): void {
  root.querySelectorAll(`[data-send="${kind}"]`).forEach((toast) => toast.remove());
}

function marked(show: ShowToast, root: ParentNode, kind: Kind): ShowToast {
  return (msg, isError, details) => {
    show(msg, isError, details);
    if (isError) [...root.querySelectorAll<HTMLElement>('.sfx-toast-error')].at(-1)!.dataset.send = kind;
  };
}

/** Call when a note is sent. Errors that have nothing to do with sending stay. */
export function sendToasts(show: ShowToast, root: ParentNode): { failed: ShowToast; saved: ShowToast } {
  clear(root, 'failed'); // a new try
  const saved = marked(show, root, 'saved');
  return {
    failed: marked(show, root, 'failed'),
    saved: (msg, isError, details) => {
      clear(root, 'saved'); // every answer says how git sync is now
      saved(msg, isError, details);
    },
  };
}
