import type { API } from "homebridge";
import { AdaxPlatform, PLATFORM_NAME } from "./platform.js";

export default (api: API) => {
  api.registerPlatform(PLATFORM_NAME, AdaxPlatform);
};
