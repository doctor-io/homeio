import path from "node:path";
import { stat } from "node:fs/promises";
import { cookies } from "next/headers";
import { HomeioIcon } from "@/components/icons/homeio-icon";
import {
  findOpenShareLink,
  isShareLinkUnlocked,
  resolveSharedFile,
  shareUnlockCookieName,
  sharedFileKind,
} from "@/lib/server/modules/files/share-links";
import { formatFileSize } from "@/modules/files/components/file-manager-presenters";

export const dynamic = "force-dynamic";

// What someone without a Homeio account sees when they open a share link: the
// file, a download button when the owner allows it, or a password first.

const BUTTON = "flex h-11 items-center justify-center rounded-full bg-accent-fill px-5 text-[15px] font-extrabold text-white hover:brightness-110";

function Card({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg p-4 font-sans text-fg">
      <section className="flex w-full max-w-[640px] flex-col gap-4 rounded-[28px] bg-surface p-6 shadow-[var(--shadow-window)]">
        {children}
        <span className="flex items-center gap-2 self-center text-xs font-semibold text-fg-3">
          <HomeioIcon name="homeio-box" size={18} /> Shared from a Homeio server
        </span>
      </section>
    </main>
  );
}

function Gone() {
  return (
    <Card>
      <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">This link has stopped working</h1>
      <p className="text-[15px] font-medium text-fg-2">It may have expired, or the person who shared it stopped sharing. Ask them for a new one.</p>
    </Card>
  );
}

export default async function SharePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { token } = await params;
  const { error } = await searchParams;
  const link = await findOpenShareLink(token);
  if (!link) return <Gone />;

  const file = await resolveSharedFile(link).catch(() => null);
  if (!file) return <Gone />;
  const name = path.basename(file.path);

  const unlocked = isShareLinkUnlocked(link, (await cookies()).get(shareUnlockCookieName(token))?.value);
  if (!unlocked) {
    return (
      <Card>
        <h1 className="text-[28px] leading-tight font-extrabold tracking-[-0.02em]">“{name}” is protected</h1>
        <p className="text-[15px] font-medium text-fg-2">Type the password you were given to open it.</p>
        <form method="post" action={`/api/public/share/${token}/unlock`} className="flex gap-2.5">
          <input
            type="password"
            name="password"
            required
            autoFocus
            aria-label="Password"
            placeholder="Password"
            className="h-11 min-w-0 flex-1 rounded-[14px] border border-line bg-bg px-3.5 text-[15px] font-semibold outline-none focus:ring-[3px] focus:ring-ring/40"
          />
          <button type="submit" className={BUTTON}>Open</button>
        </form>
        {error ? (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-sm font-semibold text-danger-ink">
            {error === "wait" ? "Too many tries. Wait a few minutes, then try again." : "That password isn’t right."}
          </p>
        ) : null}
      </Card>
    );
  }

  const { size } = await stat(file.absolutePath);
  const kind = sharedFileKind(name);
  const content = `/api/public/share/${token}`;

  return (
    <Card>
      <div className="flex flex-col gap-0.5">
        <h1 className="truncate text-[28px] leading-tight font-extrabold tracking-[-0.02em]">{name}</h1>
        <span className="text-sm font-semibold text-fg-2">
          {formatFileSize(size)}
          {link.expiresAt ? ` · link works until ${link.expiresAt.toLocaleDateString("en", { day: "numeric", month: "long" })}` : ""}
        </span>
      </div>
      {kind.inline === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element -- streamed from this server, not optimisable
        <img src={content} alt={name} className="max-h-[70dvh] w-full rounded-[20px] bg-surface-2 object-contain" />
      ) : kind.inline === "video" ? (
        <video src={content} controls className="max-h-[70dvh] w-full rounded-[20px] bg-black" />
      ) : kind.inline === "audio" ? (
        <audio src={content} controls className="w-full" />
      ) : null}
      {link.allowDownload ? (
        <a href={`${content}?download=1`} className={BUTTON}>Download</a>
      ) : kind.inline ? null : (
        <p className="text-[15px] font-medium text-fg-2">The person who shared this file turned downloads off.</p>
      )}
    </Card>
  );
}
