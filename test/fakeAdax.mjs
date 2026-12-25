import http from "node:http";

/** An in-memory Adax cloud. Set `fail` to an HTTP status to break it. */
export async function startFakeAdax() {
  const adax = {
    fail: 0,
    logins: 0,
    reads: 0,
    validToken: "",
    commands: [],
    controlStatus: "OK",
    rooms: [
      { id: 101, name: "Спалня", heatingEnabled: true, targetTemperature: 2000, temperature: 1964 },
      { id: 102, name: "Хол", heatingEnabled: true, targetTemperature: 2000, temperature: 2012 },
    ],
  };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const reply = (status, data) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (adax.fail) return reply(adax.fail, {});
    if (req.url === "/auth/token") {
      const form = new URLSearchParams(body);
      if (form.get("password") !== "s&cret=1") return reply(400, {});
      adax.validToken = `token${++adax.logins}`;
      return reply(200, { access_token: adax.validToken });
    }
    if (req.headers.authorization !== `Bearer ${adax.validToken}`) {
      return reply(401, {});
    }
    if (req.url === "/rest/v1/content/") {
      adax.reads++;
      return reply(200, { rooms: adax.rooms });
    }
    const { rooms } = JSON.parse(body);
    adax.commands.push(...rooms);
    if (adax.controlStatus === "OK") {
      for (const { id, ...change } of rooms) {
        Object.assign(adax.rooms.find((r) => r.id === id), change);
      }
    }
    reply(200, {
      rooms: rooms.map(({ id }) => ({ id, status: adax.controlStatus })),
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  adax.url = `http://127.0.0.1:${server.address().port}`;
  adax.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return adax;
}
