// Reads rooms and heaters from the Adax cloud API (read-only).
// Usage: node adax.mjs [--json]
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const envFile = fileURLToPath(new URL(".env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const API = process.env.ADAX_API_URL || "https://api-1.adax.no/client-api";
const { ADAX_CLIENT_ID, ADAX_CLIENT_SECRET } = process.env;

async function request(path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const hint = {
      400: "bad request (or wrong credentials, when logging in)",
      401: "invalid credentials",
      402: "request limit exceeded, wait a bit",
      403: "authorization expired",
    }[res.status];
    throw new Error(
      `${path} returned HTTP ${res.status}${hint ? `: ${hint}` : ""}`,
    );
  }
  return res.json();
}

async function getToken() {
  const { access_token } = await request("/auth/token", {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "password",
      username: ADAX_CLIENT_ID,
      password: ADAX_CLIENT_SECRET,
    }),
  });
  if (!access_token)
    throw new Error("Login response contained no access token");
  return access_token;
}

function getContent(token) {
  return request("/rest/v1/content/?withEnergy=1", {
    headers: { Authorization: `Bearer ${token}` },
  });
}

// The API reports hundredths of a degree and omits unknown values.
const celsius = (t) => (t == null ? "n/a" : `${(t / 100).toFixed(2)} °C`);
const heating = (on) => (on == null ? "unknown" : on ? "on" : "off");

function print({ rooms = [], devices = [] }) {
  if (!rooms.length) console.log("No rooms found on this account.");
  for (const room of rooms) {
    console.log(`${room.name} (room ${room.id})`);
    console.log(`  current: ${celsius(room.temperature)}`);
    console.log(`  target:  ${celsius(room.targetTemperature)}`);
    console.log(`  heating: ${heating(room.heatingEnabled)}`);
    for (const d of devices.filter((d) => d.roomId === room.id)) {
      const energy =
        d.energyWh == null ? "" : `, ${d.energyWh} Wh in the last hour`;
      console.log(`  heater:  ${d.name} (device ${d.id})${energy}`);
    }
  }
}

try {
  if (!ADAX_CLIENT_ID || !ADAX_CLIENT_SECRET) {
    throw new Error(
      "Set ADAX_CLIENT_ID and ADAX_CLIENT_SECRET in .env (see .env.example)",
    );
  }
  const content = await getContent(await getToken());
  if (process.argv.includes("--json"))
    console.log(JSON.stringify(content, null, 2));
  else print(content);
} catch (err) {
  console.error(
    `Error: ${err.message}${err.cause?.message ? ` (${err.cause.message})` : ""}`,
  );
  process.exitCode = 1;
}
