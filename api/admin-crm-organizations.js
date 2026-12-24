
// api/admin-crm-organizations.js

const TABLE = "crm_organizations";

const CATEGORIES = new Set([
  "real-estate-associations",
  "trade-associations",
  "business-associations",
  "networking-groups"
]);

const STATUSES = new Set([
  "new_contact",
  "contacted",
  "interested",
  "presentation_scheduled",
  "pilot",
  "negotiating",
  "signed",
  "closed"
]);

const fields = [
  "category",
  "name",
  "specialty",
  "contact_name",
  "contact_title",
  "email",
  "phone",
  "website",
  "city",
  "state",
  "member_count",
  "status",
  "potential_monthly_revenue",
  "last_contact_at",
  "next_follow_up_at",
  "meeting_at",
  "source",
  "notes"
];

const SELECT = [
  "id",
  "assigned_user_id",
  ...fields,
  "created_at",
  "updated_at"
].join(",");

const clean = value =>
  typeof value === "string" ? value.trim() : "";

const send = (res, status, body) =>
  res.status(status).json(body);

const read = response =>
  response.json().catch(() => null);

function sanitize(body, creating) {
  const out = {};

  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) {
      continue;
    }

    const raw = body[field];

    if (
      field === "member_count" ||
      field === "potential_monthly_revenue"
    ) {
      if (raw === null || raw === "") {
        out[field] = null;
        continue;
      }

      if (
        !["string", "number"].includes(typeof raw) ||
        (
          typeof raw === "string" &&
          !/^\d+(?:\.\d{1,2})?$/.test(raw.trim())
        )
      ) {
        throw new Error("Invalid " + field + ".");
      }

      const n = Number(raw);

      if (
        !Number.isFinite(n) ||
        n < 0 ||
        (
          field === "member_count" &&
          (!Number.isInteger(n) || n > 2147483647)
        ) ||
        (
          field === "potential_monthly_revenue" &&
          (
            n > 9999999999.99 ||
            Math.abs(n * 100 - Math.round(n * 100)) > 0.001
          )
        )
      ) {
        throw new Error("Invalid " + field + ".");
      }

      out[field] = n;
      continue;
    }

    if (raw !== null && typeof raw !== "string") {
      throw new Error("Invalid " + field + ".");
    }

    const value = clean(raw);

    if (value.length > (field === "notes" ? 20000 : 500)) {
      throw new Error("Value too long: " + field + ".");
    }

    if (field.endsWith("_at") && value) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error("Enter a valid date.");
      }

      const d = new Date(value + "T00:00:00Z");

      if (
        !Number.isFinite(d.getTime()) ||
        d.toISOString().slice(0, 10) !== value
      ) {
        throw new Error("Enter a valid date.");
      }
    }

    out[field] =
      field === "email"
        ? value.toLowerCase() || null
        : value || null;
  }

  if (creating) {
    out.status = out.status || "new_contact";
  }

  if ((creating || "name" in out) && !out.name) {
    throw new Error("Organization name is required.");
  }

  if (
    (creating || "category" in out) &&
    !CATEGORIES.has(out.category)
  ) {
    throw new Error("Invalid organization category.");
  }

  if ("status" in out && !STATUSES.has(out.status)) {
    throw new Error("Invalid partnership stage.");
  }

  if (
    out.email &&
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)
  ) {
    throw new Error("Enter a valid email address.");
  }

  return out;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Allow", "GET, POST, PATCH");

  if (!["GET", "POST", "PATCH"].includes(req.method)) {
    return send(res, 405, {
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
      return send(res, 500, {
        ok: false,
        error: "Supabase configuration is missing."
      });
    }

    const token = /^Bearer\s+(.+)$/i.exec(
      String(req.headers?.authorization || "")
    )?.[1]?.trim();

    if (!token) {
      return send(res, 401, {
        ok: false,
        error: "Sign in to the CRM."
      });
    }

    // Authenticate the logged-in CRM user.

    const authResponse = await fetch(
      url + "/auth/v1/user",
      {
        headers: {
          apikey: key,
          Authorization: "Bearer " + token
        },
        signal: AbortSignal.timeout(10000)
      }
    );

    const auth = await read(authResponse);
    const email = clean(auth?.email).toLowerCase();

    if (!authResponse.ok || !auth?.id || !email) {
      return send(res, 401, {
        ok: false,
        error: "Invalid or expired admin session."
      });
    }

    const headers = {
      apikey: key,
      Authorization: "Bearer " + key,
      Accept: "application/json"
    };

    const db = (table, params, options = {}) =>
      fetch(
        url +
        "/rest/v1/" +
        table +
        (params ? "?" + params.toString() : ""),
        {
          ...options,
          signal: AbortSignal.timeout(10000),
          headers: {
            ...headers,
            ...options.headers
          }
        }
      );

    // Verify active administrator access.

    const ar = await db(
      "admin_users",
      new URLSearchParams({
        email: "eq." + email,
        select:
          "id,email,role,is_active,display_name,default_page",
        limit: "1"
      })
    );

    const admins = await read(ar);

    if (!ar.ok) {
      return send(res, 500, {
        ok: false,
        error: "Unable to verify CRM account."
      });
    }

    const admin = Array.isArray(admins)
      ? admins[0]
      : null;

    if (!admin?.id || admin.is_active !== true) {
      return send(res, 403, {
        ok: false,
        error: "Active CRM admin account required."
      });
    }

    // Preserve existing CRM ownership permissions.

    const role = clean(admin.role).toLowerCase();

    const defaultPage = clean(admin.default_page)
      .toLowerCase()
      .split(/[?#]/, 1)[0]
      .replace(/\/+$/, "");

    const crmOnly =
      /(^|\/)admin-crm\.html$/.test(defaultPage);

    const canSeeAll =
      ["admin", "super_admin"].includes(role) &&
      !crmOnly;

    const own = String(admin.id);

    // GET: Retrieve authorized organization records.

    if (req.method === "GET") {
      const page = Math.min(
        10000,
        Math.max(
          1,
          parseInt(req.query?.page || "1", 10) || 1
        )
      );

      const limit = 100;

      const params = new URLSearchParams({
        select: SELECT,
        order: "name.asc,id.asc",
        limit: String(limit),
        offset: String((page - 1) * limit)
      });

      if (!canSeeAll || req.query?.owner === "mine") {
        params.set("assigned_user_id", "eq." + own);
      }

      const category = clean(req.query?.category);

      if (category && !CATEGORIES.has(category)) {
        return send(res, 400, {
          ok: false,
          error: "Invalid organization category."
        });
      }

      if (category) {
        params.set("category", "eq." + category);
      }

      const response = await db(TABLE, params, {
        headers: {
          Prefer: "count=exact"
        }
      });

      const rows = await read(response);

      if (!response.ok || !Array.isArray(rows)) {
        return send(res, 500, {
          ok: false,
          error:
            "Unable to load organizations. Verify that the organization SQL migration has been applied."
        });
      }

      const n = /\/(\d+)$/.exec(
        response.headers.get("content-range") || ""
      );

      const total = n ? Number(n[1]) : null;

      // Display authorized relationship owners.

      const names = new Map([
        [own, admin.display_name || null]
      ]);

      if (canSeeAll) {
        const ids = [
          ...new Set(
            rows.map(row => String(row.assigned_user_id))
          )
        ].filter(
          id =>
            id !== own &&
            /^[a-zA-Z0-9_-]{1,80}$/.test(id)
        );

        if (ids.length) {
          try {
            const lookup = await db(
              "admin_users",
              new URLSearchParams({
                id: "in.(" + ids.join(",") + ")",
                select: "id,display_name"
              })
            );

            const owners = await read(lookup);

            if (lookup.ok && Array.isArray(owners)) {
              for (const owner of owners) {
                names.set(
                  String(owner.id),
                  owner.display_name || null
                );
              }
            }
          } catch (_) {
            // Owner names are optional.
          }
        }
      }

      const organizations = rows.map(row => ({
        ...row,
        owner_name:
          names.get(String(row.assigned_user_id)) || null
      }));

      return send(res, 200, {
        ok: true,
        organizations,
        admin: {
          id: own,
          display_name: admin.display_name || null,
          canSeeAll
        },
        hasMore:
          total === null
            ? rows.length === limit
            : page * limit < total
      });
    }

    // POST/PATCH: Add or update an organization.

    let body = req.body;

    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch (_) {
        return send(res, 400, {
          ok: false,
          error: "Invalid JSON."
        });
      }
    }

    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body)
    ) {
      return send(res, 400, {
        ok: false,
        error: "Invalid request."
      });
    }

    const creating = req.method === "POST";

    let values;

    try {
      values = sanitize(body, creating);
    } catch (error) {
      return send(res, 400, {
        ok: false,
        error: error.message
      });
    }

    values.updated_at = new Date().toISOString();

    let params = null;

    if (creating) {
      // Always assign new records to the authenticated CRM user.

      values.assigned_user_id = own;

    } else {
      const id = clean(body.id);

      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ) {
        return send(res, 400, {
          ok: false,
          error: "Invalid organization ID."
        });
      }

      params = new URLSearchParams({
        id: "eq." + id
      });

      if (!canSeeAll) {
        params.set("assigned_user_id", "eq." + own);
      }
    }

    const response = await db(TABLE, params, {
      method: req.method,
      headers: {
        "Content-Type": "application/json",
        Prefer: "return=representation"
      },
      body: JSON.stringify(values)
    });

    const rows = await read(response);

    // Prevent duplicate organization records.

    if (
      response.status === 409 ||
      rows?.code === "23505"
    ) {
      return send(res, 409, {
        ok: false,
        error:
          "An organization with this name and location already exists. Ask your administrator to review it."
      });
    }

    if (!response.ok || !Array.isArray(rows)) {
      console.error(
        "Organization CRM write failed",
        response.status,
        rows?.code
      );

      return send(res, 500, {
        ok: false,
        error:
          "Unable to save organization. Verify database setup."
      });
    }

    if (!rows.length) {
      return send(res, 404, {
        ok: false,
        error: "Organization record not found."
      });
    }

    return send(res, creating ? 201 : 200, {
      ok: true,
      organization: rows[0]
    });

  } catch (error) {
    console.error(
      "Organization CRM request failed",
      error?.message
    );

    return send(res, 500, {
      ok: false,
      error: "Organization CRM is temporarily unavailable."
    });
  }
};
