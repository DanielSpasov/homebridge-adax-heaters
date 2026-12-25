// Runs a separate Homebridge with only this plugin, using the login in .env.
// It is connected to the real heaters: changes made in Home are applied.
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const path = (p) => fileURLToPath(new URL(p, import.meta.url));
process.loadEnvFile(path(".env"));

const storage = path(".homebridge-dev");
mkdirSync(storage, { recursive: true, mode: 0o700 });
const config = {
  bridge: {
    name: "Adax Test",
    username: "0E:AD:A0:00:00:01",
    port: 51899,
    pin: "246-81-357",
  },
  platforms: [
    {
      platform: "AdaxHeaters",
      name: "Adax Heaters",
      clientId: process.env.ADAX_CLIENT_ID,
      clientSecret: process.env.ADAX_CLIENT_SECRET,
    },
  ],
};
writeFileSync(`${storage}/config.json`, JSON.stringify(config, null, 2));
chmodSync(`${storage}/config.json`, 0o600);

const homebridge = spawn(
  process.execPath,
  [
    path("node_modules/homebridge/bin/homebridge.js"),
    "-U", storage,
    "-P", path("."),
    "--strict-plugin-resolution",
  ],
  { stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => homebridge.kill(signal));
}
homebridge.on("exit", (code) => process.exit(code ?? 0));
