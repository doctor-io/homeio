/** Remote access (beta): <name>.homeio.me through the Homeio relay. Boards CRemote_*. */

export type RemoteAccessApp = {
  appId: string;
  name: string;
  iconUrl: string | null;
  /** <app>.<name>.homeio.me */
  host: string;
  enabled: boolean;
};

export type RemoteAccessStatus = {
  enabled: boolean;
  name: string | null;
  /** <name>.homeio.me */
  domain: string | null;
  /** The address answered from outside on the last check. */
  connected: boolean;
  /** Why it did not, in words for the dialog. */
  error: string | null;
  apps: RemoteAccessApp[];
};

export type RemoteAccessNameCheck = {
  name: string;
  available: boolean;
  /** "taken", "reserved" or what the name breaks. */
  reason: string | null;
};
