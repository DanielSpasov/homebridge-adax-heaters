// Drives the platform against Homebridge's real API object and a fake Adax.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import { startFakeAdax } from "./fakeAdax.mjs";
import { AdaxPlatform } from "../dist/platform.js";

const { HomebridgeAPI } = await import(
  pathToFileURL("node_modules/homebridge/dist/api.js").href
);
const realSetTimeout = globalThis.setTimeout;
const sleep = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));

let adax, api, logs, polls, registered, removed;

beforeEach(async () => {
  adax = await startFakeAdax();
  process.env.ADAX_API_URL = adax.url;
  logs = [];
  registered = [];
  removed = [];
  polls = [];
  // Capture poll timers (30 s and up) so tests decide when they fire.
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (ms >= 30_000) return void polls.push({ fn, ms });
    return realSetTimeout(fn, ms, ...rest);
  };
});

afterEach(() => {
  api.signalShutdown();
  globalThis.setTimeout = realSetTimeout;
  adax.close();
});

async function start({ restored = [], secret = "s&cret=1" } = {}) {
  api = new HomebridgeAPI();
  api.registerPlatformAccessories = (_p, _n, list) => registered.push(...list);
  api.unregisterPlatformAccessories = (_p, _n, list) => removed.push(...list);
  const log = Object.fromEntries(
    ["info", "warn", "error", "debug"].map((level) => [
      level,
      (message) => logs.push(`${level}: ${message}`),
    ]),
  );
  const config = { platform: "AdaxHeaters", clientId: 7, clientSecret: secret };
  const platform = new AdaxPlatform(log, config, api);
  for (const accessory of restored) platform.configureAccessory(accessory);
  api.signalFinished();
  await pollDone();
}

async function pollDone() {
  for (let i = 0; i < 400 && !polls.length; i++) await sleep(5);
  assert.ok(polls.length, "the poll never finished");
}

async function nextPoll() {
  const { fn, ms } = polls.shift();
  fn();
  await pollDone();
  return ms;
}

const characteristic = (name, index = 0) =>
  registered[index]
    .getService(api.hap.Service.Thermostat)
    .getCharacteristic(api.hap.Characteristic[name]);
const get = async (name, index) => {
  const value = await characteristic(name, index).handleGetRequest();
  return Math.round(value * 100) / 100; // HAP rounding leaves float noise
};
const set = (name, value) => characteristic(name).handleSetRequest(value);
const noResponse = (name) => assert.rejects(get(name), (e) => (e.hapStatus ?? e) === -70402);

test("shows each room and keeps following Adax", async () => {
  await start();
  assert.equal(registered.length, 2);
  assert.equal(await get("CurrentTemperature"), 19.6);
  assert.equal(await get("TargetTemperature"), 20);
  assert.equal(await get("CurrentHeatingCoolingState", 0), 1);
  assert.equal(await get("CurrentHeatingCoolingState", 1), 0);

  adax.rooms[0].temperature = 2150;
  await nextPoll();
  assert.equal(await get("CurrentTemperature"), 21.5);
  assert.equal(registered.length, 2);
});

test("restored rooms keep updating after a restart", async () => {
  await start();
  const restored = [...registered];
  api.signalShutdown();
  polls.length = 0;
  adax.rooms[0].temperature = 1800;
  await start({ restored });
  assert.equal(registered.length, 2);
  assert.equal(await get("CurrentTemperature"), 18);
});

test("combines mode and temperature into one command", async () => {
  await start();
  await Promise.all([set("TargetHeatingCoolingState", 1), set("TargetTemperature", 22.5)]);
  assert.deepEqual(adax.commands, [
    { id: 101, heatingEnabled: true, targetTemperature: 2250 },
  ]);
  assert.equal(await get("TargetTemperature"), 22.5);
});

test("quick successive changes arrive in order", async () => {
  await start();
  const first = set("TargetTemperature", 21);
  await sleep(320);
  await Promise.all([first, set("TargetTemperature", 23)]);
  assert.deepEqual(adax.commands.map((c) => c.targetTemperature), [2100, 2300]);
});

test("a target chosen while off is applied when turned on", async () => {
  await start();
  await set("TargetHeatingCoolingState", 0);
  await set("TargetTemperature", 18);
  assert.deepEqual(adax.commands, [{ id: 101, heatingEnabled: false }]);
  await nextPoll();
  assert.equal(await get("TargetTemperature"), 18);
  await set("TargetHeatingCoolingState", 1);
  assert.deepEqual(adax.commands[1], { id: 101, heatingEnabled: true, targetTemperature: 1800 });
});

test("reports a rejected change and keeps the real value", async () => {
  await start();
  adax.controlStatus = "NoAccess";
  await assert.rejects(set("TargetTemperature", 25));
  assert.equal(await get("TargetTemperature"), 20);
  assert.ok(logs.some((l) => l.includes("NoAccess")));
});

test("a missing temperature is No Response, not zero", async () => {
  await start();
  delete adax.rooms[0].temperature;
  await nextPoll();
  await noResponse("CurrentTemperature");
  assert.equal(await get("TargetTemperature"), 20);
});

test("logs in again when the token is rejected", async () => {
  await start();
  adax.validToken = "expired";
  await nextPoll();
  assert.equal(adax.logins, 2);
  assert.ok(!logs.some((l) => l.startsWith("warn")));
});

test("backs off when limited, then shows No Response, then recovers", async (t) => {
  await start();
  adax.fail = 402;
  assert.equal(await nextPoll(), 60_000);
  assert.equal(polls[0].ms, 120_000);
  assert.equal(await get("CurrentTemperature"), 19.6);

  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now + 10 * 60_000);
  await nextPoll();
  assert.equal(polls[0].ms, 240_000);
  await noResponse("CurrentTemperature");

  clock.mock.restore();
  adax.fail = 0;
  await nextPoll();
  assert.equal(await get("CurrentTemperature"), 19.6);
  assert.equal(polls[0].ms, 60_000);
});

test("explains a bad login without leaking the password", async () => {
  await start({ secret: "wrong-pass" });
  assert.ok(logs.some((l) => l.includes("check the client ID and password")));
  assert.ok(!logs.some((l) => l.includes("wrong-pass")));
});

test("removes a room only after repeated absence", async () => {
  await start();
  const [room] = adax.rooms.splice(0, 1);
  await nextPoll();
  await nextPoll();
  assert.equal(removed.length, 0);
  await nextPoll();
  assert.equal(removed.length, 1);
  assert.equal(removed[0].context.roomId, room.id);

  adax.rooms = [];
  for (let i = 0; i < 4; i++) await nextPoll();
  assert.equal(removed.length, 1);
});
