import type { AppCondition } from "@/lib/shared/app-condition";

export type AppDependency = {
  service: string;
  condition: "service_started" | "service_healthy" | "service_completed_successfully" | null;
  optional: boolean;
};

export type AppDependencyService = {
  name: string;
  dependencies: AppDependency[];
  networks: string[];
  mountCount: number;
  status: AppCondition | "not_created";
};

export type AppDependencies = {
  services: AppDependencyService[];
  runtimeAvailable: boolean;
  incompleteDefinition: boolean;
};
