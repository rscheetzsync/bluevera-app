// api/admin-crm-contractors.js
// BlueVera Contractor CRM

const TABLE = "crm_contractor_contacts";

const STATUSES = new Set([
  "new_contact",
  "follow_up_needed",
  "interested",
  "onboarding",
  "active",
  "closed"
]);

const fields = [
  "company_name",
  "contact_name",
  "email",
  "phone",
  "service_type",
  "city",
  "state",
  "website",
  "source",
  "status",
  "partnership_status",
  "notes",
  "last_contact_at",
  "next_follow_up_at",
  "meeting_at"
];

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

    if (
      body[field] !== null &&
      typeof body[field] !== "string"
    ) {
      throw new Error("Invalid " + field + ".");
    }

    const value = clean(body[field]);

    if (value.length > (field === "notes" ? 20000 : 500)) {
      throw new Error("Value too long: " + field + ".");
    }

    if (field.endsWith("_at") && value) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error("Enter a valid date.");
      }

      const date = new Date(value + "T00:00:00Z");

      if (
        !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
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

  if (
    (creating || "company_name" in out) &&
    !out.company_name
  ) {
    throw new Error("Company name is required.");
  }

  if ("status" in out && !STATUSES.has(out.status)) {
    throw new Error("Invalid contractor status.");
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
  res.setHeader("Cache-Control", "no-store");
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

    // Verify the logged-in CRM user.

    const token = /^Bearer\s+(.+)$/i.exec(
      String(req.headers?.authorization || "")
    )?.[1]?.trim();

    if (!token) {
      return send(res, 401, {
        ok: false,
        error: "Sign in to the CRM."
      });
    }

    const authResponse = await fetch(
      url + "/auth/v1/user",
      {
        headers: {
          apikey: key,
          Authorization: "Bearer " + token
        }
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
          headers: {
            ...headers,
            ...options.headers
          }
        }
      );

    // Verify active admin account.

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

    // Preserve private CRM ownership.

    const role = clean(admin.role).toLowerCase();

    const page = clean(admin.default_page)
      .toLowerCase()
      .split(/[?#]/, 1)[0]
      .replace(/\/+$/, "");

    const crmOnly =
      /(^|\/)admin-crm\.html$/.test(page);

    const canSeeAll =
      ["admin", "super_admin"].includes(role) &&
      !crmOnly;

    const own = String(admin.id);

    // ==========================================
    // GET CONTRACTORS
    // ==========================================

    if (req.method === "GET") {
      const page = Math.max(
        1,
        parseInt(req.query?.page || "1", 10) || 1
      );

      const limit = 100;

      const params = new URLSearchParams({
        select: "*",
        order: "company_name.asc,id.asc",
        limit: String(limit),
        offset: String((page - 1) * limit)
      });

      if (!canSeeAll || req.query?.owner === "mine") {
        params.set("assigned_user_id", "eq." + own);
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
            "Unable to load contractor CRM. Verify that the contractor SQL migration has been applied."
        });
      }

      const n = /\/(\d+)$/.exec(
        response.headers.get("content-range") || ""
      );

      const total = n ? Number(n[1]) : null;

      return send(res, 200, {
        ok: true,
        contractors: rows,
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

    // ==========================================
    // ADD OR EDIT CONTRACTOR
    // ==========================================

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
    } catch (e) {
      return send(res, 400, {
        ok: false,
        error: e.message
      });
    }

    values.updated_at = new Date().toISOString();

    let params = null;

    if (creating) {
      // Assign new contacts to the logged-in CRM user.

      values.assigned_user_id = own;
    } else {
      const id = clean(body.id);

      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ) {
        return send(res, 400, {
          ok: false,
          error: "Invalid contractor ID."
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

    if (!response.ok || !Array.isArray(rows)) {
      console.error(
        "Contractor CRM write failed",
        response.status,
        rows?.code
      );

      return send(res, 500, {
        ok: false,
        error:
          "Unable to save contractor contact. Verify database setup."
      });
    }

    if (!rows.length) {
      return send(res, 404, {
        ok: false,
        error: "Contractor record not found."
      });
    }

    return send(res, creating ? 201 : 200, {
      ok: true,
      contractor: rows[0]
    });

  } catch (error) {
    console.error(
      "Contractor CRM request failed",
      error?.message
    );

    return send(res, 500, {
      ok: false,
      error: "Contractor CRM is temporarily unavailable."
    });
  }
};
