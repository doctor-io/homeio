import "server-only";

import { isDeepStrictEqual } from "node:util";
import { isAbsolute, relative, resolve } from "node:path";
import { serverEnv } from "@/lib/server/env";
import { pgPool } from "@/lib/server/db/postgres";
import { dockerRequest, type DockerContainer } from "@/lib/server/modules/docker/stats";
import { listInstalledStacksFromDb } from "@/lib/server/modules/apps/stacks-repository";
import { getCloudflareTunnelStatus } from "@/lib/server/modules/integrations/cloudflare-tunnel-service";
import { startAdmissionPreflightListener, exchangeAdmissionPreflight, type AdmissionChannelContext } from "./admission-channel";
import { parseHaConfig, type HaConfig } from "./config";
import { inspectHaDatabase } from "./database-inventory";
import { markerForState } from "./enrollment-marker";
import { inspectPeerCertificate } from "./node-identity";
import { collectSourcePreflight, collectTargetPreflight, localCapabilities } from "./preflight-collector";
import { inspectSignedAdmissionEvidence, signPreflightMeasurement, type AdmissionScope } from "./preflight-signature";
import type { PreflightReport } from "./preflight";
import { parsePrivateEndpoint } from "./private-endpoint";
import { defaultHaDatasetRoots, provisionHaNode, type HaNode } from "./service";
import { reconcileHaConfigDatasets, withinHaRoot } from "./dataset-plan";
import {
  resolveStoreAppDataRoot, resolveStoreStacksRoot,
} from "@/lib/server/storage/data-root";
import { ClusterStateError } from "./state";

function conflict(): never { throw new ClusterStateError("conflict"); }

function containedBy(parent: string, child: string) {
  const path = relative(parent, child);
  return path !== "" && !isAbsolute(path) && path !== ".." && !path.startsWith("../");
}

/** The probe may only read managed source paths and write tiny probes in
 * locally configured private staging children. No remote paths are opened. */
export function validateAdmissionProbeConfig(config: HaConfig, node: Pick<HaNode, "paths">) {
  // Automatic copied folders are the managed roots themselves (files, app
  // stacks, app data), so equal is allowed; anything outside them is not.
  const managed = [
    resolve(serverEnv.FILES_ROOT), resolveStoreStacksRoot(), resolveStoreAppDataRoot(),
  ];
  for (const root of Object.values(config.sourceRoots)) {
    if (resolve(root) !== root || !managed.some(parent => withinHaRoot(parent, root)) ||
        containedBy(node.paths.root, root) || containedBy(root, node.paths.root) ||
        resolve(root) === resolve(node.paths.root)) conflict();
  }
  for (const root of Object.values(config.stagingRoots)) {
    // Holding folders live inside this computer's private backup folder.
    if (resolve(root) !== root || !containedBy(node.paths.root, root)) conflict();
  }
}

async function capabilities() {
  const [catalog, docker] = await Promise.all([
    inspectHaDatabase(pgPool), dockerRequest<{ ApiVersion?: string }>("/version"),
  ]);
  const version = process.env.NEXT_PUBLIC_APP_VERSION;
  if (!version || !docker?.ApiVersion) conflict();
  return localCapabilities({ homeioVersion: version, databaseSchema: catalog.digest, dockerApi: docker.ApiVersion });
}

/** Conservative target inventory. A failed Docker query is not an empty host.
 * Only the stock Homeio infrastructure container names are ignored; custom
 * installations must establish a trusted native inventory before admission. */
export function hasOtherContainers(containers: readonly DockerContainer[]) {
  return containers.some(container => {
    const name = container.Names?.[0];
    const service = container.Labels?.["com.docker.compose.service"];
    return !(container.Names?.length === 1 &&
      ((name === "/homeio" && service === "homeio") || (name === "/homeio-db" && service === "db")));
  });
}

async function targetConflicts() {
  const [apps, ingress, containers] = await Promise.all([
    listInstalledStacksFromDb(), getCloudflareTunnelStatus(), dockerRequest<DockerContainer[]>("/containers/json?all=true"),
  ]);
  if (!Array.isArray(containers)) conflict();
  return apps.length > 0 || ingress.running || Boolean(ingress.error) ||
    ingress.otherConnectors.some(connector => connector.running) || hasOtherContainers(containers);
}

async function primaryContext(node: HaNode, config: HaConfig): Promise<AdmissionChannelContext> {
  const state = await node.stateStore.load();
  if (state.role !== "primary" || !state.membership || state.operation ||
      !isDeepStrictEqual(await node.markerStore.load(), markerForState(state))) conflict();
  const pin = inspectPeerCertificate(node.identity.certificate, state.nodeId).pin;
  const scope = { clusterId: state.membership.clusterId, primaryNodeId: state.nodeId,
    generation: state.membership.generation, primaryCertificatePin: pin };
  const pending = await node.pairing.pending(scope);
  if (!pending?.certificate || config.peerNodeId !== pending.nodeId) conflict();
  const peer = inspectPeerCertificate(pending.certificate, pending.nodeId);
  const admission: AdmissionScope = { invitationId: pending.invitationId, clusterId: scope.clusterId,
    primaryNodeId: scope.primaryNodeId, targetNodeId: peer.nodeId, generation: scope.generation };
  return { local: node.identity, peer, scope: admission, authorize: async () => {
    const current = await node.stateStore.load();
    if (!isDeepStrictEqual(current, state) || !isDeepStrictEqual(await node.markerStore.load(), markerForState(state))) return false;
    return isDeepStrictEqual(await node.pairing.pending(scope), pending);
  } };
}

