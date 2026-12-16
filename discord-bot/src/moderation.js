export class ModerationClient {
  constructor({ baseUrl, moderationToken, publishToken, fetchImpl = fetch }) {
    this.baseUrl = String(baseUrl || "").replace(/\/+$/, "");
    this.moderationToken = moderationToken || "";
    this.publishToken = publishToken || "";
    this.fetchImpl = fetchImpl;
  }

  async moderate(text) {
    if (!this.baseUrl || !this.moderationToken) throw new Error("MOTD moderation API is not configured.");
    return this.#post("/v1/motd/moderate", text, this.moderationToken);
  }

  async publish(text, approvedBy) {
    if (!this.baseUrl || !this.publishToken) throw new Error("MOTD publishing API is not configured.");
    return this.#post("/v1/motd/publish", text, this.publishToken, { approvedBy });
  }

  async #post(endpoint, text, token, extra = {}) {
    const response = await this.fetchImpl(this.baseUrl + endpoint, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json"
      },
      body: JSON.stringify({ text, ...extra }),
      signal: AbortSignal.timeout(20_000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.error || `Moderation service returned HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return body;
  }
}
