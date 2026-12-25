import type {
  API,
  DynamicPlatformPlugin,
  Logging,
  PlatformAccessory,
  PlatformConfig,
} from "homebridge";
import { AdaxApi, AdaxError, type AdaxRoom } from "./adaxApi.js";
import { RoomThermostat } from "./roomThermostat.js";

export const PLUGIN_NAME = "homebridge-adax-heaters";
export const PLATFORM_NAME = "AdaxHeaters";

const MAX_BACKOFF_MS = 15 * 60_000;
const MIN_STALE_MS = 3 * 60_000;
// Deleting an accessory also deletes its Home automations, so be sure first.
const POLLS_BEFORE_REMOVAL = 3;

export class AdaxPlatform implements DynamicPlatformPlugin {
  private readonly accessories = new Map<string, PlatformAccessory>();
  private readonly thermostats = new Map<string, RoomThermostat>();
  private readonly missedPolls = new Map<string, number>();
  private readonly intervalMs: number;
  private adax!: AdaxApi;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private failures = 0;
  private lastSuccess = 0;

  constructor(
    private readonly log: Logging,
    config: PlatformConfig,
    private readonly api: API,
  ) {
    const seconds = Number(config.pollInterval) || 60;
    this.intervalMs = Math.min(Math.max(seconds, 30), 3600) * 1000;

    if (!config.clientId || !config.clientSecret) {
      log.error("Client ID and password are missing from the plugin settings.");
      return;
    }
    this.adax = new AdaxApi(String(config.clientId), String(config.clientSecret));

    api.on("didFinishLaunching", () => {
      // Restored rooms must work before (and without) a successful first poll.
      for (const accessory of this.accessories.values()) this.attach(accessory);
      void this.poll();
    });
    api.on("shutdown", () => {
      this.stopped = true;
      clearTimeout(this.timer);
    });
  }

  configureAccessory(accessory: PlatformAccessory) {
    this.accessories.set(accessory.UUID, accessory);
  }

  private async poll() {
    const startedAt = Date.now();
    let delay = this.intervalMs;
    try {
      const rooms = await this.adax.getRooms();
      if (this.stopped) return;
      if (this.failures > 0) this.log.info("Connection to Adax restored.");
      this.failures = 0;
      this.lastSuccess = Date.now();
      this.sync(rooms, startedAt);
    } catch (error) {
      if (this.stopped) return;
      this.failures++;
      // Rate limits and bad logins do not fix themselves by asking again soon.
      const { status } = error as AdaxError;
      const slowDown = status !== undefined && status < 500 ? 2 : 1;
      delay = Math.min(
        this.intervalMs * 2 ** Math.min(this.failures - 2 + slowDown, 10),
        Math.max(MAX_BACKOFF_MS, this.intervalMs),
      );
      this.log.warn(
        `${(error as Error).message}. Trying again in ${Math.round(delay / 1000)} s.`,
      );
      if (
        Date.now() - this.lastSuccess >
        Math.max(MIN_STALE_MS, this.intervalMs * 3)
      ) {
        for (const thermostat of this.thermostats.values()) {
          thermostat.markUnavailable();
        }
      }
    }
    this.timer = setTimeout(() => void this.poll(), delay);
  }

  private sync(rooms: AdaxRoom[], startedAt: number) {
    const seen = new Set<string>();
    for (const room of rooms) {
      const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${room.id}`);
      seen.add(uuid);
      let accessory = this.accessories.get(uuid);
      if (!accessory) {
        const name = room.name?.trim() || `Room ${room.id}`;
        accessory = new this.api.platformAccessory(name, uuid);
        accessory.context.roomId = room.id;
        this.accessories.set(uuid, accessory);
        this.attach(accessory).update(room, startedAt);
        this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [
          accessory,
        ]);
        this.log.info(`Added room: ${name}`);
      } else {
        this.thermostats.get(uuid)!.update(room, startedAt);
      }
    }
    this.removeMissing(seen);
  }

  private removeMissing(seen: Set<string>) {
    for (const [uuid, accessory] of this.accessories) {
      if (seen.has(uuid)) {
        this.missedPolls.delete(uuid);
        continue;
      }
      this.thermostats.get(uuid)?.markUnavailable();
      // An empty list is more likely an Adax hiccup than every room deleted.
      if (seen.size === 0) continue;
      const missed = (this.missedPolls.get(uuid) ?? 0) + 1;
      this.missedPolls.set(uuid, missed);
      if (missed < POLLS_BEFORE_REMOVAL) continue;
      this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [
        accessory,
      ]);
      this.accessories.delete(uuid);
      this.thermostats.delete(uuid);
      this.missedPolls.delete(uuid);
      this.log.info(`Removed room: ${accessory.displayName}`);
    }
  }

  private attach(accessory: PlatformAccessory): RoomThermostat {
    const thermostat = new RoomThermostat(
      this.api,
      this.log,
      this.adax,
      accessory,
    );
    this.thermostats.set(accessory.UUID, thermostat);
    return thermostat;
  }
}
