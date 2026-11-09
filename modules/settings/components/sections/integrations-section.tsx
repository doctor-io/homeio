"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { queryKeys } from "@/lib/shared/query-keys";
import { useTailscaleStatus, useTunnelState } from "@/modules/system/hooks/useQuickStatus";
import { Card, CardGrid, Gallery, GalleryItem, Hero, type HeroChip } from "@/modules/settings/components/settings-parts";
import {
  CloudflareTunnelConfig,
  fetchGoogleOAuthConfig,
  GoogleDriveConfig,
  TailscaleConfig,
} from "@/modules/settings/components/sections/integration-forms";
import { AiAssistantsDialog, useMcpOverview } from "@/modules/settings/components/sections/ai-assistants-dialog";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { EmailDialog, useEmail } from "@/modules/settings/components/sections/email-dialog";
import { WebhooksDialog, useWebhooks } from "@/modules/settings/components/sections/webhooks-dialog";

type Service = "tailscale" | "tunnel" | "drive";

const DIALOGS: Record<Service, { title: string; description: string; body: () => ReactNode }> = {
  tailscale: {
    title: "Tailscale",
    description: "Private access to this server from your own devices, wherever they are.",
    body: () => <TailscaleConfig />,
  },
  tunnel: {
    title: "Cloudflare Tunnel",
    description: "Public addresses for the apps you choose, without opening a port on the router.",
    body: () => <CloudflareTunnelConfig />,
  },
  drive: {
    title: "Google Drive",
    description: "Browse and copy your Drive files from inside Files.",
    body: () => <GoogleDriveConfig />,
  },
};

export function IntegrationsSection() {
  const tailscale = useTailscaleStatus();
  const tunnel = useTunnelState();
  const drive = useQuery({ queryKey: queryKeys.googleOAuthConfig, queryFn: fetchGoogleOAuthConfig });
  const [open, setOpen] = useState<Service | null>(null);
  const mcp = useMcpOverview();
  const [aiOpen, setAiOpen] = useState(false);
  const [webhooksOpen, setWebhooksOpen] = useState(false);
  const webhookCount = useWebhooks().data?.length ?? 0;
  const email = useEmail().data ?? null;
  const emailOn = Boolean(email?.host);
  const [emailOpen, setEmailOpen] = useState(false);
  const aiCount = mcp.data?.keys.length ?? 0;
  const aiOn = aiCount > 0 && mcp.data?.enabled !== false;

  const tailscaleOn = Boolean(tailscale.data?.connected);
  const tunnelOn = tunnel.enabled && tunnel.running;
  const driveOn = Boolean(drive.data?.clientId && drive.data?.hasSecret);
  const connected = [tailscaleOn && "Tailscale", tunnelOn && "Cloudflare Tunnel", aiOn && "AI assistants", driveOn && "Google Drive", webhookCount > 0 && "Webhooks", emailOn && "Email"].filter(Boolean) as string[];

  return (
    <>
      <Hero
        label="Integrations"
        icon="integrations"
        title={`${connected.length} connected`}
        sub="Services Homeio works with. Each one can be removed in one click."
        chips={connected.map((name): HeroChip => ({ text: name, tone: "ok" }))}
      />
      <CardGrid>
        <Card title="Services" wide>
          <Gallery cols={3}>
            <GalleryItem
              icon="tailscale"
              title="Tailscale"
              sub="Private access from your devices"
              chip={tailscaleOn ? "Connected" : tailscale.data?.installed ? "Needs sign-in" : "Not set up"}
              tone={tailscaleOn ? "ok" : tailscale.data?.installed ? "warn" : "off"}
              action={{ label: tailscaleOn ? "Manage" : "Set up", onClick: () => setOpen("tailscale") }}
            />
            <GalleryItem
              icon="public-access"
              title="Cloudflare Tunnel"
              sub="Public addresses for chosen apps"
              chip={tunnelOn ? "Connected" : tunnel.enabled ? "Stopped" : "Not set up"}
              tone={tunnelOn ? "ok" : tunnel.enabled ? "warn" : "off"}
              action={{ label: tunnel.enabled ? "Manage" : "Set up", onClick: () => setOpen("tunnel") }}
            />
            <GalleryItem
              icon="category-ai"
              title="AI assistants"
              sub={aiCount > 0 ? `${aiCount} ${aiCount === 1 ? "assistant can" : "assistants can"} read this server` : "Let Claude or another assistant read this server"}
              chip={aiOn ? "Connected" : aiCount > 0 ? "Turned off" : "Not set up"}
              tone={aiOn ? "ok" : aiCount > 0 ? "warn" : "off"}
              action={{ label: aiCount > 0 ? "Manage" : "Connect", onClick: () => setAiOpen(true) }}
            />
            <GalleryItem
              icon="google-drive"
              title="Google Drive"
              sub="Browse Drive inside Files"
              chip={driveOn ? "Connected" : "Not set up"}
              tone={driveOn ? "ok" : "off"}
              action={{ label: driveOn ? "Manage" : "Connect", onClick: () => setOpen("drive") }}
            />
            <GalleryItem
              icon="mail"
              title="Email"
              sub={emailOn ? `${email?.host} · alerts to ${email?.from.replace(/^.*<|>$/g, "")}` : "Alerts and invitations by SMTP"}
              chip={emailOn ? "Set up" : "Not set up"}
              tone={emailOn ? "ok" : "off"}
              action={{ label: emailOn ? "Settings" : "Set up", onClick: () => setEmailOpen(true), disabled: !email }}
            />
            <GalleryItem
              icon="webhook"
              title="Webhooks"
              sub={webhookCount ? `${webhookCount} ${webhookCount === 1 ? "address is" : "addresses are"} called` : "Call a URL when something happens"}
              chip={webhookCount ? "On" : "Not set up"}
              tone={webhookCount ? "ok" : "off"}
              action={{ label: webhookCount ? "Manage" : "Add", onClick: () => setWebhooksOpen(true) }}
            />
            <GalleryItem icon="category-home" title="Home Assistant" sub="Server sensors as entities" chip="Roadmap" tone="info" />
          </Gallery>
        </Card>
      </CardGrid>
      <Dialog open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        {open ? (
          <DialogContent className="@container/form max-h-[86vh] overflow-y-auto sm:max-w-[640px]">
            <DialogHeader className="pr-10">
              <DialogTitle>{DIALOGS[open].title}</DialogTitle>
              <DialogDescription>{DIALOGS[open].description}</DialogDescription>
            </DialogHeader>
            {DIALOGS[open].body()}
          </DialogContent>
        ) : null}
      </Dialog>
      {emailOpen && email ? <EmailDialog saved={email} onOpenChange={setEmailOpen} /> : null}
      {webhooksOpen ? <WebhooksDialog onOpenChange={setWebhooksOpen} /> : null}
      <AiAssistantsDialog open={aiOpen} startOn={aiCount > 0 ? "manage" : "connect"} onOpenChange={setAiOpen} />
    </>
  );
}
