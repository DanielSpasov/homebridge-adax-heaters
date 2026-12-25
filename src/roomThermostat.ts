import type {
  API,
  CharacteristicValue,
  Logging,
  PlatformAccessory,
  Service,
} from "homebridge";
import type { AdaxApi, AdaxRoom } from "./adaxApi.js";

const MIN_TARGET = 5;
const MAX_TARGET = 35;
// Scenes set mode and temperature separately; send them to Adax as one change.
const WRITE_DELAY_MS = 300;

interface State {
  current?: number;
  target?: number;
  heating?: boolean;
}

export class RoomThermostat {
  private readonly service: Service;
  private readonly roomId: number;
  /** Undefined while there is no trustworthy reading from Adax. */
  private state?: State;
  private wanted: Pick<State, "target" | "heating"> = {};
  private pendingWrite?: Promise<void>;
  private lastWrite: Promise<unknown> = Promise.resolve();
  private lastWriteAt = 0;

  constructor(
    private readonly api: API,
    private readonly log: Logging,
    private readonly adax: AdaxApi,
    private readonly accessory: PlatformAccessory,
  ) {
    const { Service, Characteristic: C } = api.hap;
    this.roomId = accessory.context.roomId;

    accessory
      .getService(Service.AccessoryInformation)!
      .setCharacteristic(C.Manufacturer, "Adax")
      .setCharacteristic(C.Model, "Adax room")
      .setCharacteristic(C.SerialNumber, String(this.roomId));

    this.service =
      accessory.getService(Service.Thermostat) ??
      accessory.addService(Service.Thermostat, accessory.displayName);

    this.service
      .getCharacteristic(C.CurrentTemperature)
      .onGet(() => this.read(this.state?.current));
    this.service
      .getCharacteristic(C.TargetTemperature)
      .setProps({ minValue: MIN_TARGET, maxValue: MAX_TARGET, minStep: 0.5 })
      .onGet(() => this.read(this.targetForDisplay()))
      .onSet((value) => this.write({ target: value as number }));
    this.service
      .getCharacteristic(C.CurrentHeatingCoolingState)
      .onGet(() => this.read(this.activity()));
    this.service
      .getCharacteristic(C.TargetHeatingCoolingState)
      .setProps({
        validValues: [
          C.TargetHeatingCoolingState.OFF,
          C.TargetHeatingCoolingState.HEAT,
        ],
      })
      .onGet(() => this.read(this.mode()))
      .onSet((value) =>
        this.write({ heating: value === C.TargetHeatingCoolingState.HEAT }),
      );
  }

  /** `requestedAt` is when the poll that produced this reading started. */
  update(room: AdaxRoom, requestedAt: number) {
    const current = toCelsius(room.temperature);
    if (this.state && (this.pendingWrite || requestedAt <= this.lastWriteAt)) {
      // This answer may predate the user's change; only trust the measurement.
      this.state.current = current;
    } else {
      const target = toCelsius(room.targetTemperature);
      this.state = {
        current,
        target,
        heating: room.heatingEnabled ?? undefined,
      };
      if (target !== undefined && room.heatingEnabled) {
        this.accessory.context.lastTarget = target;
      }
    }
    this.publish();
  }

  markUnavailable() {
    this.state = undefined;
    this.publish();
  }

  private write(change: Pick<State, "target" | "heating">): Promise<void> {
    Object.assign(this.wanted, change);
    if (!this.pendingWrite) {
      const delay = new Promise((resolve) =>
        setTimeout(resolve, WRITE_DELAY_MS),
      );
      this.pendingWrite = Promise.all([delay, this.lastWrite]).then(() =>
        this.flush(),
      );
      this.lastWrite = this.pendingWrite.catch(() => {});
    }
    return this.pendingWrite;
  }

  private async flush() {
    const { wanted } = this;
    this.wanted = {};
    // Changes arriving from here on belong to the next request.
    this.pendingWrite = undefined;
    try {
      const heating = wanted.heating ?? this.state?.heating;
      if (heating === undefined) throw new Error("the room's state is unknown");
      const target = wanted.target ?? this.targetForDisplay();

      // Adax ignores the target while heating is off, so it is kept for later.
      if (heating || wanted.heating !== undefined) {
        this.lastWriteAt = Infinity;
        try {
          await this.adax.setRoom({
            id: this.roomId,
            heatingEnabled: heating,
            ...(heating &&
              target !== undefined && {
                targetTemperature: Math.round(target * 100),
              }),
          });
        } finally {
          this.lastWriteAt = Date.now();
        }
        this.log.info(
          `${this.accessory.displayName}: ${heating ? `heating to ${target ?? "?"} °C` : "off"}`,
        );
      }
      if (wanted.target !== undefined) {
        this.accessory.context.lastTarget = wanted.target;
      }
      if (this.state) Object.assign(this.state, { heating, target });
      this.publish();
    } catch (error) {
      this.log.error(
        `${this.accessory.displayName}: change failed: ${(error as Error).message}`,
      );
      // Put the real values back in the Home app.
      this.publish();
      throw this.unavailable();
    }
  }

  private targetForDisplay(): number | undefined {
    const { lastTarget } = this.accessory.context;
    if (!this.state) return lastTarget;
    if (this.state.heating) return this.state.target ?? lastTarget;
    // While off there may be no target at all, but HomeKit insists on one.
    return lastTarget ?? this.state.target ?? MIN_TARGET;
  }

  private mode(): number | undefined {
    const { OFF, HEAT } = this.api.hap.Characteristic.TargetHeatingCoolingState;
    if (this.state?.heating === undefined) return undefined;
    return this.state.heating ? HEAT : OFF;
  }

  /** Adax does not report power draw, so this is inferred. */
  private activity(): number | undefined {
    const { OFF, HEAT } = this.api.hap.Characteristic.CurrentHeatingCoolingState;
    const { heating, current, target } = this.state ?? {};
    if (heating === undefined) return undefined;
    if (!heating) return OFF;
    if (current === undefined || target === undefined) return undefined;
    return current < target ? HEAT : OFF;
  }

  private read(value: number | undefined): CharacteristicValue {
    if (!this.state || value === undefined) throw this.unavailable();
    return value;
  }

  private publish() {
    const C = this.api.hap.Characteristic;
    const values = [
      [C.CurrentTemperature, this.state?.current],
      [C.TargetTemperature, this.state && this.targetForDisplay()],
      [C.TargetHeatingCoolingState, this.mode()],
      [C.CurrentHeatingCoolingState, this.activity()],
    ] as const;
    for (const [characteristic, value] of values) {
      if (value === undefined) {
        this.service.updateCharacteristic(characteristic, this.unavailable());
      } else {
        this.service.updateCharacteristic(characteristic, value);
      }
    }
  }

  private unavailable() {
    const { HapStatusError, HAPStatus } = this.api.hap;
    return new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }
}

function toCelsius(hundredths?: number | null): number | undefined {
  return hundredths == null ? undefined : hundredths / 100;
}
