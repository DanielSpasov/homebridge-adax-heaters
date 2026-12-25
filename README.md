# Adax Heaters for Homebridge

Shows and controls Adax WiFi heaters in Apple Home, with one thermostat per Adax room.

This is an early version and is not affiliated with or endorsed by Adax. It uses
the [Adax cloud API](https://adax.no/en/wi-fi/api-development/), so it needs an
internet connection and heaters set up in the Adax WiFi app.

## Install

In the Homebridge UI, open **Plugins**, search for "Adax Heaters" and install
`homebridge-adax-heaters`. Then fill in the plugin's settings, which explain where
to find your Adax client ID and password, and restart Homebridge.

## Try it separately

Fill in `.env` (see `.env.example`), then run `npm run dev`. This starts a second
Homebridge named "Adax Test" with its own pairing code. It controls the real heaters.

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
