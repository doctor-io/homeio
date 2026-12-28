import {
  bigint,
  bigserial,
  doublePrecision,
  primaryKey,
  real,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const apps = pgTable(
  "apps",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    status: text("status").notNull().default("unknown"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("apps_name_idx").on(table.name)],
);

export type StoredPasskey = {
  id: string; label: string; origin: string; publicKey: string;
  counter: number; userHandle: string; createdAt: string;
  deviceType: "singleDevice" | "multiDevice"; backedUp: boolean;
};

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    totpSecret: text("totp_secret"),
    totpEnabled: boolean("totp_enabled").notNull().default(false),
    totpBackupCodes: text("totp_backup_codes"),
    totpEnrolledAt: timestamp("totp_enrolled_at", { withTimezone: true }),
    passkeys: jsonb("passkeys").$type<StoredPasskey[]>().notNull().default([]),
    /** Per user, not per browser: the tour should greet someone once. */
    tourSeenAt: timestamp("tour_seen_at", { withTimezone: true }),
    passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }),
  },
  (table) => [index("users_username_idx").on(table.username)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** The device as last seen, for Settings › Signed-in devices. */
    userAgent: text("user_agent"),
    ip: text("ip"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    /** Set while this session sits behind the lock screen; only the password clears it. */
    lockedAt: timestamp("locked_at", { withTimezone: true }),
  },
  (table) => [
    index("sessions_user_id_idx").on(table.userId),
    index("sessions_expires_at_idx").on(table.expiresAt),
  ],
);

/** Settings › Security › Recent sign-ins: who tried, from where, and how it went. */
export const signInEvents = pgTable(
  "sign_in_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    username: text("username").notNull(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    /** "success", "failed" or "blocked" (rate limited). */
    outcome: text("outcome").notNull(),
  },
  (table) => [index("sign_in_events_at_idx").on(table.at)],
);

