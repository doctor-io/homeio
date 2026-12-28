"use client";

import { HomeioIcon } from "@/components/icons/homeio-icon";
import type { HomeioIconName } from "@/components/icons/icon-assets";
import { ACCOUNT_PAGE, REMOTE_ACCESS_PRICE_FALLBACK, type RemoteAccessAccount, type RemoteAccessStatus } from "@/lib/shared/contracts/remote-access";
import { cn } from "@/lib/utils";
import { Card, Chip, PRIMARY_BUTTON, Row, RowButton, RowValue, type Tone } from "@/modules/settings/components/settings-parts";
import { useRemoteAccess } from "@/modules/settings/hooks/useRemoteAccess";

const DAY = 86_400_000;
const PLAN_NAMES = { monthly: "Monthly", yearly: "Yearly", founder: "Founder" } as const;
/** With the year when asked, or when the day alone would read as the one a few days away. */
const day = (ms: number, year = ms - Date.now() > 300 * DAY) =>
  new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) });

const daysLeft = (account: RemoteAccessAccount) => Math.max(0, Math.ceil((account.accessUntil - Date.now()) / DAY));

/** "Founder · renews on 10 February 2027". */
const planSummary = ({ plan, accessUntil }: RemoteAccessAccount) => `${plan ? `${PLAN_NAMES[plan]} · ` : ""}renews on ${day(accessUntil, true)}`;

/** Only what works today: this list is a promise to people who pay. */
const PERKS: { icon: HomeioIconName; title: string; sub: string }[] = [
  { icon: "language", title: "Your own address", sub: "yourname.homeio.me, no port to open on your router" },
  { icon: "backup-code", title: "Private", sub: "Encrypted up to your server, we can’t read it" },
  { icon: "apps", title: "Only the apps you pick", sub: "Behind your Homeio sign-in if you want" },
  { icon: "mail", title: "An email if it goes offline", sub: "Sent after one hour without a connection" },
];

type Offer = { chip?: { text: string; tone: Tone }; title: string; text: string; button: string; toPlans: boolean; price: string | null };

/** What to offer, or null: the plan is paid, or the name was claimed in the beta, before accounts. */
function offerFor({ account, enabled, domain, price }: RemoteAccessStatus): Offer | null {
  const known = price === REMOTE_ACCESS_PRICE_FALLBACK ? null : price;
  if (!account) {
    if (enabled) return null;
    return {
      title: "Open your server from anywhere",
      text: "At home, at work or on your phone. Free for 30 days, no card needed.",
      button: "Start free trial",
      toPlans: false,
      price: `Then ${price}`,
    };
  }
  if (account.status === "active") return null;
  if (account.status === "trial") {
    const days = daysLeft(account);
    return {
      chip: { text: "Free trial", tone: "info" },
      title: `${days} ${days === 1 ? "day" : "days"} left`,
      text: enabled
        ? `After ${day(account.accessUntil)}, your server only opens at home. Subscribe now and you keep the days left.`
        : "Your account is ready. Choose your address to open your server from anywhere.",
      button: enabled ? "Choose a plan" : "Choose your address",
      toPlans: enabled,
      price: known,
    };
  }
  const what = account.plan ? "Premium" : "Trial";
  return {
    chip: { text: `${what} ended`, tone: "warn" },
    title: "Remote access is paused",
    text: domain
      ? `${domain} is kept for you until ${day(account.nameKeptUntil)}. It works again as soon as you subscribe.`
      : `${what} ended on ${day(account.accessUntil)}. Subscribe to open your server from anywhere again.`,
    button: "Choose a plan",
    toPlans: true,
    price: known,
  };
}

/** Top of General until the plan is paid. Boards CSet_meNone / meTrial / mePaused. */
export function HomeioMeOffer({ onStart }: { onStart: () => void }) {
  const remote = useRemoteAccess().data;
  const offer = remote ? offerFor(remote) : null;
  if (!remote || !offer) return null;
  const button = cn(PRIMARY_BUTTON, "px-5 text-[15px]");
  return (
    <section
      aria-label={offer.title}
      className="flex min-w-0 flex-wrap items-center gap-x-7 gap-y-4 rounded-[22px] bg-surface px-[18px] py-[18px] pl-[22px] shadow-[var(--shadow-hairline)] @4xl/settings:col-span-2"
    >
      <div className="flex min-w-0 basis-[380px] flex-col items-start gap-2">
        {offer.chip ? (
          <span className="flex max-w-full min-w-0 items-center gap-2.5">
            <Chip tone={offer.chip.tone}>{offer.chip.text}</Chip>
            <span className="truncate text-[13px] font-semibold text-fg-2">{remote.account?.email}</span>
          </span>
        ) : null}
        <h2 className="text-[22px] leading-tight font-extrabold tracking-[-0.02em]">{offer.title}</h2>
        <p className="text-sm font-medium text-fg-2">{offer.text}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-2">
          {offer.toPlans ? (
            <a href={ACCOUNT_PAGE} target="_blank" rel="noreferrer" className={cn(button, "inline-flex items-center")}>
              {offer.button}
            </a>
          ) : (
            <button type="button" onClick={onStart} className={button}>
              {offer.button}
            </button>
          )}
          {offer.price ? <span className="text-[13.5px] font-bold">{offer.price}</span> : null}
        </div>
      </div>
      {/* Two columns at most, one when a tile would get under 210px. */}
      <ul className="grid min-w-[min(100%,440px)] flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,max(210px,calc(50%-5px))),1fr))] gap-2.5">
        {PERKS.map((perk) => (
          <li key={perk.title} className="flex min-h-20 items-center gap-3 rounded-[18px] bg-bg px-3 py-2.5">
            <HomeioIcon name={perk.icon} size={40} />
            <span className="flex min-w-0 flex-col gap-px">
              <span className="text-[14.5px] font-extrabold">{perk.title}</span>
              <span className="text-[12.5px] leading-[1.35] font-semibold text-fg-2">{perk.sub}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Bottom of General once the plan is paid. Board CSet_mePaid. */
export function HomeioMeAccount() {
  const remote = useRemoteAccess().data;
  if (remote?.account?.status !== "active") return null;
  const plan = planSummary(remote.account);
  return (
    <Card title="homeio.me">
      <Row icon="mail" label="Account" hint="Signed in with a code sent by email">
        <RowValue>{remote.account.email}</RowValue>
      </Row>
      <Row icon="cloud-on-demand" label="Plan" hint={plan}>
        <Chip tone="ok">Premium</Chip>
      </Row>
      <Row icon="backup-code" label="Billing" hint="Invoices, card and plan on homeio.me">
        <RowButton href={ACCOUNT_PAGE}>Manage</RowButton>
      </Row>
    </Card>
  );
}
