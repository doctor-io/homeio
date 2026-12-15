// Maps semantic keys → Kora icon theme paths under /public/kora/.
// SVGs are mostly in scalable/; action icons keep their Kora size folder.

const K_APPS  = "/kora/apps/scalable";
const K_PLACES = "/kora/places/scalable";
const K_MIME  = "/kora/mimetypes/scalable";
const K_DEV   = "/kora/devices/scalable";

// House-style icons from the redesign canvas: a 64px squircle in one solid
// colour with a white glyph. Folder, file-type and device icons still come from
// Kora until the Files screens are redrawn.
const HOMEIO = "/icons/homeio";

export const HOMEIO_ICONS = {
  files: `${HOMEIO}/files.svg`,
  terminal: `${HOMEIO}/terminal.svg`,
  machines: `${HOMEIO}/machines.svg`,
  monitor: `${HOMEIO}/monitor.svg`,
  "app-store": `${HOMEIO}/app-store.svg`,
  settings: `${HOMEIO}/settings.svg`,
  containers: `${HOMEIO}/containers.svg`,
  apps: `${HOMEIO}/apps.svg`,
  storage: `${HOMEIO}/storage.svg`,
  system: `${HOMEIO}/system.svg`,
  backup: `${HOMEIO}/backup.svg`,
  "backup-code": `${HOMEIO}/backup-code.svg`,
  network: `${HOMEIO}/network.svg`,
  tailscale: `${HOMEIO}/tailscale.svg`,
  "public-access": `${HOMEIO}/public-access.svg`,
  "auto-heal": `${HOMEIO}/auto-heal.svg`,
  firewall: `${HOMEIO}/firewall.svg`,
  "do-not-disturb": `${HOMEIO}/do-not-disturb.svg`,
  /** The server itself: a 2-bay box with the house logo. */
  "homeio-box": `${HOMEIO}/homeio-box.svg`,
  "power-off": `${HOMEIO}/power-off.svg`,
  update: `${HOMEIO}/update.svg`,
  // Files places and devices.
  "folder-data": `${HOMEIO}/folder-data.svg`,
  "folder-media": `${HOMEIO}/folder-media.svg`,
  "folder-pictures": `${HOMEIO}/folder-pictures.svg`,
  "folder-documents": `${HOMEIO}/folder-documents.svg`,
  "folder-downloads": `${HOMEIO}/folder-downloads.svg`,
  "folder-backups": `${HOMEIO}/folder-backups.svg`,
  trash: `${HOMEIO}/trash.svg`,
  "google-drive": `${HOMEIO}/google-drive.svg`,
  "data-disk": `${HOMEIO}/data-disk.svg`,
  nas: `${HOMEIO}/nas.svg`,
  "usb-drive": `${HOMEIO}/usb-drive.svg`,
  "add-share": `${HOMEIO}/add-share.svg`,
  "cloud-on-demand": `${HOMEIO}/cloud-on-demand.svg`,
  "secret-key": `${HOMEIO}/secret-key.svg`,
  // App Store categories. Media, Files, Home, Networking, Security and
  // Developer are the canvas's; the others are drawn the same way.
  "category-media": `${HOMEIO}/category-media.svg`,
  "category-files": `${HOMEIO}/category-files.svg`,
  "category-home": `${HOMEIO}/category-home.svg`,
  "category-networking": `${HOMEIO}/category-networking.svg`,
  "category-security": `${HOMEIO}/category-security.svg`,
  "category-developer": `${HOMEIO}/category-developer.svg`,
  "category-productivity": `${HOMEIO}/category-productivity.svg`,
  "category-ai": `${HOMEIO}/category-ai.svg`,
  "category-finance": `${HOMEIO}/category-finance.svg`,
  "category-social": `${HOMEIO}/category-social.svg`,
  // Monitor charts and disks.
  "metric-cpu": `${HOMEIO}/metric-cpu.svg`,
  "metric-memory": `${HOMEIO}/metric-memory.svg`,
  "metric-temperature": `${HOMEIO}/metric-temperature.svg`,
  "metric-gpu": `${HOMEIO}/metric-gpu.svg`,
  "disk-nvme": `${HOMEIO}/disk-nvme.svg`,
  // Settings sections and their rows.
  "settings-general": `${HOMEIO}/settings-general.svg`,
  appearance: `${HOMEIO}/appearance.svg`,
  integrations: `${HOMEIO}/integrations.svg`,
  "scheduled-tasks": `${HOMEIO}/scheduled-tasks.svg`,
  users: `${HOMEIO}/users.svg`,
  advanced: `${HOMEIO}/advanced.svg`,
  language: `${HOMEIO}/language.svg`,
  clock: `${HOMEIO}/clock.svg`,
  heart: `${HOMEIO}/heart.svg`,
  bug: `${HOMEIO}/bug.svg`,
  phone: `${HOMEIO}/phone.svg`,
  mail: `${HOMEIO}/mail.svg`,
  webhook: `${HOMEIO}/webhook.svg`,
  router: `${HOMEIO}/router.svg`,
  battery: `${HOMEIO}/battery.svg`,
  "terminal-tool": `${HOMEIO}/terminal-tool.svg`,
  logs: `${HOMEIO}/logs.svg`,
  "shared-folder": `${HOMEIO}/shared-folder.svg`,
  hdd: `${HOMEIO}/hdd.svg`,
} as const;

