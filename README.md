# Adax Heaters for Homebridge

Shows and controls Adax WiFi heaters in Apple Home, with one thermostat per Adax room.

This is an early version and is not affiliated with or endorsed by Adax. It uses
the [Adax cloud API](https://adax.no/en/wi-fi/api-development/), so it needs an
internet connection and heaters set up in the Adax WiFi app.

## Try it separately

Fill in `.env` (see `.env.example`), then run `npm run dev`. This starts a second
Homebridge named "Adax Test" with its own pairing code. It controls the real heaters.

## Install in your main Homebridge

Run `npm pack` and copy the `.tgz` file to the Homebridge machine. Install it with
npm into the folder that machine uses for plugins; on Raspberry Pi and Debian
installs that is normally `/var/lib/homebridge`:

    npm --prefix /var/lib/homebridge install /var/lib/homebridge/homebridge-adax-heaters-0.1.0.tgz

Keep the `.tgz` there, since npm refers back to it. `hb-service add` does not work
here: it only installs plugins published on npm. Then fill in the plugin's
settings and restart Homebridge.

## Good to know

- Readings refresh every 60 seconds by default.
- A change made in Home reaches Adax within seconds, but the heater can take a few
  minutes to follow, depending on your network.
- "No Response" means there is no recent reading from Adax.
- Adax does not report power draw, so "heating" means the room is below its target.
- A target set while heating is off is applied when it is turned on again.

`npm test` uses a fake Adax server, never the real heaters.

## License

MIT
