/** Remote access (beta): <name>.homeio.me through the Homeio relay. Boards CRemote_*. */

export type RemoteAccessApp = {
  appId: string;
  name: string;
  iconUrl: string | null;
  /** <app>.<name>.homeio.me */
  host: string;
  enabled: boolean;
  /** "signed-in" asks for the Homeio sign-in before the app; "anyone" leaves it to the app's own. */
  access: "anyone" | "signed-in";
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
  /** The homeio.me account this server is signed in to, null when it is not. */
  account: RemoteAccessAccount | null;
  /** "0.99 € a month for life" while founder seats are left, then "1.99 € a month or 19 € a year"; from the relay (Stripe), so a price change needs no release. */
  price: string;
};

/** Shown when the relay cannot be asked: no figure, because a wrong price is worse than none. */
export const REMOTE_ACCESS_PRICE_FALLBACK = "a paid plan";

/** A homeio.me account, as the relay describes it. Dates are unix ms. */
export type RemoteAccessAccount = {
  email: string;
  status: "trial" | "active" | "expired";
  plan: "monthly" | "yearly" | "founder" | null;
  trialEnds: number;
  accessUntil: number;
  /** After access ends the name stays reserved until then. */
  nameKeptUntil: number;
};

export type RemoteAccessNameCheck = {
  name: string;
  available: boolean;
  /** "taken", "reserved" or what the name breaks. */
  reason: string | null;
};