export type HomeioIconName = keyof typeof HOMEIO_ICONS;

export const APP_ICONS: Record<string, string> = {
  apps: HOMEIO_ICONS.apps,
  terminal: HOMEIO_ICONS.terminal,
  files: HOMEIO_ICONS.files,
  monitor: HOMEIO_ICONS.monitor,
  "app-store": HOMEIO_ICONS["app-store"],
  settings: HOMEIO_ICONS.settings,
};

// badge type (from file-icons.tsx FOLDER_BADGE_MAP) → Kora places icon
export const FOLDER_ICONS: Record<string, string> = {
  default:  `${K_PLACES}/folder.svg`,
  download: `${K_PLACES}/folder-download.svg`,
  upload:   `${K_PLACES}/folder.svg`,
  music:    `${K_PLACES}/folder-music.svg`,
  video:    `${K_PLACES}/folder-videos.svg`,
  image:    `${K_PLACES}/folder-pictures.svg`,
  document: `${K_PLACES}/folder-documents.svg`,
  code:     `${K_PLACES}/folder-development.svg`,
  share:    `${K_PLACES}/folder-publicshare.svg`,
  network:  `${K_PLACES}/folder-remote.svg`,
  backup:   `${K_PLACES}/folder-saved-search.svg`,
  desktop:  `${K_PLACES}/user-desktop.svg`,
  trash:    `${K_PLACES}/user-trash.svg`,
  app:      `${K_PLACES}/folder-applications.svg`,
};

export const MIMETYPE_ICONS: Record<string, string> = {
  image:    `${K_MIME}/image-x-generic.svg`,
  audio:    `${K_MIME}/audio-x-generic.svg`,
  video:    `${K_MIME}/video-x-generic.svg`,
  archive:  `${K_MIME}/application-x-archive.svg`,
  zip:      `${K_MIME}/application-archive-zip.svg`,
  code:     `${K_MIME}/text-x-script.svg`,
  javascript: `${K_MIME}/application-javascript.svg`,
  typescript: `${K_MIME}/application-x-typescript.svg`,
  tsx:      `${K_MIME}/application-x-tsx.svg`,
  jsx:      `${K_MIME}/application-x-jsx.svg`,
  python:   `${K_MIME}/text-x-python.svg`,
  shell:    `${K_MIME}/application-x-shellscript.svg`,
  json:     `${K_MIME}/application-json.svg`,
  yaml:     `${K_MIME}/application-yaml.svg`,
  toml:     `${K_MIME}/application-toml.svg`,
  css:      `${K_MIME}/text-css.svg`,
  html:     `${K_MIME}/text-html.svg`,
  xml:      `${K_MIME}/application-xml.svg`,
  markdown: `${K_MIME}/text-markdown.svg`,
  sql:      `${K_MIME}/application-sql.svg`,
  database: `${K_MIME}/application-database.svg`,
  pdf:      `${K_MIME}/application-pdf.svg`,
  document: `${K_MIME}/x-office-document.svg`,
  text:     `${K_MIME}/text-x-generic.svg`,
  generic:  `${K_MIME}/text-x-generic.svg`,
};

export const DEVICE_ICONS: Record<string, string> = {
  drive:   `${K_DEV}/drive-harddisk.svg`,
  usb:     `${K_DEV}/drive-removable-media-usb.svg`,
  network: `${K_DEV}/network-server.svg`,
};

export const FILE_SIDEBAR_ICONS: Record<string, string> = {
  home: `${K_PLACES}/folder.svg`,
  starred: `${K_PLACES}/folder-saved-search.svg`,
  shared: `${K_PLACES}/folder-publicshare.svg`,
  trash: `${K_PLACES}/user-trash.svg`,
  networkStorage: `${K_PLACES}/folder-remote-smb.svg`,
  googleDrive: `${K_APPS}/google-drive.svg`,
};
