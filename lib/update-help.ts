/** How to install a new version, for the popup. Pure, for tests. */

export interface UpdateHelp {
  text: string;
  /** Shown as code after the text. */
  command?: string;
}

const TRAY = 'right-click the stikfix icon next to the clock and choose "Update Stikfix". Windows may hide the icon behind the arrow ^.';
const COMMAND = 'npx --yes stikfix@latest init';

/** `installed`: set up by the Windows installer; undefined when the host is too old to say. */
export function updateHelp(installed: boolean | undefined): UpdateHelp {
  if (installed) return { text: `To update, ${TRAY}` };
  if (installed === false) return { text: 'To update, run this in a terminal:', command: COMMAND };
  return { text: `If you used the Windows installer, ${TRAY} Otherwise, run this in a terminal:`, command: COMMAND };
}