export const appStacks = pgTable(
  "app_stacks",
  {
    appId: text("app_id").primaryKey(),
    templateName: text("template_name").notNull(),
    stackName: text("stack_name").notNull(),
    composePath: text("compose_path").notNull(),
    status: text("status").notNull().default("not_installed"),
    webUiPort: integer("web_ui_port"),
    webUiUrl: text("web_ui_url"),
    /** Subdomain this app is published under when the tunnel is enabled. */
    tunnelSubdomain: text("tunnel_subdomain"),
    /** "anyone", or "signed-in": the tunnel sends it through Homeio, which asks for a sign-in. */
    publicAccess: text("public_access").notNull().default("anyone"),
    /** Requests a minute one address may send through the tunnel; null for no limit. */
    publicRateLimit: integer("public_rate_limit"),
    /** Where this app keeps its data, fixed at install; null means STORE_APP_DATA_ROOT. */
    appDataRoot: text("app_data_root"),
    envJson: jsonb("env_json").notNull().default({}),
    displayName: text("display_name"),
    iconUrl: text("icon_url"),
    installedAt: timestamp("installed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    isUpToDate: boolean("is_up_to_date").default(true),
    lastUpdateCheck: timestamp("last_update_check", { withTimezone: true }),
    localDigest: text("local_digest"),
    remoteDigest: text("remote_digest"),
  },
  (table) => [
    index("app_stacks_status_idx").on(table.status),
    index("app_stacks_web_ui_port_idx").on(table.webUiPort),
  ],
);

export const appOperations = pgTable(
  "app_operations",
  {
    id: text("id").primaryKey(),
    appId: text("app_id").notNull(),
    action: text("action").notNull(),
    status: text("status").notNull(),
    progressPercent: integer("progress_percent").notNull().default(0),
    currentStep: text("current_step").notNull().default("queued"),
    errorMessage: text("error_message"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("app_operations_app_id_idx").on(table.appId),
    index("app_operations_status_idx").on(table.status),
    index("app_operations_updated_at_idx").on(table.updatedAt.desc()),
  ],
);

export const customStoreApps = pgTable(
  "custom_store_apps",
  {
    appId: text("app_id").primaryKey(),
    name: text("name").notNull(),
    iconUrl: text("icon_url"),
    webUiUrl: text("web_ui_url"),
    sourceType: text("source_type").notNull(),
    sourceText: text("source_text").notNull(),
    composeContent: text("compose_content").notNull(),
    repositoryUrl: text("repository_url"),
    // URL-sourced custom apps (v2.0 Track 2). Null for apps pasted by hand:
    // only an import knows where its compose came from, which ref it was
    // pinned to, and what the body hashed to when it was last fetched.
    sourceUrl: text("source_url"),
    sourceRef: text("source_ref"),
    sourceChecksum: text("source_checksum"),
    lastImportedAt: timestamp("last_imported_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("custom_store_apps_updated_at_idx").on(table.updatedAt.desc())],
);

export const appHealth = pgTable(
  "app_health",
  {
    appId: text("app_id").primaryKey(),
    // Docker's own policy names, so the stored value is what compose takes.
    // Defaults to "no": auto-heal is off until an operator turns it on.
    restartPolicy: text("restart_policy").notNull().default("no"),
    maxRestarts: integer("max_restarts").notNull().default(5),
    windowMinutes: integer("window_minutes").notNull().default(10),
    state: text("state").notNull().default("unknown"),
    restartCount: integer("restart_count").notNull().default(0),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }),
    lastTransitionAt: timestamp("last_transition_at", { withTimezone: true }),
    mutedUntil: timestamp("muted_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("app_health_state_idx").on(table.state)],
);
/**
 * Name, icon and link an operator set for a container Homeio did not deploy.
 * Keyed by container name: the id changes every time the container is recreated.
 */
export const containerCustomizations = pgTable("container_customizations", {
  containerName: text("container_name").primaryKey(),
  displayName: text("display_name"),
  iconUrl: text("icon_url"),
  dashboardUrl: text("dashboard_url"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A desktop tile that only opens an address: nothing is installed or run for it (issue #76). */
export const desktopLinks = pgTable("desktop_links", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  iconUrl: text("icon_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const filesNetworkShares = pgTable(
  "files_network_shares",
  {
    id: text("id").primaryKey(),
    host: text("host").notNull(),
    share: text("share").notNull(),
    username: text("username").notNull(),
    passwordCiphertext: text("password_ciphertext").notNull(),
    passwordIv: text("password_iv").notNull(),
    passwordTag: text("password_tag").notNull(),
    mountPath: text("mount_path").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("files_network_shares_mount_path_idx").on(table.mountPath),
    index("files_network_shares_created_at_idx").on(table.createdAt),
  ],
);

/** Public links to one file; the token is the whole secret. */
export const fileShareLinks = pgTable(
  "file_share_links",
  {
    token: text("token").primaryKey(),
    path: text("path").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    passwordHash: text("password_hash"),
    allowDownload: boolean("allow_download").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("file_share_links_path_idx").on(table.path)],
);

export const filesLocalShares = pgTable(
  "files_local_shares",
  {
    id: text("id").primaryKey(),
    shareName: text("share_name").notNull(),
    sourcePath: text("source_path").notNull(),
    sharedPath: text("shared_path").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("files_local_shares_share_name_idx").on(table.shareName),
    uniqueIndex("files_local_shares_source_path_idx").on(table.sourcePath),
    uniqueIndex("files_local_shares_shared_path_idx").on(table.sharedPath),
    index("files_local_shares_created_at_idx").on(table.createdAt),
  ],
);

export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    kind: text("kind").notNull().default("info"),
    category: text("category").notNull().default("other"),
    read: boolean("read").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("notifications_created_at_idx").on(table.createdAt.desc())],
);

export const scheduledTasks = pgTable(
  "scheduled_tasks",
  {
    id: text("id").primaryKey(),
    label: text("label").notNull(),
    taskType: text("task_type").notNull(),
    taskConfig: jsonb("task_config").notNull().default({}),
    cronExpression: text("cron_expression").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastRunStatus: text("last_run_status"),
    lastRunOutput: text("last_run_output"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("scheduled_tasks_next_run_at_idx").on(table.nextRunAt)],
);

export const scheduledTaskExecutions = pgTable(
  "scheduled_task_executions",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id").notNull().references(() => scheduledTasks.id, { onDelete: "cascade" }),
    status: text("status").notNull(),
    output: text("output"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    durationMs: integer("duration_ms"),
  },
  (table) => [
    index("scheduled_task_executions_task_id_idx").on(table.taskId),
    index("scheduled_task_executions_started_at_idx").on(table.startedAt.desc()),
  ],
);

export const settings = pgTable("settings", {
  id: text("id").primaryKey().default("singleton"),
  appearanceJson: jsonb("appearance_json").notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  googleClientId: text("google_client_id"),
  googleClientSecretCiphertext: text("google_client_secret_ciphertext"),
  googleClientSecretIv: text("google_client_secret_iv"),
  googleClientSecretTag: text("google_client_secret_tag"),
  googleRedirectUri: text("google_redirect_uri"),
  tailscaleTailnet: text("tailscale_tailnet"),
  tailscaleApiKeyCiphertext: text("tailscale_api_key_ciphertext"),
  tailscaleApiKeyIv: text("tailscale_api_key_iv"),
  tailscaleApiKeyTag: text("tailscale_api_key_tag"),
  // First-run wizard (v2.0 Track 1). Deliberately nullable with no default:
  // a NULL onboardingState means "this install predates the wizard", so
  // servers upgrading from 1.7 are never dropped into setup. Only the
  // register flow flips it to "pending" — see modules/onboarding.
  onboardingState: text("onboarding_state"),
  onboardingStep: integer("onboarding_step"),
  onboardingCompletedAt: timestamp("onboarding_completed_at", { withTimezone: true }),
  timezone: text("timezone"),
  defaultStorageRoot: text("default_storage_root"),
  cloudflareTunnelEnabled: boolean("cloudflare_tunnel_enabled").notNull().default(false),
  cloudflareTunnelDomain: text("cloudflare_tunnel_domain"),
  cloudflareTunnelTokenCiphertext: text("cloudflare_tunnel_token_ciphertext"),
  cloudflareTunnelTokenIv: text("cloudflare_tunnel_token_iv"),
  cloudflareTunnelTokenTag: text("cloudflare_tunnel_token_tag"),
  cloudflareApiTokenCiphertext: text("cloudflare_api_token_ciphertext"),
  cloudflareApiTokenIv: text("cloudflare_api_token_iv"),
  cloudflareApiTokenTag: text("cloudflare_api_token_tag"),
  telemetryEnabled: boolean("telemetry_enabled").notNull().default(true),
  telemetryInstanceId: text("telemetry_instance_id"),
  doNotDisturb: boolean("do_not_disturb").notNull().default(false),
  /** Computers Homeio can wake: [{ id, name, mac }]. */
  wakeDevicesJson: jsonb("wake_devices_json").notNull().default([]),
  // Settings 2.1. *Secret columns hold an encrypted JSON string (secrets.ts).
  quietHoursJson: jsonb("quiet_hours_json").notNull().default({}),
  /** The Linux account the Terminal opens as (#103); null keeps the account Homeio runs as. */
  terminalAccount: text("terminal_account"),
  smtpJson: jsonb("smtp_json").notNull().default({}),
  smtpPasswordSecret: text("smtp_password_secret"),
  webhooksSecret: text("webhooks_secret"),
  /** Phones that get Premium push: [{ id, token, name, showContent, … }], encrypted. */
  pushDevicesSecret: text("push_devices_secret"),
  offsiteJson: jsonb("offsite_json").notNull().default({}),
  offsitePasswordSecret: text("offsite_password_secret"),
  domainsJson: jsonb("domains_json").notNull().default([]),
  /** Faces and search by content (runs the photo model container). */
  photosMlEnabled: boolean("photos_ml_enabled").notNull().default(false),
  /** Install app updates by themselves, at night, one app at a time. */
  appsAutoUpdate: boolean("apps_auto_update").notNull().default(false),
  /** AI assistants (MCP): off stops every key at once without deleting them. */
  mcpEnabled: boolean("mcp_enabled").notNull().default(true),
  /** Remote access (beta): { name, apps } and the relay token, sealed. */
  remoteAccessJson: jsonb("remote_access_json").notNull().default({}),
  remoteAccessTokenSecret: text("remote_access_token_secret"),
  remoteAccessAccountSecret: text("remote_access_account_secret"),
  /** Built-in VPN: settings and peers, keys sealed inside (see vpn/service.ts). */
  vpnJson: jsonb("vpn_json").notNull().default({}),
  updateChannel: text("update_channel", { enum: ["stable", "beta"] }).notNull().default("stable"),
});

export const filesGoogleDriveTokens = pgTable(
  "files_google_drive_tokens",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    displayName: text("display_name"),
    accessTokenCiphertext: text("access_token_ciphertext").notNull(),
    accessTokenIv: text("access_token_iv").notNull(),
    accessTokenTag: text("access_token_tag").notNull(),
    refreshTokenCiphertext: text("refresh_token_ciphertext"),
    refreshTokenIv: text("refresh_token_iv"),
    refreshTokenTag: text("refresh_token_tag"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("files_google_drive_tokens_email_idx").on(table.email),
    index("files_google_drive_tokens_created_at_idx").on(table.createdAt),
  ],
);

export const filesTrashEntries = pgTable(
  "files_trash_entries",
  {
    id: text("id").primaryKey(),
    trashPath: text("trash_path").notNull(),
    originalPath: text("original_path").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("files_trash_entries_trash_path_idx").on(table.trashPath),
    index("files_trash_entries_deleted_at_idx").on(table.deletedAt.desc()),
  ],
);

/** The folders each person keeps under Favorites in the Files sidebar, in their order. No row: the default list. */
export const filesFavorites = pgTable("files_favorites", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  paths: jsonb("paths").$type<string[]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Private opt-in text-edit history; contents never enter file listings or shares. */
export const fileHistoryPreferences = pgTable("file_history_preferences", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  settings: jsonb("settings").notNull(),
});

export const fileVersions = pgTable("file_versions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
  sizeBytes: integer("size_bytes").notNull(),
  storedBytes: integer("stored_bytes").notNull(),
  digest: text("digest").notNull(),
  payload: text("payload").notNull(),
}, (table) => [index("file_versions_user_path_time_idx").on(table.userId, table.path, table.capturedAt.desc())]);

/**
 * Short-lived codes behind the pairing QR, so a phone can be signed in by
 * scanning rather than by typing a tailnet address and a password on a
 * touchscreen.
 *
 * The code is the credential, so: hashed at rest, single use (claimed_at is
 * set in the same statement that reads it), and dead in a minute. Minting a
 * new one drops the owner's earlier unclaimed codes, so at most one QR on one
 * screen is ever live.
 */
export const pairingCodes = pgTable(
  "pairing_codes",
  {
    id: text("id").primaryKey(),
    codeHash: text("code_hash").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    claimedIp: text("claimed_ip"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("pairing_codes_code_hash_idx").on(table.codeHash),
    index("pairing_codes_user_id_idx").on(table.userId),
  ],
);

/** Keys an AI assistant presents to /api/mcp. Only a SHA-256 of the key is kept. */
export const mcpKeys = pgTable(
  "mcp_keys",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    keyHash: text("key_hash").notNull(),
    /** The last four characters, so the owner can tell keys apart. */
    keyHint: text("key_hint").notNull(),
    scope: text("scope").notNull().default("read"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("mcp_keys_hash_idx").on(table.keyHash)],
);

/** What each assistant looked at: one row per tool call, kept a week. */
export const mcpActivity = pgTable(
  "mcp_activity",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    keyId: text("key_id")
      .notNull()
      .references(() => mcpKeys.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    detail: text("detail"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("mcp_activity_at_idx").on(table.at)],
);

/** Photos app: one row per picture or video under Pictures (path relative to the Files root). */
export const photos = pgTable(
  "photos",
  {
    id: text("id").primaryKey(),
    path: text("path").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    mtime: timestamp("mtime", { withTimezone: true }).notNull(),
    /** From EXIF when it has one, else the file's date. */
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    width: integer("width"),
    height: integer("height"),
    isVideo: boolean("is_video").notNull().default(false),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    place: text("place"),
    camera: text("camera"),
    exposure: text("exposure"),
    favorite: boolean("favorite").notNull().default(false),
    hasThumb: boolean("has_thumb").notNull().default(false),
    /** Read by the photo model (faces, search vector), or not yet. */
    mlDone: boolean("ml_done").notNull().default(false),
    indexedAt: timestamp("indexed_at", { withTimezone: true }).notNull().defaultNow(),
    /** Its file was not found since then: hidden, and back with its albums if the file returns. */
    missingSince: timestamp("missing_since", { withTimezone: true }),
  },
  (table) => [uniqueIndex("photos_path_idx").on(table.path), index("photos_taken_at_idx").on(table.takenAt)],
);

export const photoAlbums = pgTable("photo_albums", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  coverPhotoId: text("cover_photo_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const photoAlbumItems = pgTable(
  "photo_album_items",
  {
    albumId: text("album_id").notNull().references(() => photoAlbums.id, { onDelete: "cascade" }),
    photoId: text("photo_id").notNull().references(() => photos.id, { onDelete: "cascade" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.albumId, table.photoId] })],
);

/** CLIP vector of a photo: search by what is in it. */
export const photoEmbeddings = pgTable("photo_embeddings", {
  photoId: text("photo_id").primaryKey().references(() => photos.id, { onDelete: "cascade" }),
  clip: real("clip").array().notNull(),
});

export const photoPeople = pgTable("photo_people", {
  id: text("id").primaryKey(),
  name: text("name"),
  hidden: boolean("hidden").notNull().default(false),
  coverFaceId: text("cover_face_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A face found in a photo; the box is relative (0–1) to the photo. */
export const photoFaces = pgTable(
  "photo_faces",
  {
    id: text("id").primaryKey(),
    photoId: text("photo_id").notNull().references(() => photos.id, { onDelete: "cascade" }),
    personId: text("person_id").references(() => photoPeople.id, { onDelete: "set null" }),
    x1: real("x1").notNull(),
    y1: real("y1").notNull(),
    x2: real("x2").notNull(),
    y2: real("y2").notNull(),
    score: real("score").notNull(),
    embedding: real("embedding").array().notNull(),
  },
  (table) => [index("photo_faces_person_idx").on(table.personId), index("photo_faces_photo_idx").on(table.photoId)],
);
