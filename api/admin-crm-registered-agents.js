
/* api/admin-crm-registered-agents.js */

const clean = value => String(value ?? "").trim();

const respond = (res, status, body) =>
  res.status(status).json(body);

async function json(response) {
  return response.json().catch(() => null);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");

    return respond(res, 405, {
      ok: false,
      error: "Method not allowed."
    });
  }

  try {
    const url = (
      process.env.SUPABASE_URL ||
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      ""
    ).replace(/\/$/, "");

    const key =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SERVICE_KEY ||
      process.env.SUPABASE_SECRET_KEY;

    if (!url || !key) {
      return respond(res, 500, {
        ok: false,
        error: "Server configuration is missing."
      });
    }

    // Verify authenticated user

    const match = /^Bearer\s+(.+)$/i.exec(
      req.headers.authorization || ""
    );

    if (!match) {
      return respond(res, 401, {
        ok: false,
        error: "Admin authentication required."
      });
    }

    const auth = await fetch(url + "/auth/v1/user", {
      headers: {
        apikey: key,
        Authorization: "Bearer " + match[1].trim()
      }
    });

    const user = await json(auth);
    const email = clean(user?.email).toLowerCase();

    if (!auth.ok || !user?.id || !email) {
      return respond(res, 401, {
        ok: false,
        error: "Invalid or expired session."
      });
    }

    // Verify active CRM administrator

    const headers = {
      apikey: key,
      Authorization: "Bearer " + key,
      Accept: "application/json"
    };

    const adminQuery = new URLSearchParams({
      email: "eq." + email,
      select: "id,is_active",
      limit: "1"
    });

    const adminResponse = await fetch(
      url + "/rest/v1/admin_users?" + adminQuery,
      { headers }
    );

    const admins = await json(adminResponse);

    if (!adminResponse.ok) {
      return respond(res, 500, {
        ok: false,
        error: "Unable to verify CRM access."
      });
    }

    if (
      !Array.isArray(admins) ||
      admins[0]?.is_active !== true
    ) {
      return respond(res, 403, {
        ok: false,
        error: "Active CRM admin account required."
      });
    }

    // Retrieve registered BlueVera agents.
    // Never retrieve passwords or authentication credentials.

    const records = [];
    const pageSize = 500;

    let fields =
      "id,agent_name,brokerage_name,phone,email,created_at";

    for (
      let offset = 0;
      ;
      offset += pageSize
    ) {
      const params = new URLSearchParams({
        select: fields,
        order: "id.asc",
        limit: String(pageSize),
        offset: String(offset)
      });

      let response = await fetch(
        url + "/rest/v1/agents?" + params,
        {
          headers: {
            ...headers,
            Prefer: "count=exact"
          }
        }
      );

      let rows = await json(response);

      // Support older schemas without created_at.

      if (
        offset === 0 &&
        !response.ok &&
        rows?.code === "42703" &&
        /created_at/i.test(rows.message || "")
      ) {
        fields =
          "id,agent_name,brokerage_name,phone,email";

        params.set("select", fields);

        response = await fetch(
          url + "/rest/v1/agents?" + params,
          {
            headers: {
              ...headers,
              Prefer: "count=exact"
            }
          }
        );

        rows = await json(response);
      }

      if (!response.ok || !Array.isArray(rows)) {
        return respond(res, 500, {
          ok: false,
          error: "Unable to load BlueVera registrations."
        });
      }

      for (const row of rows) {
        records.push({
          id: row.id,
          agent_name: row.agent_name || "",
          brokerage_name: row.brokerage_name || "",
          phone: row.phone || "",
          email: row.email || "",
          created_at: row.created_at || null
        });
      }

      if (rows.length < pageSize) break;
    }

    return respond(res, 200, {
      ok: true,
      agents: records
    });

  } catch (error) {
    console.error(
      "CRM registration directory request failed:",
      error?.name || "Error"
    );

    return respond(res, 500, {
      ok: false,
      error: "Unable to load BlueVera registrations."
    });
  }
};
