"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  SYSTEM_SECURITY_BAN_DURATION_MAX,
  SYSTEM_SECURITY_BAN_DURATION_MIN,
  SYSTEM_SECURITY_MAX_RETRIES_MAX,
  SYSTEM_SECURITY_MAX_RETRIES_MIN,
  SYSTEM_SECURITY_POLICY_OPTIONS,
  type SystemSecuritySettings,
} from "@/lib/shared/contracts/system";
import { queryKeys } from "@/lib/shared/query-keys";
import { fetchSystemSecurityRequest, saveSystemSecurityRequest } from "@/modules/settings/hooks/backend/api";
import { firstErrorMessage } from "@/modules/settings/hooks/backend/errors";

/** Security: the firewall and fail2ban. */
export function useSecuritySection() {
  const queryClient = useQueryClient();
  const systemSecurityQuery = useQuery({
    queryKey: queryKeys.systemSecurity,
    queryFn: fetchSystemSecurityRequest,
    staleTime: 60_000,
  });

  const systemSecurityMutation = useMutation({
    mutationFn: saveSystemSecurityRequest,
    onSuccess: async (data) => {
      queryClient.setQueryData(queryKeys.systemSecurity, data);
      await queryClient.invalidateQueries({ queryKey: queryKeys.systemSecurity });
    },
  });

  const security = useMemo(() => {
    const data = systemSecurityQuery.data ?? {
      firewallEnabled: false,
      firewallIncomingPolicy: "deny" as const,
      firewallOutgoingPolicy: "allow" as const,
      fail2banEnabled: false,
      fail2banMaxRetries: 5,
      fail2banBanDurationSeconds: 3600,
    };

    return {
      firewall: {
        enabled: data.firewallEnabled,
        incomingPolicy: data.firewallIncomingPolicy,
        outgoingPolicy: data.firewallOutgoingPolicy,
        policyOptions: [...SYSTEM_SECURITY_POLICY_OPTIONS],
      },
      fail2ban: {
        enabled: data.fail2banEnabled,
        maxRetries: data.fail2banMaxRetries,
        banDuration: data.fail2banBanDurationSeconds,
        maxRetriesBounds: {
          min: SYSTEM_SECURITY_MAX_RETRIES_MIN,
          max: SYSTEM_SECURITY_MAX_RETRIES_MAX,
        },
        banDurationBounds: {
          min: SYSTEM_SECURITY_BAN_DURATION_MIN,
          max: SYSTEM_SECURITY_BAN_DURATION_MAX,
        },
      },
      isLoading: systemSecurityQuery.isLoading,
      isSaving: systemSecurityMutation.isPending,
      unavailable: Boolean(systemSecurityQuery.error),
      error: firstErrorMessage(systemSecurityMutation.error, systemSecurityQuery.error),
    };
  }, [
    systemSecurityMutation.error,
    systemSecurityMutation.isPending,
    systemSecurityQuery.data,
    systemSecurityQuery.error,
    systemSecurityQuery.isLoading,
  ]);

  return {
    security,
    saveSecuritySettings: async (input: SystemSecuritySettings) => {
      await systemSecurityMutation.mutateAsync(input);
    },
  };
}
