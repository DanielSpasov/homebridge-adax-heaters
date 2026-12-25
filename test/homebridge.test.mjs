// Loads the plugin in a real Homebridge process, connected to a fake Adax.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startFakeAdax } from "./fakeAdax.mjs";

const PORT = 51897;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("works in Homebridge, including after a restart", { timeout: 120_000 }, async (t) => {
  const adax = await startFakeAdax();
  const storage = mkdtempSync(join(tmpdir(), "adax-homebridge-"));
  let child;
  let output = "";
  t.after(async () => {
    await stop();
    adax.close();
    rmSync(storage, { recursive: true, force: true });
  });
  writeFileSync(
    join(storage, "config.json"),
    JSON.stringify({
      bridge: {
        name: "Adax CI",
        username: "0E:AD:A0:00:00:02",
        port: PORT,
        pin: "135-79-246",
        bind: ["127.0.0.1"],
      },
      platforms: [
        { platform: "AdaxHeaters", clientId: "7", clientSecret: "s&cret=1", pollInterval: 30 },
      ],
    }),
  );

  function launch() {
    child = spawn(
      process.execPath,
      [
        "node_modules/homebridge/bin/homebridge.js",
        "-I", "-Q", "-U", storage, "-P", process.cwd(), "--strict-plugin-resolution",
      ],
      { env: { ...process.env, ADAX_API_URL: adax.url } },
    );
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
  }
  async function stop() {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGTERM");
    await exited;
  }
  async function room(name) {
    const res = await fetch(`http://127.0.0.1:${PORT}/accessories`);
    const { accessories } = await res.json();
    for (const { aid, services } of accessories) {
      const values = services.flatMap((s) => s.characteristics);
      if (!values.some((c) => c.value === name)) continue;
      const find = (type) => values.find((c) => c.type === type);
      return { aid, current: find("11")?.value, target: find("35") };
    }
  }
  async function until(name, current, ms) {
    const deadline = Date.now() + ms;
    let seen;
    while (Date.now() < deadline) {
      seen = await room(name).catch(() => undefined);
      if (seen?.current === current) return seen;
      await sleep(250);
    }
    assert.fail(`${name} is ${JSON.stringify(seen)}, wanted ${current}\n${output}`);
  }

  launch();
  const { aid, target } = await until("Спалня", 19.6, 20_000);
  assert.equal(target.value, 20);
  const res = await fetch(`http://127.0.0.1:${PORT}/characteristics`, {
    method: "PUT",
    headers: { "Content-Type": "application/hap+json", Authorization: "135-79-246" },
    body: JSON.stringify({ characteristics: [{ aid, iid: target.iid, value: 21.5 }] }),
  });
  assert.ok(res.ok, `write failed: ${res.status}\n${output}`);
  assert.equal(adax.rooms[0].targetTemperature, 2150);

  await stop();
  adax.rooms[0].temperature = 2000;
  launch();
  await until("Спалня", 20, 20_000);
  adax.rooms[0].temperature = 2100;
  await until("Спалня", 21, 40_000);
  assert.doesNotMatch(output, /plugin.*(warn|error)|characteristic.*(invalid|illegal)/i);
  t.diagnostic(output);
});
