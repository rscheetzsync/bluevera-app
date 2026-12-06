// BlueVera — ARMLS Historical Property Verification
// Location: bluevera-app/api/armls-property-history.js
// Supports Willo (85003) and Coronado (85006)

const ALLOWED_ORIGINS = new Set([
  "https://bluevera.org",
  "https://www.bluevera.org",
  "https://bluevera.app",
  "https://www.bluevera.app"
]);

const SUPPORTED_ZIPS = new Set([
  "85003",
  "85006"
]);

const clean = v => String(v ?? "").trim();

const parcel = v =>
  clean(v).toUpperCase().replace(/[^A-Z0-9]/g, "");

const street = v =>
  clean(v)
    .toUpperCase()
    .replace(/[,.]/g, " ")
    .replace(/\bPHOENIX\b.*$/, "")
    .replace(/\bAZ\b.*$/, "")
    .replace(/\b\d{5}(?:-\d{4})?$/, "")
    .replace(
      /\b(WEST|EAST|NORTH|SOUTH|AVENUE|STREET|ROAD|DRIVE|BOULEVARD|LANE|COURT|PLACE)\b/g,
      x => ({
        WEST: "W",
        EAST: "E",
        NORTH: "N",
        SOUTH: "S",
        AVENUE: "AVE",
        STREET: "ST",
        ROAD: "RD",
        DRIVE: "DR",
        BOULEVARD: "BLVD",
        LANE: "LN",
        COURT: "CT",
        PLACE: "PL"
      })[x]
    )
    .replace(/\s+/g, " ")
    .trim();

const fields = [
  "flooring",
  "electrical",
  "plumbing",
  "hvac",
  "roof",
  "kitchen",
  "bathrooms",
  "room_additions",
  "pool"
];

