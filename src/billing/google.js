const crypto = require("node:crypto");
const { fail } = require("./domain");
const scopes =
  "https://www.googleapis.com/auth/androidpublisher https://www.googleapis.com/auth/pubsub";
const createGoogleClient = ({
  fetcher = (...args) => fetch(...args),
  env = process.env,
  now = Date.now,
} = {}) => {
  let cached;
  const accessToken = async () => {
    if (cached?.until > now()) return cached.token;
    if (
      !env.PLAY_SERVICE_ACCOUNT_EMAIL ||
      !env.PLAY_SERVICE_ACCOUNT_PRIVATE_KEY
    )
      fail("Google billing credentials are not configured", 503);
    const iat = Math.floor(now() / 1000);
    const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
    const body = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
      iss: env.PLAY_SERVICE_ACCOUNT_EMAIL,
      scope: scopes,
      aud: "https://oauth2.googleapis.com/token",
      iat,
      exp: iat + 3600,
    })}`;
    const signature = crypto
      .sign(
        "RSA-SHA256",
        Buffer.from(body),
        env.PLAY_SERVICE_ACCOUNT_PRIVATE_KEY.replace(/\\n/g, "\n")
      )
      .toString("base64url");
    const response = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${body}.${signature}`,
      }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    if (!response.ok || !data.access_token)
      fail("Google billing authentication failed", 503);
    cached = {
      token: data.access_token,
      until: now() + (data.expires_in - 120) * 1000,
    };
    return cached.token;
  };
  const request = async (url, method = "GET", body) => {
    const response = await fetcher(url, {
      method,
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    });
    const data =
      response.status === 204 ? {} : await response.json().catch(() => ({}));
    if (!response.ok) {
      const e = new Error("Google billing request failed");
      e.status = 502;
      e.remoteStatus = response.status;
      throw e;
    }
    return data;
  };
  const root = () =>
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      env.PLAY_PACKAGE_NAME || "com.eldara"
    )}`;
  return {
    catalog: (product) =>
      request(`${root()}/subscriptions/${encodeURIComponent(product)}`),
    order: (id) => request(`${root()}/orders/${encodeURIComponent(id)}`),
    purchase: (token) =>
      request(
        `${root()}/purchases/subscriptionsv2/tokens/${encodeURIComponent(
          token
        )}`
      ),
    acknowledge: (product, token) =>
      request(
        `${root()}/purchases/subscriptions/${encodeURIComponent(
          product
        )}/tokens/${encodeURIComponent(token)}:acknowledge`,
        "POST",
        {}
      ),
    report: (id, body) =>
      request(
        `${root()}/externalTransactions?externalTransactionId=${encodeURIComponent(
          id
        )}`,
        "POST",
        body
      ),
    reported: (id) =>
      request(`${root()}/externalTransactions/${encodeURIComponent(id)}`),
    refund: (id, amount) =>
      request(
        `${root()}/externalTransactions/${encodeURIComponent(id)}:refund`,
        "POST",
        amount
      ),
    pull: () =>
      request(
        `https://pubsub.googleapis.com/v1/${env.PLAY_RTDN_SUBSCRIPTION}:pull`,
        "POST",
        { maxMessages: 20 }
      ),
    ackMessages: (ackIds) =>
      request(
        `https://pubsub.googleapis.com/v1/${env.PLAY_RTDN_SUBSCRIPTION}:acknowledge`,
        "POST",
        { ackIds }
      ),
  };
};
module.exports = { createGoogleClient };
