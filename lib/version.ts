import packageInfo from "../package.json";

// One release number for the site, MCP server and review card.
export const APP_VERSION = packageInfo.version;
export const APP_RELEASE = `v${APP_VERSION.split(".")[1]}`;
