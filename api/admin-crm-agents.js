
// api/admin-crm-agents.js
// BlueVera CRM: private manual contacts and shared registrations.

const REGISTRATION_SOURCE = "BlueVera Registration";
const ADMIN_ROLES = new Set(["admin", "super_admin"]);

const clean = value => String(value ?? "").trim();
const normalizeEmail = value => clean(value).toLowerCase();
const send = (res, status, body) => res.status(status).json(body);

async function readJson(response) {
  return response.json().catch(() => null);
}

function isShared(agent) {
  return agent?.source === REGISTRATION_SOURCE;
}

function restrictVisibility(params, admin, canSeeAll) {
  if (!canSeeAll) {
    params.set(
      "or",
      `(assigned_user_id.eq.${admin.id},source.eq."${REGISTRATION_SOURCE}")`
    );
  }
}

module.exports = async function handler(req, res) {

  res.setHeader("Cache-Control", "no-store");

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

    // VERIFY AUTHENTICATED USER

    const token = /^Bearer\s+(.+)$/i.exec(
      String(req.headers?.authorization || "")
    )?.[1]?.trim();

    if (!token) {
      return send(res, 401, {
        ok: false,
        error: "Missing admin authentication token."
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

    const authUser = await readJson(authResponse);
    const email = normalizeEmail(authUser?.email);

    if (!authResponse.ok || !authUser?.id || !email) {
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
        url + "/rest/v1/" + table +
        (params ? "?" + params.toString() : ""),
        {
          ...options,
          headers: {
            ...headers,
            ...options.headers
          }
        }
      );

    // VERIFY ADMIN ACCOUNT

    const adminResponse = await db(
      "admin_users",
      new URLSearchParams({
        email: "eq." + email,
        select: "id,email,role,is_active,display_name,default_page",
        limit: "1"
      })
    );

    const adminRows = await readJson(adminResponse);

    if (!adminResponse.ok) {
      return send(res, 500, {
        ok: false,
        error: "Unable to verify admin account."
      });
    }

    const admin = Array.isArray(adminRows)
      ? adminRows[0]
      : null;

    if (!admin?.id || admin.is_active !== true) {
      return send(res, 403, {
        ok: false,
        error: "Active CRM admin account required."
      });
    }

    // CRM-ONLY STAFF PERMISSIONS
    // Chris and Shane may have role=admin,
    // but their default page restricts CRM visibility.

    const defaultPage = clean(admin.default_page)
      .toLowerCase()
      .split(/[?#]/, 1)[0]
      .replace(/\/+$/, "");

    const crmOnly =
      /(^|\/)admin-crm\.html$/.test(defaultPage);

    const canSeeAll =
      ADMIN_ROLES.has(
        clean(admin.role).toLowerCase()
      ) && !crmOnly;

    // ==========================================
    // GET CRM AGENTS
    // ==========================================

    if (req.method === "GET") {

      const q = req.query || {};

      const owner = clean(q.owner) || "all";
      const status = clean(q.status);
      const search = clean(q.search);

      const page = Math.max(
        parseInt(q.page || "1", 10) || 1,
        1
      );

      const limit = Math.min(
        Math.max(
          parseInt(q.limit || "50", 10) || 50,
          1
        ),
        100
      );

      const params = new URLSearchParams({
        select: "*",
        is_active: "eq.true",
        order: "last_name.asc,first_name.asc,id.asc",
        limit: String(limit),
        offset: String((page - 1) * limit)
      });

      restrictVisibility(params, admin, canSeeAll);

      if (owner === "mine") {
        params.set(
          "assigned_user_id",
          "eq." + admin.id
        );
      }

      if (owner === "unassigned") {
        params.set("assigned_user_id", "is.null");
      }

      if (status && status !== "all") {
        params.set("status", "eq." + status);
      }

      if (search) {

        const safe = search
          .replace(/[,()"\\]/g, " ")
          .trim();

        if (safe) {

          const fields = [
            "first_name",
            "last_name",
            "email",
            "phone",
            "brokerage",
            "source",
            "notes"
          ];

          params.set(
            "and",
            "(or(" +
              fields.map(
                field => field + ".ilike.*" + safe + "*"
              ).join(",") +
            "))"
          );
        }
      }

      const response = await db(
        "crm_agents",
        params,
        {
          headers: {
            Prefer: "count=exact"
          }
        }
      );

      const rows = await readJson(response);

      if (!response.ok || !Array.isArray(rows)) {
        return send(res, 500, {
          ok: false,
          error: "Unable to load CRM agents."
        });
      }

      const range =
        response.headers.get("content-range") || "";

      const count = /\/(\d+)$/.exec(range);

      const total = count
        ? Number(count[1])
        : rows.length;

      const agents = rows.map(agent => ({
        ...agent,

        full_name: [
          agent.first_name,
          agent.last_name
        ].filter(Boolean).join(" ").trim()
      }));

      return send(res, 200, {

        ok: true,

        admin: {
          id: admin.id,
          email: admin.email,
          display_name: admin.display_name || null,
          role: admin.role
        },

        agents,

        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      });
    }

    // ==========================================
    // ADD CRM AGENT
    // ==========================================

    if (req.method === "POST") {

      const body = req.body || {};

      const firstName = clean(body.first_name);
      const lastName = clean(body.last_name);
      const contactEmail = normalizeEmail(body.email);
      const phone = clean(body.phone);
      const source = clean(body.source) || null;

      const shared = source === REGISTRATION_SOURCE;

      if (!firstName && !lastName) {
        return send(res, 400, {
          ok: false,
          error: "Agent name is required."
        });
      }

      if (!contactEmail && !phone) {
        return send(res, 400, {
          ok: false,
          error: "Email or phone is required."
        });
      }

      // VERIFY BLUEVERA REGISTRATION

      if (shared) {

        if (!contactEmail) {
          return send(res, 400, {
            ok: false,
            error: "A registration email is required."
          });
        }

        const literal = contactEmail.replace(
          /[\\%_*]/g,
          ch => "\\" + ch
        );

        const registrationResponse = await db(
          "agents",
          new URLSearchParams({
            select: "id,email",
            email: "ilike." + literal,
            limit: "20"
          })
        );

        const registrations = await readJson(
          registrationResponse
        );

        if (
          !registrationResponse.ok ||
          !Array.isArray(registrations)
        ) {
          return send(res, 500, {
            ok: false,
            error: "Unable to verify BlueVera registration."
          });
        }

        if (
          !registrations.some(
            row => normalizeEmail(row.email) === contactEmail
          )
        ) {
          return send(res, 400, {
            ok: false,
            error: "No matching BlueVera registration found."
          });
        }
      }

      // CHECK FOR DUPLICATES

      if (contactEmail) {

        const duplicateParams = new URLSearchParams({
          email: "eq." + contactEmail,
          select: "id",
          limit: "1"
        });

        if (shared) {

          duplicateParams.set(
            "source",
            "eq." + REGISTRATION_SOURCE
          );

        } else {

          duplicateParams.set(
            "assigned_user_id",
            "eq." + admin.id
          );

          duplicateParams.set(
            "or",
            `(source.is.null,source.neq."${REGISTRATION_SOURCE}")`
          );
        }

        const duplicateResponse = await db(
          "crm_agents",
          duplicateParams
        );

        const duplicates = await readJson(
          duplicateResponse
        );

        if (
          !duplicateResponse.ok ||
          !Array.isArray(duplicates)
        ) {
          return send(res, 500, {
            ok: false,
            error: "Unable to check for duplicate contacts."
          });
        }

        if (duplicates.length) {
          return send(res, 409, {
            ok: false,
            error: "This email already exists in this contact list."
          });
        }
      }

      // AUTO-ASSIGN MANUAL CONTACTS
      // TO THE LOGGED-IN USER

      const newAgent = {

        first_name: firstName || null,
        last_name: lastName || null,
        email: contactEmail || null,
        phone: phone || null,
        brokerage: clean(body.brokerage) || null,
        license_number: clean(body.license_number) || null,
        brokerage_id: clean(body.brokerage_id) || null,
        status: clean(body.status) || "new_contact",

        source,

        assigned_user_id: shared
          ? null
          : admin.id,

        signed_up: shared || body.signed_up === true,

        notes: clean(body.notes) || null,

        is_active: true,

        updated_at: new Date().toISOString()
      };

      const response = await db(
        "crm_agents",
        null,
        {
          method: "POST",

          headers: {
            "Content-Type": "application/json",
            Prefer: "return=representation"
          },

          body: JSON.stringify(newAgent)
        }
      );

      const inserted = await readJson(response);

      if (!response.ok) {

        if (
          response.status === 409 ||
          inserted?.code === "23505"
        ) {
          return send(res, 409, {
            ok: false,
            error: "This contact could not be added because of an existing duplicate."
          });
        }

        return send(res, 500, {
          ok: false,
          error: "Unable to add CRM agent."
        });
      }

      return send(res, 201, {
        ok: true,
        agent: Array.isArray(inserted)
          ? inserted[0]
          : inserted
      });
    }

    // ==========================================
    // UPDATE CRM AGENT
    // ==========================================

    if (req.method === "PATCH") {

      const body = req.body || {};
      const id = clean(body.id);

      if (!id) {
        return send(res, 400, {
          ok: false,
          error: "CRM agent id is required."
        });
      }

      const lookupParams = new URLSearchParams({
        id: "eq." + id,
        select: "id,source,assigned_user_id",
        limit: "1"
      });

      restrictVisibility(
        lookupParams,
        admin,
        canSeeAll
      );

      const lookupResponse = await db(
        "crm_agents",
        lookupParams
      );

      const contacts = await readJson(lookupResponse);

      if (
        !lookupResponse.ok ||
        !Array.isArray(contacts)
      ) {
        return send(res, 500, {
          ok: false,
          error: "Unable to verify CRM contact access."
        });
      }

      const existing = contacts[0];

      if (!existing) {
        return send(res, 404, {
          ok: false,
          error: "CRM agent not found."
        });
      }

      const shared = isShared(existing);

      const allowedFields = [
        "first_name",
        "last_name",
        "email",
        "phone",
        "brokerage",
        "license_number",
        "brokerage_id",
        "status",
        "source",
        "assigned_user_id",
        "last_contact_at",
        "next_follow_up_at",
        "signed_up",
        "notes",
        "is_active",
        "bluevera_agent_id"
      ];

      const updates = {};

      for (const field of allowedFields) {

        if (
          Object.prototype.hasOwnProperty.call(
            body,
            field
          )
        ) {
          updates[field] = body[field];
        }
      }

      // PROTECT PRIVATE AND SHARED CATEGORIES

      if (
        Object.prototype.hasOwnProperty.call(
          updates,
          "source"
        )
      ) {

        const nextSource = clean(updates.source) || null;

        if (
          (nextSource === REGISTRATION_SOURCE) !== shared
        ) {
          return send(res, 403, {
            ok: false,
            error: "The contact's registration category cannot be changed."
          });
        }

        updates.source = nextSource;
      }

      if (shared) {

        delete updates.email;
        delete updates.bluevera_agent_id;
      }

      // PROTECT CONTACT OWNERSHIP

      if (!canSeeAll) {

        if (
          Object.prototype.hasOwnProperty.call(
            updates,
            "assigned_user_id"
          ) &&
          updates.assigned_user_id !== admin.id
        ) {
          return send(res, 403, {
            ok: false,
            error: "You cannot transfer contact ownership."
          });
        }

        if (!shared) {
          delete updates.assigned_user_id;
        }
      }

      if (
        body.assign_to_me === true &&
        (shared || canSeeAll)
      ) {
        updates.assigned_user_id = admin.id;
      }

      const changingAssignment =
        Object.prototype.hasOwnProperty.call(
          updates,
          "assigned_user_id"
        );

      if (
        shared &&
        !canSeeAll &&
        changingAssignment &&
        existing.assigned_user_id &&
        existing.assigned_user_id !== admin.id
      ) {
        return send(res, 409, {
          ok: false,
          error: "This registered contact is already assigned to another CRM user."
        });
      }

      updates.updated_at = new Date().toISOString();

      const updateParams = new URLSearchParams({
        id: "eq." + id
      });

      if (shared) {

        updateParams.set(
          "source",
          "eq." + REGISTRATION_SOURCE
        );

        if (!canSeeAll && changingAssignment) {

          updateParams.set(
            "assigned_user_id",
            existing.assigned_user_id
              ? "eq." + admin.id
              : "is.null"
          );
        }

      } else {

        if (!canSeeAll) {

          updateParams.set(
            "assigned_user_id",
            "eq." + admin.id
          );
        }

        updateParams.set(
          "or",
          `(source.is.null,source.neq."${REGISTRATION_SOURCE}")`
        );
      }

      const response = await db(
        "crm_agents",
        updateParams,
        {
          method: "PATCH",

          headers: {
            "Content-Type": "application/json",
            Prefer: "return=representation"
          },

          body: JSON.stringify(updates)
        }
      );

      const updated = await readJson(response);

      if (!response.ok) {
        return send(res, 500, {
          ok: false,
          error: "Unable to update CRM agent."
        });
      }

      if (!Array.isArray(updated) || !updated.length) {
        return send(res, 404, {
          ok: false,
          error: "CRM agent not found or ownership changed."
        });
      }

      return send(res, 200, {
        ok: true,
        agent: updated[0]
      });
    }

    res.setHeader("Allow", "GET, POST, PATCH");

    return send(res, 405, {
      ok: false,
      error: "Method not allowed."
    });

  } catch (error) {

    console.error(
      "admin-crm-agents request failed:",
      error?.name || "Error"
    );

    return send(res, 500, {
      ok: false,
      error: "Unexpected CRM API error."
    });
  }
};
