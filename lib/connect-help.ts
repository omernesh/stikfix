/**
 * What the popup says when no project could be connected: what is wrong, and the one next
 * step. Pure, for tests.
 */

/** What a refresh found out about the running hosts. */
export interface ConnectState {
  /** Names of the projects whose host is running and paired. */
  connected: string[];
  /** The first running host that could not be paired. */
  failed?: { name: string; error: string };
}

export interface ConnectHelp {
  message: string;
  /** A command the user can run; shown as code after the message. */
  command?: string;
  button: string;
  /** The original error, for the details. */
  detail?: string;
}

const SETUP = {
  message: 'stikfix is not set up for this browser. Run the Windows installer again, or this command, then try again:',
  command: 'npx --yes stikfix@latest init',
};

/** Help for an error from the browser's native messaging or from our native host. */
function explain(error: string): Pick<ConnectHelp, 'message' | 'command'> {
  // Chrome and Edge, then Firefox; the last one is our own native host without a config.
  if (/messaging host not found|No such native application|Config not found/i.test(error)) return SETUP;
  if (/host is forbidden/i.test(error)) {
    return { ...SETUP, message: 'stikfix was set up for another version of this extension. Run the Windows installer again, or this command, then try again:' };
  }
  if (/host has exited|communicating with the native/i.test(error)) {
    return { ...SETUP, message: "stikfix's pairing helper stopped unexpectedly. If trying again doesn't help, run the Windows installer again, or:" };
  }
  return { message: error };
}

/** Null when there is nothing to say: a host is paired, or stopped projects can be clicked. */
export function connectHelp(state: ConnectState, knownProjects: number): ConnectHelp | null {
  if (state.failed) {
    const { name, error } = state.failed;
    const help = explain(error);
    return { ...help, message: `"${name}" is running, but could not be paired. ${help.message}`, button: 'Try again', detail: error };
  }
  if (state.connected.length > 0 || knownProjects > 0) return null;
  return {
    message: 'The stikfix host is not running. This small program on your computer saves your notes as files.',
    button: 'Start host',
  };
}

/** After "Start host" failed. */
export function startFailedHelp(error: string): ConnectHelp {
  return { ...explain(error), button: 'Try again', detail: error };
}
