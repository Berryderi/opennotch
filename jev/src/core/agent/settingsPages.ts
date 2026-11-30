// open_settings' pages (brief more-tools item 9, 2026-11-25): a fixed table from a name the model picks to a fixed
// ms-settings: address, so no address ever comes from the model. Security and account pages (Windows Security,
// sign-in options, your info, other users, family) are left out: the agent never touches security settings or
// accounts. Pure.

export const SETTINGS_PAGES = {
  bluetooth: { uri: "ms-settings:bluetooth", label: "Bluetooth" },
  wifi: { uri: "ms-settings:network-wifi", label: "Wi-Fi" },
  network: { uri: "ms-settings:network-status", label: "Network" },
  vpn: { uri: "ms-settings:network-vpn", label: "VPN" },
  display: { uri: "ms-settings:display", label: "Display" },
  night_light: { uri: "ms-settings:nightlight", label: "Night light" },
  sound: { uri: "ms-settings:sound", label: "Sound" },
  notifications: { uri: "ms-settings:notifications", label: "Notifications" },
  windows_update: { uri: "ms-settings:windowsupdate", label: "Windows Update" },
  personalization: { uri: "ms-settings:personalization", label: "Personalization" },
  background: { uri: "ms-settings:personalization-background", label: "Background" },
  apps: { uri: "ms-settings:appsfeatures", label: "Installed apps" },
  default_apps: { uri: "ms-settings:defaultapps", label: "Default apps" },
  startup_apps: { uri: "ms-settings:startupapps", label: "Startup apps" },
  privacy: { uri: "ms-settings:privacy", label: "Privacy" },
  power: { uri: "ms-settings:powersleep", label: "Power" },
  battery: { uri: "ms-settings:batterysaver", label: "Battery" },
  storage: { uri: "ms-settings:storagesense", label: "Storage" },
  mouse: { uri: "ms-settings:mousetouchpad", label: "Mouse" },
  keyboard: { uri: "ms-settings:typing", label: "Typing" },
  printers: { uri: "ms-settings:printers", label: "Printers" },
  date_time: { uri: "ms-settings:dateandtime", label: "Date and time" },
  language: { uri: "ms-settings:regionlanguage", label: "Language" },
  about: { uri: "ms-settings:about", label: "About this PC" },
} as const satisfies Record<string, { uri: string; label: string }>;

export type SettingsPage = keyof typeof SETTINGS_PAGES;
export const SETTINGS_PAGE_NAMES = Object.keys(SETTINGS_PAGES) as SettingsPage[];
