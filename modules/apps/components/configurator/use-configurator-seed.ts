"use client";

import type { StoreAppDetail } from "@/lib/shared/contracts/apps";
import type { AppActionTarget } from "@/modules/apps/components/app-grid-presenters";
import {
  buildInitialComposeDraft,
  buildInitialDockerRunState,
  createDefaultClassicState,
  safeComposeToClassicState,
  toAppId,
  type ClassicConfigState,
} from "@/modules/apps/components/configurator/configurator-mapper";
import type { AppConfiguratorContext } from "@/modules/apps/components/configurator/app-configurator-panel";
import { useAppCompose } from "@/modules/apps/hooks/useAppCompose";
import { useStoreApp } from "@/modules/apps/hooks/useStoreApp";
import { useMemo } from "react";

function parseDashboardUrl(input: string | undefined) {
  const browserHost =
    typeof window !== "undefined" && window.location.hostname.trim().length > 0
      ? window.location.hostname
      : "localhost";

  if (!input) {
    return {
      host: browserHost,
      port: undefined as number | undefined,
    };
  }

  try {
    const parsed = new URL(input);
    return {
      host: parsed.hostname || browserHost,
      port: parsed.port ? Number.parseInt(parsed.port, 10) : undefined,
    };
  } catch {
    return {
      host: browserHost,
      port: undefined as number | undefined,
    };
  }
}

/**
 * What the configurator opens with: the app's template and compose file,
 * fetched when there is one, and the form, compose and docker-run states
 * derived from them.
 */
export function useConfiguratorSeed({
  context,
  target,
  template,
  customDefaults,
}: {
  context: AppConfiguratorContext;
  target?: AppActionTarget;
  template?: StoreAppDetail;
  customDefaults?: { name?: string; iconUrl?: string };
}) {
  const derivedTargetAppId = target
    ? target.appId || toAppId(target.appName)
    : undefined;
  const queryAppId =
    context === "custom_install"
      ? null
      : (template?.id ?? derivedTargetAppId ?? null);

  const detailQuery = useStoreApp(queryAppId);
  const fetchedDetail = (detailQuery.data ?? undefined) || undefined;

  const effectiveTemplate = useMemo(() => {
    if (context === "catalog_install") {
      return template ?? fetchedDetail;
    }

    if (context === "installed_edit") {
      return fetchedDetail ?? template;
    }

    return undefined;
  }, [context, fetchedDetail, template]);

  const composeSource = context === "installed_edit" ? "installed" : "catalog";
  const shouldFetchCompose = Boolean(
    queryAppId && context !== "custom_install",
  );
  const composeQuery = useAppCompose(
    queryAppId ?? undefined,
    shouldFetchCompose,
    composeSource,
  );
  const composeResponse = composeQuery.data;
  const composeData = composeResponse?.primary;
  const primaryServiceName = composeResponse?.primaryServiceName;

  const dashboard = parseDashboardUrl(target?.dashboardUrl);
  const seedTitle =
    effectiveTemplate?.installedConfig?.displayName ??
    effectiveTemplate?.name ??
    target?.appName ??
    customDefaults?.name ??
    "";
  const seedIconUrl =
    effectiveTemplate?.installedConfig?.iconUrl ??
    effectiveTemplate?.logoUrl ??
    customDefaults?.iconUrl ??
    "";
  const seedPort = effectiveTemplate?.webUiPort ?? dashboard.port;
  const seedHost = dashboard.host;
  const seedWebUiLink = effectiveTemplate?.installedConfig?.webUiUrl ?? "";

  const fallbackAppId = toAppId(seedTitle || "custom-app") || "custom-app";
  const appId = queryAppId ?? fallbackAppId;

  const initialComposeDraft = useMemo(
    () =>
      composeResponse?.compose ??
      buildInitialComposeDraft({
        appId,
        template: effectiveTemplate,
        composeData,
        dockerImageFallback: `${appId}/${appId}:latest`,
      }),
    [appId, composeData, composeResponse?.compose, effectiveTemplate],
  );

  const initialParsed = useMemo(
    () =>
      safeComposeToClassicState({
        composeDraft: initialComposeDraft,
        seed: {
          title: seedTitle,
          iconUrl: seedIconUrl,
          fallbackPort: seedPort,
          fallbackHost: seedHost,
          webUiLink: seedWebUiLink,
        },
        appId,
        primaryServiceName,
      }),
    [
      appId,
      initialComposeDraft,
      primaryServiceName,
      seedHost,
      seedIconUrl,
      seedPort,
      seedTitle,
      seedWebUiLink,
    ],
  );

  const initialClassicState: ClassicConfigState =
    initialParsed.state ??
    createDefaultClassicState({
      title: seedTitle,
      iconUrl: seedIconUrl,
      fallbackPort: seedPort,
      fallbackHost: seedHost,
      webUiLink: seedWebUiLink,
    });

  const initialDockerRunState = useMemo(
    () =>
      buildInitialDockerRunState({
        title: initialClassicState.title || "my-app",
        iconUrl: initialClassicState.iconUrl,
        port: initialClassicState.webUi.port,
      }),
    [
      initialClassicState.iconUrl,
      initialClassicState.title,
      initialClassicState.webUi.port,
    ],
  );

  return {
    queryAppId,
    appId,
    detailQuery,
    composeQuery,
    effectiveTemplate,
    primaryServiceName,
    seedTitle,
    seedPort,
    seedHost,
    initialComposeDraft,
    initialParsed,
    initialClassicState,
    initialDockerRunState,
  };
}
