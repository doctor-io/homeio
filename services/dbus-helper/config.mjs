const DBUS_SERVICE = "org.freedesktop.NetworkManager";
const DBUS_PATH = "/org/freedesktop/NetworkManager";
const DBUS_IFACE = "org.freedesktop.NetworkManager";
const DBUS_PROPS_IFACE = "org.freedesktop.DBus.Properties";
const DBUS_DEVICE_IFACE = "org.freedesktop.NetworkManager.Device";
const DBUS_WIRELESS_IFACE = "org.freedesktop.NetworkManager.Device.Wireless";
const DBUS_ACCESS_POINT_IFACE = "org.freedesktop.NetworkManager.AccessPoint";
const DBUS_SETTINGS_PATH = "/org/freedesktop/NetworkManager/Settings";
const DBUS_SETTINGS_IFACE = "org.freedesktop.NetworkManager.Settings";
const DBUS_SETTINGS_CONNECTION_IFACE =
  "org.freedesktop.NetworkManager.Settings.Connection";

const DBUS_ACTIVE_CONNECTION_IFACE = "org.freedesktop.NetworkManager.Connection.Active";
const DBUS_IP4_CONFIG_IFACE = "org.freedesktop.NetworkManager.IP4Config";
/** Seconds NetworkManager waits for a confirm before undoing an address change. */
const ADDRESS_ROLLBACK_SECONDS = 120;

const DEVICE_TYPE_ETHERNET = 1;   // Physical Ethernet
const DEVICE_TYPE_WIFI = 2;
const DEVICE_TYPE_VETH = 20;      // Virtual Ethernet (LXC/container environments)
const DEVICE_STATE_ACTIVATED = 100;

// Device types that behave like wired connections (no SSID, no signal)
const WIRED_DEVICE_TYPES = new Set([DEVICE_TYPE_ETHERNET, DEVICE_TYPE_VETH]);

const SOCKET_PATH =
  process.env.DBUS_HELPER_SOCKET_PATH ?? "/run/home-server/dbus-helper.sock";
const SOCKET_GROUP = process.env.HOMEIO_GROUP ?? "homeio";
const DBUS_METHOD_TIMEOUT_MS = Number(process.env.DBUS_HELPER_TIMEOUT_MS ?? "10000");
const CONNECT_RATE_LIMIT_PER_MINUTE = Number(
  process.env.DBUS_HELPER_CONNECT_RATE_LIMIT ?? "3",
);

export {
  ADDRESS_ROLLBACK_SECONDS,
  DBUS_ACTIVE_CONNECTION_IFACE,
  DBUS_IP4_CONFIG_IFACE,
  CONNECT_RATE_LIMIT_PER_MINUTE,
  DBUS_ACCESS_POINT_IFACE,
  DBUS_DEVICE_IFACE,
  DBUS_IFACE,
  DBUS_METHOD_TIMEOUT_MS,
  DBUS_PATH,
  DBUS_PROPS_IFACE,
  DBUS_SERVICE,
  DBUS_SETTINGS_CONNECTION_IFACE,
  DBUS_SETTINGS_IFACE,
  DBUS_SETTINGS_PATH,
  DBUS_WIRELESS_IFACE,
  DEVICE_STATE_ACTIVATED,
  DEVICE_TYPE_ETHERNET,
  DEVICE_TYPE_VETH,
  DEVICE_TYPE_WIFI,
  WIRED_DEVICE_TYPES,
  SOCKET_GROUP,
  SOCKET_PATH,
};
