const SB = String(
  process.env.SUPABASE_URL || ""
).replace(/\/$/, "");

const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SPARK = process.env.SPARK_ACCESS_TOKEN;

const clean = v => String(v ?? "").trim();

function numeric(value, min = 0, max = 1000000) {
  if (value == null) return null;

  const raw = clean(value).replace(/,/g, "");

  if (!/^\d+(\.\d+)?$/.test(raw)) return null;

  const n = Number(raw);

  return Number.isFinite(n) && n >= min && n < max
    ? n
    : null;
}

function findCustom(obj, key) {
  if (!obj || typeof obj !== "object") return null;

  if (Object.prototype.hasOwnProperty.call(obj, key)) {
    return obj[key];
  }

  for (const child of Object.values(obj)) {
    const result = findCustom(child, key);
    if (result != null) return result;
  }

  return null;
}

function unwrap(value) {
  if (Array.isArray(value)) {
    return unwrap(value[0]);
  }

  if (value && typeof value === "object") {
    return unwrap(value.Value ?? value.Name ?? value.Label);
  }

  return value;
}

function firstNumber(values, min = 0, max = 1000000) {
  for (const value of values) {
    const n = numeric(value, min, max);
    if (n !== null) return n;
  }

  return null;
}

async function database(path, options = {}) {
  const response = await fetch(
    `${SB}/rest/v1/${path}`,
    {
      ...options,
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`,
        "Content-Type": "application/json",
        ...(options.headers || {})
      },
      signal: AbortSignal.timeout(12000)
    }
  );

  if (!response.ok) {
    throw new Error(`Database error: ${response.status}`);
  }

  return response.json();
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");

  if (req.method !== "POST") {
    return res.status(405).json({
      success: false,
      error: "POST only"
    });
  }

  try {
    if (!SB || !KEY || !SPARK) {
      throw new Error("Missing server configuration");
    }

    const token = /^Bearer\s+(.+)$/i.exec(
      req.headers.authorization || ""
    )?.[1];

    if (!token) {
      return res.status(401).json({
        success: false,
        error: "Administrator sign-in required"
      });
    }

    const identity = await fetch(`${SB}/auth/v1/user`, {
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${token}`
      },
      signal: AbortSignal.timeout(10000)
    });

    if (!identity.ok) {
      return res.status(401).json({
        success: false,
        error: "Invalid session"
      });
    }

    const user = await identity.json();

    const admins = await database(
      "admin_users?select=email,role,is_active&is_active=eq.true"
    );

    const approved = Boolean(user.id && clean(user.email)) &&
      admins.some(a =>
        a.is_active === true &&
        clean(a.email).toLowerCase() ===
          clean(user.email).toLowerCase() &&
        ["admin", "super_admin"].includes(
          clean(a.role).toLowerCase()
        )
      );

    if (!approved) {
      return res.status(403).json({
        success: false,
        error: "Administrator access required"
      });
    }

    const mls = clean(req.body?.mlsNumber);
    const commit = req.body?.commit === true;

    if (!/^\d{5,12}$/.test(mls)) {
      return res.status(400).json({
        success: false,
        error: "Valid MLS number required"
      });
    }

    const existing = await database(
      `armls_sold_properties?mls_number=eq.${mls}` +
      "&select=id,mls_number,listing_key,property_address," +
      "zip_code,listing_status,living_area_sqft," +
      "bedrooms,bathrooms_total,lot_sqft&limit=2"
    );

    if (
      existing.length !== 1 ||
      existing[0].zip_code !== "85003" ||
      clean(existing[0].listing_status).toLowerCase() !== "closed"
    ) {
      return res.status(404).json({
        success: false,
        error: "Unique closed pilot record not found"
      });
    }

    const params = new URLSearchParams({
      _filter: `ListingId Eq '${mls}'`,
      _expand: "CustomFields",
      _limit: "2"
    });

    const spark = await fetch(
      `https://replication.sparkapi.com/v1/listings?${params}`,
      {
        headers: {
          Authorization: `Bearer ${SPARK}`,
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(20000)
      }
    );

    const json = await spark.json();

    if (!spark.ok || json?.D?.Success === false ||
        json?.D?.Results?.length !== 1) {
      throw new Error("Unique ARMLS listing not found");
    }

    const listing = json.D.Results[0];
    const f = listing.StandardFields || listing;
    const custom = listing.CustomFields || f.CustomFields || {};

    if (
      clean(f.ListingId) !== mls ||
      clean(f.PostalCode) !== "85003" ||
      clean(f.StandardStatus || f.MlsStatus).toLowerCase() !== "closed" ||
      (
        existing[0].listing_key &&
        clean(f.ListingKey || listing.Id) !==
          clean(existing[0].listing_key)
      )
    ) {
      throw new Error("ARMLS listing identity mismatch");
    }

    const cv = key => unwrap(findCustom(custom, key));

    const values = {
      living_area_sqft: firstNumber([
        f.LivingArea,
        f.LivingAreaSqFt,
        f.LivingAreaSquareFeet,
        cv("Approx SQFT"),
        cv("Approx SqFt"),
        cv("Living SqFt"),
        cv("Living Area")
      ], 1),

      bedrooms: firstNumber([
        f.BedroomsTotal,
        f.BedsTotal
      ], 0, 100),

      bathrooms_total: firstNumber([
        f.BathroomsTotalDecimal,
        f.BathroomsTotalInteger,
        f.BathsTotal
      ], 0, 100),

      lot_sqft: firstNumber([
        f.LotSizeArea
      ], 1)
    };

    if (!Number.isInteger(values.bedrooms)) {
      values.bedrooms = null;
    }

    const patch = Object.fromEntries(
      Object.entries(values).filter(
        ([key, value]) =>
          value !== null && existing[0][key] == null
      )
    );

    if (commit && Object.keys(patch).length) {
      const filters = new URLSearchParams({
        id: `eq.${existing[0].id}`
      });

      for (const key of Object.keys(patch)) {
        filters.set(key, "is.null");
      }

      const written = await database(
        `armls_sold_properties?${filters}`,
        {
          method: "PATCH",
          headers: {
            Prefer: "return=representation"
          },
          body: JSON.stringify({
            ...patch,
            updated_at: new Date().toISOString()
          })
        }
      );

      if (written.length !== 1) {
        throw new Error("Record changed; preview again");
      }
    }

    return res.status(200).json({
      success: true,
      mode: commit ? "commit" : "preview",
      mlsNumber: mls,
      address: existing[0].property_address,
      retrieved: values,
      missingFieldsToFill: patch,
      saved: commit && Object.keys(patch).length > 0
    });

  } catch (error) {
    return res.status(500).json({
      success: false,
      error: error.message
    });
  }
}
