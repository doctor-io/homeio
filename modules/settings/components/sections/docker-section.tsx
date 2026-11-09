"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Card, CardGrid, Hero, Notice, Row, RowValue, Tile, Tiles, errorText } from "@/modules/settings/components/settings-parts";
import type { SettingsBackend } from "@/modules/settings/components/settings-model";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

type Prune = "images" | "volumes" | "cache";

async function clearBuildCache() {
  const response = await fetch("/api/v1/docker/prune/build-cache", { method: "POST" });
  if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { error?: string }).error ?? "Docker couldn’t clear the build cache.");
}

export function DockerSection({ backend }: { backend: SettingsBackend }) {
  const docker = backend.docker;
  const [confirm, setConfirm] = useState<Prune | null>(null);
  const buildCache = useMutation({ mutationFn: clearBuildCache });
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answering = !docker.unavailable && docker.engineVersion !== "--";

  async function prune(kind: Prune) {
    setError(null);
    setDone(null);
    try {
      if (kind === "images") await backend.actions.pruneDockerImages();
      else if (kind === "volumes") await backend.actions.pruneDockerVolumes();
      else await buildCache.mutateAsync();
      setDone(kind === "images" ? "Unused images removed." : kind === "volumes" ? "Unused volumes removed." : "Build cache cleared.");
    } catch (reason) {
      setError(errorText(reason, "Docker couldn’t clean up."));
    }
  }

  return (
    <>
      {docker.warning ? <Notice>{docker.warning}</Notice> : null}
      <Hero
        label="Docker"
        icon="apps"
        title={answering ? `${docker.running} ${docker.running === 1 ? "container" : "containers"} running` : "Docker isn’t answering"}
        sub={answering ? `Docker ${docker.engineVersion} · Compose ${docker.composeVersion} · ${docker.storageDriver}` : "Apps can’t start or stop until it’s back"}
        chips={[answering ? { text: "Engine healthy", tone: "ok" } : { text: "Engine down", tone: "bad" }]}
        stats={[
          { label: "Containers", value: String(docker.total) },
          { label: "Running", value: String(docker.running) },
          { label: "Stopped", value: String(Math.max(0, docker.total - docker.running)) },
          { label: "Images", value: docker.images },
        ]}
      />
      <CardGrid>
        <Card title="Clean up" wide>
          <Tiles>
            <Tile
              icon="apps"
              title="Unused images"
              sub={docker.pruneImages.isPending ? "Removing…" : "Images no container uses"}
              disabled={!answering || docker.pruneImages.isPending}
              onClick={() => setConfirm("images")}
            />
            <Tile
              icon="storage"
              title="Unused volumes"
              sub={docker.pruneVolumes.isPending ? "Removing…" : "Volumes no container uses"}
              disabled={!answering || docker.pruneVolumes.isPending}
              onClick={() => setConfirm("volumes")}
            />
            <Tile
              icon="containers"
              title="Build cache"
              sub={buildCache.isPending ? "Clearing…" : "Layers left from building images"}
              disabled={!answering || buildCache.isPending}
              onClick={() => setConfirm("cache")}
            />
          </Tiles>
          {done ? <p className="pb-2 text-[13px] font-semibold text-ok-ink">{done}</p> : null}
          {error ? <p role="alert" className="pb-2 text-[13px] font-semibold text-danger-ink">{error}</p> : null}
        </Card>
        <Card title="Engine" wide>
          <Row icon="storage" label="Storage driver">
            <RowValue>{docker.storageDriver}</RowValue>
          </Row>
          <Row icon="advanced" label="Cgroup driver">
            <RowValue>{docker.cgroupDriver}</RowValue>
          </Row>
          <Row icon="update" label="Versions" hint="Docker Engine and Compose">
            <RowValue>
              {docker.engineVersion} · {docker.composeVersion}
            </RowValue>
          </Row>
        </Card>
      </CardGrid>
      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "volumes" ? "Remove unused volumes?" : confirm === "cache" ? "Clear the build cache?" : "Remove unused images?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "volumes"
                ? "Unnamed volumes no container uses are deleted with what they hold. Named volumes, where apps keep their data, stay."
                : confirm === "cache"
                  ? "Layers Docker kept from building images are deleted. The next build of an app made from a Dockerfile takes longer."
                  : "Images no container uses are deleted. Apps download them again when they need them."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={confirm === "volumes" ? "bg-danger-fill text-white hover:brightness-110" : undefined}
              onClick={() => {
                if (confirm) void prune(confirm);
              }}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
