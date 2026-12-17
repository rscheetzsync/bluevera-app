// api/fountain-hills-zoning.js
// BlueVera - Fountain Hills Historical Zoning

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "GET" && req.method !== "POST") {
    return res.status(405).json({
      success: false,
      error: "Method not allowed"
    });
  }

  try {
    const SUPABASE_URL = String(
      process.env.SUPABASE_URL || ""
    ).replace(/\/+$/, "");

    const SUPABASE_KEY =
      process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!SUPABASE_URL || !SUPABASE_KEY) {
      return res.status(500).json({
        success: false,
        error: "Missing Supabase configuration"
      });
    }

    let input;

    if (req.method === "GET") {
      input = req.query || {};
    } else {
      input = typeof req.body === "string"
        ? JSON.parse(req.body)
        : req.body || {};
    }

    const rawLat = input.lat;
    const rawLon = input.lon ?? input.lng;

    if (
      rawLat == null ||
      rawLon == null ||
      String(rawLat).trim() === "" ||
      String(rawLon).trim() === ""
    ) {
      return res.status(400).json({
        success: false,
        error: "Missing coordinates"
      });
    }

    const lat = Number(rawLat);
    const lon = Number(rawLon);

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < -90 ||
      lat > 90 ||
      lon < -180 ||
      lon > 180
    ) {
      return res.status(400).json({
        success: false,
        error: "Invalid coordinates"
      });
    }

    const response = await fetch(
      SUPABASE_URL +
        "/rest/v1/rpc/lookup_fountain_hills_zoning",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: SUPABASE_KEY,
          Authorization: `Bearer ${SUPABASE_KEY}`
        },
        body: JSON.stringify({
          p_lat: lat,
          p_lng: lon
        }),
        signal: AbortSignal.timeout(10000)
      }
    );

    if (!response.ok) {
      throw new Error(
        "Supabase lookup failed: " + response.status
      );
    }

    const rows = await response.json();

    if (!Array.isArray(rows)) {
      throw new Error("Invalid database response");
    }

    if (rows.length === 0) {
      return res.status(200).json({
        success: true,
        found: false,
        zoning: null,
        city: "Fountain Hills",
        verified: false,
        description:
          "No historical zoning polygon matched this property."
      });
    }

    const codes = [
      ...new Set(
        rows
          .map(row => String(row.zoning_code || "").trim())
          .filter(Boolean)
      )
    ];

    if (codes.length !== 1) {
      return res.status(200).json({
        success: true,
        found: false,
        ambiguous: true,
        zoning: null,
        verified: false,
        description:
          "Historical zoning could not be determined reliably."
      });
    }

    const record = rows[0];

    return res.status(200).json({
      success: true,
      found: true,
      city: "Fountain Hills",
      zoning: codes[0],
      zoningCode: codes[0],
      sourceYear: record.source_year,
      source: record.source,
      status: record.status,
      verified: false,
      historical: true,
      description:
        `Historical zoning (${record.source_year}). ` +
        "Confirm current zoning with the Town of Fountain Hills."
    });

  } catch (error) {
    console.error(
      "Fountain Hills zoning error:",
      error.message
    );

    return res.status(500).json({
      success: false,
      found: false,
      error: "Fountain Hills zoning lookup unavailable"
    });
  }
}