export default async function handler(req, res) {

  const origin = req.headers.origin || "";

  res.setHeader("Vary", "Origin");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");

  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader(
      "Access-Control-Allow-Methods",
      "POST, OPTIONS"
    );
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization"
    );
  }

  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return res.status(403).json({
      success: false,
      error: "Origin not allowed"
    });
  }

  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const fail = (status, error) =>
    res.status(status).json({
      success: false,
      error
    });

  if (req.method !== "POST") {
    return fail(405, "POST required");
  }

  try {

    const base = clean(
      process.env.SUPABASE_URL
    ).replace(/\/$/, "");

    const key =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SECRET_KEY;

    const anon = process.env.SUPABASE_ANON_KEY;

    if (!base || !key || !anon) {
      return fail(
        503,
        "MLS history configuration unavailable"
      );
    }

    // Verify signed-in BlueVera user.

    const token = /^Bearer\s+(.+)$/i.exec(
      req.headers.authorization || ""
    )?.[1];

    if (!token) {
      return fail(401, "Sign in to BlueVera");
    }

    const userResponse = await fetch(
      `${base}/auth/v1/user`,
      {
        headers: {
          apikey: anon,
          Authorization: `Bearer ${token}`
        },
        signal: AbortSignal.timeout(10000)
      }
    );

    if (!userResponse.ok) {
      return fail(401, "Session expired");
    }

    const user = await userResponse.json();

    if (!user.id) {
      return fail(401, "Session expired");
    }

    // Read-only Supabase helper.

    async function read(table, query) {

      const response = await fetch(
        `${base}/rest/v1/${table}?` +
        new URLSearchParams(query),
        {
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            Accept: "application/json"
          },
          signal: AbortSignal.timeout(15000)
        }
      );

      if (!response.ok) {
        throw new Error("Database read failed");
      }

      const data = await response.json();

      if (!Array.isArray(data)) {
        throw new Error("Invalid database response");
      }

      return data;
    }

    // Confirm verified ARMLS agent.

    const agents = await read("agents", {
      auth_user_id: `eq.${user.id}`,
      select:
        "account_type,armls_active," +
        "armls_access_enabled,armls_access_status",
      limit: "2"
    });

    const verified =
      agents.length === 1 &&
      agents[0].account_type === "agent" &&
      agents[0].armls_active === true &&
      agents[0].armls_access_enabled === true &&
      agents[0].armls_access_status === "active";

    // Allow active BlueVera administrators.

    if (!verified) {

      if (!clean(user.email)) {
        return fail(403, "Authorization required");
      }

      const admins = await read("admin_users", {
        select: "email,role,is_active",
        is_active: "eq.true",
        email: `eq.${clean(user.email).toLowerCase()}`,
        limit: "2"
      });

      const authorizedAdmin =
        admins.length === 1 &&
        admins[0].is_active === true &&
        ["admin", "super_admin"].includes(
          clean(admins[0].role).toLowerCase()
        );

      if (!authorizedAdmin) {
        return fail(
          403,
          "Active ARMLS agent verification required"
        );
      }
    }

    // Property information.

    const address = clean(req.body?.address);

    const addressZip =
      address.match(/\b\d{5}\b/)?.[0];

    const zip =
      clean(req.body?.zip) || addressZip;

    const apn = parcel(req.body?.apn);

    // Supported historical MLS coverage:
    // Willo — 85003
    // Coronado — 85006

    if (
      !SUPPORTED_ZIPS.has(zip) ||
      (addressZip && addressZip !== zip)
    ) {
      return fail(
        400,
        "Historical MLS coverage currently includes ZIP 85003 and 85006 only"
      );
    }

    const normalized = street(address);

    const number =
      normalized.match(/^\d+(?= )/)?.[0];

    if (
      !number ||
      address.length > 200 ||
      /\b(?:UNIT|APT|SUITE|STE)\b|#/.test(
        address.toUpperCase()
      )
    ) {
      return fail(
        400,
        "A single-family street address is required"
      );
    }

    // Retrieve existing imported sold records.
    // Search the requested, supported ZIP code.

    const rows = [];

    for (
      let offset = 0;
      offset < 5000;
      offset += 200
    ) {

      const page = await read(
        "armls_sold_properties",
        {
          select: "*",
          zip_code: `eq.${zip}`,
          property_address: `ilike.${number} %`,
          order: "mls_number.asc",
          limit: "200",
          offset: String(offset)
        }
      );

      rows.push(...page);

      if (page.length < 200) {
        break;
      }

      if (offset === 4800) {
        throw new Error("Lookup limit reached");
      }
    }

    // Confirm exact property identity.

    const matches = rows.filter(r =>

      street(r.property_address) === normalized &&

      clean(r.listing_status)
        .toLowerCase() === "closed" &&

      (
        !apn ||
        !parcel(r.parcel_number) ||
        apn === parcel(r.parcel_number)
      ) &&

      (
        !r.city ||
        clean(r.city).toUpperCase() === "PHOENIX"
      ) &&

      !/\b(?:UNIT|APT|SUITE|STE)\b|#/.test(
        clean(r.property_address).toUpperCase()
      )

    );

    const distinctParcels = new Set(
      matches
        .map(r => parcel(r.parcel_number))
        .filter(Boolean)
    );

    if (distinctParcels.size > 1) {
      return fail(
        409,
        "Conflicting parcel records; manual review needed"
      );
    }

    // Prepare historical listing comparison.

    const listings = [
      ...new Map(
        matches
          .filter(r => clean(r.mls_number))
          .map(r => [

            r.mls_number,

            {
              mlsNumber: r.mls_number,
              soldDate: r.sold_date,
              livingSqft: r.living_area_sqft,
              lotSqft: r.lot_sqft ?? null,
              yearBuilt: r.year_built,

              beds:
                r.bedrooms ??
                r.beds ??
                null,

              baths:
                r.bathrooms_total ??
                r.baths ??
                null,

              updates: Object.fromEntries(
                fields.map(k => [
                  k,
                  {
                    year: r[k + "_year"] ?? null,
                    scope: r[k] ?? null
                  }
                ])
              )
            }

          ])
      ).values()
    ].sort(
      (a, b) =>
        clean(b.soldDate)
          .localeCompare(clean(a.soldDate))
    );

    return res.status(200).json({
      success: true,
      source: "ARMLS",
      coverage: `Imported closed listings in ZIP ${zip}`,
      listings
    });

  } catch (error) {

    console.error(
      "[armls-property-history]",
      error.message
    );

    return fail(
      502,
      "Unable to retrieve historical MLS records"
    );
  }
}
