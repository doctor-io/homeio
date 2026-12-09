/**
 * A desktop tile that opens a link, or a port on this server, with no
 * container behind it. Exactly one of url and port is set.
 */
export type DesktopShortcut = {
  id: string;
  name: string;
  /** A full http(s) URL, for anything on the network or the internet. */
  url: string | null;
  /** A port on the host Homeio is opened from, for a service without a container. */
  port: number | null;
  iconUrl: string | null;
  createdAt: string;
};

export type DesktopShortcutInput = {
  name: string;
  url?: string | null;
  port?: number | null;
  iconUrl?: string | null;
};