async function targetContext(node: HaNode, config: HaConfig): Promise<AdmissionChannelContext> {
  const state = await node.stateStore.load(), intent = await node.joinIntent.load();
  if (state.role !== "standalone" || state.membership || !intent ||
      (intent.status !== "claimed" && intent.status !== "claiming") ||
      config.peerNodeId !== intent.primaryNodeId ||
      !isDeepStrictEqual(config.peerEndpoint, intent.endpoint)) conflict();
  const peer = inspectPeerCertificate(intent.primaryCertificate, intent.primaryNodeId);
  if (peer.pin !== intent.primaryPin || intent.nodeId !== state.nodeId ||
      intent.nodePin !== inspectPeerCertificate(node.identity.certificate, state.nodeId).pin) conflict();
  return { local: node.identity, peer, scope: {
    invitationId: intent.invitationId, clusterId: intent.clusterId,
    primaryNodeId: intent.primaryNodeId, targetNodeId: state.nodeId, generation: intent.sourceGeneration,
  }, authorize: async () => isDeepStrictEqual(await node.stateStore.load(), state) &&
    isDeepStrictEqual(await node.joinIntent.load(), intent) };
}

function review(context: AdmissionChannelContext, config: HaConfig, source: unknown, target: unknown, role: "source" | "target") {
  const local = inspectPeerCertificate(context.local.certificate, context.local.nodeId);
  return inspectSignedAdmissionEvidence({
    scope: context.scope, source, target, localNodeId: local.nodeId, localConfig: config,
    primary: role === "source" ? local : context.peer,
    standby: role === "target" ? local : context.peer,
  }).report;
}

type Active = { invitationId: string; expiresAt: number; close: () => Promise<void>; report: PreflightReport | null };
const globalState = globalThis as typeof globalThis & { __homeioAdmissionPreflight?: Active };
let starting = false;

/** Explicit elevated source operation. Collect before opening the bounded
 * listener: the untrusted peer cannot trigger an unbounded disk scan. */
export async function startHaAdmissionPreflight(configInput: unknown, endpointInput: unknown, signal: AbortSignal) {
  if (starting) conflict();
  starting = true;
  try {
    const node = await provisionHaNode();
    const config = reconcileHaConfigDatasets(
      parseHaConfig(configInput), defaultHaDatasetRoots())?.config
      ?? parseHaConfig(configInput);
    validateAdmissionProbeConfig(config, node);
    const context = await primaryContext(node, config);
    const measurement = await collectSourcePreflight({
      state: node.state, config, capabilities: await capabilities(), signal,
    });
    signal.throwIfAborted();
    const measuredAt = Date.now(), expiresAt = measuredAt + 5 * 60_000;
    const source = signPreflightMeasurement({ identity: context.local, scope: context.scope,
      config, kind: "source", measurement, measuredAt });
    if (globalState.__homeioAdmissionPreflight) await globalState.__homeioAdmissionPreflight.close();
    const active: Active = { invitationId: context.scope.invitationId, expiresAt, close: async () => {}, report: null };
    const listener = await startAdmissionPreflightListener({
      ...context, endpoint: parsePrivateEndpoint(endpointInput), expiresAt,
      review: async target => {
        active.report = review(context, config, source, target, "source");
        return source;
      },
    });
    active.close = listener.close;
    globalState.__homeioAdmissionPreflight = active;
    return { invitationId: active.invitationId, expiresAt };
  } finally { starting = false; }
}

/** Target administrators initiate the exchange from the claimed join intent.
 * Neither node accepts a UI-supplied measurement or admission approval. */
export async function runHaAdmissionPreflight(configInput: unknown, signal: AbortSignal) {
  const node = await provisionHaNode();
  const config = reconcileHaConfigDatasets(
    parseHaConfig(configInput), defaultHaDatasetRoots())?.config
    ?? parseHaConfig(configInput);
  validateAdmissionProbeConfig(config, node);
  const context = await targetContext(node, config);
  const measurement = await collectTargetPreflight({ nodeId: context.local.nodeId,
    config, capabilities: await capabilities(), hasConflictingWorkloads: await targetConflicts() });
  signal.throwIfAborted();
  const target = signPreflightMeasurement({ identity: context.local, scope: context.scope,
    config, kind: "target", measurement, measuredAt: Date.now() });
  const source = await exchangeAdmissionPreflight({ ...context, endpoint: config.peerEndpoint, target, signal });
  return review(context, config, source, target, "target");
}

export async function getHaAdmissionPreflight() {
  const active = globalState.__homeioAdmissionPreflight;
  if (!active || active.expiresAt <= Date.now()) return null;
  // Do not publish an obsolete report after cancellation or another invitation.
  const node = await provisionHaNode();
  const state = await node.stateStore.load();
  if (state.role !== "primary" || state.operation || !state.membership) return null;
  const pending = await node.pairing.pending({ clusterId: state.membership.clusterId,
    primaryNodeId: state.nodeId, generation: state.membership.generation,
    primaryCertificatePin: inspectPeerCertificate(node.identity.certificate, state.nodeId).pin });
  return pending?.invitationId === active.invitationId
    ? { invitationId: active.invitationId, expiresAt: active.expiresAt, report: active.report } : null;
}
