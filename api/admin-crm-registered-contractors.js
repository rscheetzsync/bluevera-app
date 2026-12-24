
// api/admin-crm-registered-contractors.js
// Read-only registered contractor directory.

const clean = value => String(value ?? "").trim();

const respond = (res, status, body) =>
  res.status(status).json(body);

async function json(response) {
  return response.json().catch(() => null);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");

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

    const match = /^Bearer\s+(.+)$/i.exec(
      req.headers?.authorization || ""
    );

    if (!match) {
      return respond(res, 401, {
        ok: false,
        error: "Admin authentication required."
      });
    }

    // Verify authenticated user.

    const auth = await fetch(url + "/auth/v1/user", {
      headers: {
        apikey: key,
        Authorization: "Bearer " + match[1].trim()
      },
      signal: AbortSignal.timeout(10000)
    });

    const user = await json(auth);
    const email = clean(user?.email).toLowerCase();

    if (!auth.ok || !user?.id || !email) {
      return respond(res, 401, {
        ok: false,
        error: "Invalid or expired session."
      });
    }

    // Verify active CRM administrator.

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
      {
        headers,
        signal: AbortSignal.timeout(10000)
      }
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
      !admins[0]?.id ||
      admins[0].is_active !== true
    ) {
      return respond(res, 403, {
        ok: false,
        error: "Active CRM admin account required."
      });
    }

    // Retrieve registered contractors from public.contractors.
    // Do not retrieve passwords or authentication credentials.

    const baseFields =
      "id,business_name,contact_name,phone,email,service_area";

    const optionalFields = [
      "license_type",
      "license_number",
      "created_at"
    ];

    let fields = [
      baseFields,
      ...optionalFields
    ].join(",");

    const records = [];
    const pageSize = 500;

    let offset = 0;

    for (;;) {
      const params = new URLSearchParams({
        select: fields,
        order: "id.asc",
        limit: String(pageSize),
        offset: String(offset)
      });

      const opts = {
        headers: {
          ...headers,
          Prefer: "count=exact"
        },
        signal: AbortSignal.timeout(10000)
      };

      let response = await fetch(
        url + "/rest/v1/contractors?" + params,
        opts
      );

      let rows = await json(response);

      // Support databases without every optional column.

      while (
        offset === 0 &&
        !response.ok &&
        ["42703", "PGRST204"].includes(rows?.code)
      ) {
        const missing = optionalFields.find(
          field =>
            fields.split(",").includes(field) &&
            new RegExp(
              "\\b" + field + "\\b",
              "i"
            ).test(rows?.message || "")
        );

        if (!missing) break;

        fields = fields
          .split(",")
          .filter(field => field !== missing)
          .join(",");

        params.set("select", fields);

        response = await fetch(
          url + "/rest/v1/contractors?" + params,
          {
            ...opts,
            signal: AbortSignal.timeout(10000)
          }
        );

        rows = await json(response);
      }

      if (!response.ok || !Array.isArray(rows)) {
        return respond(res, 500, {
          ok: false,
          error: "Unable to load contractor registrations."
        });
      }

      for (const row of rows) {
        records.push({
          id: row.id,
          business_name: row.business_name || "",
          contact_name: row.contact_name || "",
          phone: row.phone || "",
          email: row.email || "",
          service_area: row.service_area || "",
          license_type: row.license_type || "",
          license_number: row.license_number || "",
          created_at: row.created_at || null
        });
      }

      offset += rows.length;

      const match = /\/(\d+)$/.exec(
        response.headers.get("content-range") || ""
      );

      const total = match ? Number(match[1]) : null;

      if (
        !rows.length ||
        (total !== null
          ? offset >= total
          : rows.length < pageSize)
      ) {
        break;
      }
    }

    return respond(res, 200, {
      ok: true,
      total: records.length,
      contractors: records
    });

  } catch (error) {
    console.error(
      "CRM contractor directory request failed:",
      error?.name || "Error"
    );

    return respond(res, 500, {
      ok: false,
      error: "Unable to load contractor registrations."
    });
  }
};
