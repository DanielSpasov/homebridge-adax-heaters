const DEFAULT_API_URL = "https://api-1.adax.no/client-api";
// HomeKit gives up on a write after about 9 seconds.
const TIMEOUT_MS = 8_000;

/** Temperatures are in hundredths of a degree Celsius. */
export interface AdaxRoom {
  id: number;
  name?: string;
  heatingEnabled?: boolean | null;
  targetTemperature?: number | null;
  temperature?: number | null;
}

export interface RoomCommand {
  id: number;
  heatingEnabled: boolean;
  targetTemperature?: number;
}

export class AdaxError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export class AdaxApi {
  private token?: { value: string; expiresAt: number };
  private login?: Promise<string>;

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly baseUrl = process.env.ADAX_API_URL || DEFAULT_API_URL,
  ) {}

  async getRooms(): Promise<AdaxRoom[]> {
    const content = (await this.authorized("/rest/v1/content/")) as {
      rooms?: AdaxRoom[];
    };
    if (!Array.isArray(content?.rooms)) {
      throw new AdaxError("Adax returned a response without a room list");
    }
    return content.rooms;
  }

  async setRoom(command: RoomCommand): Promise<void> {
    const result = (await this.authorized("/rest/v1/control/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rooms: [command] }),
    })) as { rooms?: { id: number; status: string }[] };
    // Adax can answer HTTP 200 and still reject the change for the room.
    const status = result?.rooms?.find((r) => r.id === command.id)?.status;
    if (status !== "OK") {
      throw new AdaxError(`Adax rejected the change (${status ?? "no status"})`);
    }
  }

  private async authorized(path: string, init: RequestInit = {}) {
    const send = async () =>
      this.request(path, {
        ...init,
        headers: {
          ...init.headers,
          Authorization: `Bearer ${await this.getToken()}`,
        },
      });
    const hadToken = this.token !== undefined;
    try {
      return await send();
    } catch (error) {
      const rejected =
        error instanceof AdaxError &&
        (error.status === 401 || error.status === 403);
      if (!rejected || !hadToken) throw error;
      this.token = undefined;
      return send();
    }
  }

  private async getToken(): Promise<string> {
    if (this.token && Date.now() < this.token.expiresAt) return this.token.value;
    this.login ??= this.requestToken().finally(() => (this.login = undefined));
    return this.login;
  }

  private async requestToken(): Promise<string> {
    let data;
    try {
      data = (await this.request("/auth/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "password",
          username: this.clientId,
          password: this.clientSecret,
        }),
      })) as { access_token?: string; expires_in?: number };
    } catch (error) {
      if (
        error instanceof AdaxError &&
        (error.status === 400 || error.status === 401)
      ) {
        throw new AdaxError(
          "Adax login failed, check the client ID and password",
          error.status,
        );
      }
      throw error;
    }
    if (!data?.access_token) {
      throw new AdaxError("Adax login returned no access token");
    }
    // Without a stated lifetime, keep the token until Adax rejects it.
    const expiresAt = data.expires_in
      ? Date.now() + (data.expires_in - 60) * 1000
      : Infinity;
    this.token = { value: data.access_token, expiresAt };
    return data.access_token;
  }

  private async request(path: string, init: RequestInit): Promise<unknown> {
    let response;
    try {
      response = await fetch(this.baseUrl + path, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const { message, cause } = error as Error;
      const detail = cause instanceof Error ? cause.message : message;
      throw new AdaxError(`Could not reach Adax: ${detail}`);
    }
    if (!response.ok) {
      const reason =
        response.status === 402 ? "request limit exceeded" : "request failed";
      throw new AdaxError(
        `Adax ${reason} (HTTP ${response.status})`,
        response.status,
      );
    }
    try {
      return await response.json();
    } catch {
      throw new AdaxError("Adax returned an unreadable response");
    }
  }
}
