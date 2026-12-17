// Deploy as api/armls-sold-import-fountain-hills.js

const SB = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SPARK = process.env.SPARK_ACCESS_TOKEN;
const ZIP = '85268';
const FROM = '2021-10-15';
const TO = '2026-10-15';

const FIELDS = {
  flooring: ['Floor Yr Updated', 'Floor Partial/Full'],
  electrical: ['Wiring Yr Updated', 'Wiring Partial/Full'],
  plumbing: ['Plmbg Yr Updated', 'Plmbg Partial/Full'],
  hvac: ['Ht/Cool Yr Updated', 'Ht/Cool Partial/Full'],
  roof: ['Roof Yr Updated', 'Roof Partial/Full'],
  kitchen: ['Kitchen Yr Updated', 'Kitchen Partial/Full'],
  bathrooms: ['Bath(s) Yr Updated', 'Bath(s) Partial/Full'],
  room_additions: ['Rm Adtn Yr Updated', 'Rm Adtn Partial/Full'],
  pool: ['Pool Yr Updated', 'Pool Partial/Full']
};

const normalizeEmail = x =>
  String(x || '').trim().toLowerCase();

const textOrNull = x =>
  x == null || String(x).trim() === ''
    ? null
    : String(x).trim();

const num = x =>
  x == null ||
  String(x).trim() === '' ||
  !Number.isFinite(Number(x))
    ? null
    : Number(x);

const year = x => {
  const n = num(x);
  return Number.isInteger(n) && n >= 1800 && n <= 2027
    ? n
    : null;
};

function deepFind(obj, key) {
  if (!obj || typeof obj !== 'object') return null;

  if (Object.prototype.hasOwnProperty.call(obj, key)) {
    return obj[key];
  }

  for (const v of Object.values(obj)) {
    const x = deepFind(v, key);
    if (x != null) return x;
  }

  return null;
}

function encodeResponse(res, status, payload) {
  return res.status(status).json(payload);
}

async function authenticatedAdmin(req) {
  const bearer = /^Bearer\s+(.+)$/i.exec(
    String(req.headers.authorization || '')
  );

  if (!bearer) {
    throw Object.assign(
      new Error('Sign in to the BlueVera admin dashboard.'),
      { status: 401 }
    );
  }

  if (!SB || !KEY) {
    throw Object.assign(
      new Error('Supabase server environment is missing.'),
      { status: 503 }
    );
  }

  const identity = await fetch(`${SB}/auth/v1/user`, {
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${bearer[1]}`
    },
    signal: AbortSignal.timeout(10000)
  });

  if (!identity.ok) {
    throw Object.assign(
      new Error('Admin session expired. Sign in again.'),
      { status: 401 }
    );
  }

  const user = await identity.json();

  if (!user?.id || !normalizeEmail(user.email)) {
    throw Object.assign(
      new Error('Invalid user identity.'),
      { status: 401 }
    );
  }

  const adminsRes = await fetch(
    `${SB}/rest/v1/admin_users?select=email,role,is_active&is_active=eq.true&limit=100`,
    {
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`
      },
      signal: AbortSignal.timeout(10000)
    }
  );

  if (!adminsRes.ok) {
    throw new Error(
      `Admin lookup failed: ${adminsRes.status}`
    );
  }

  const admins = await adminsRes.json();

  const approved =
    Array.isArray(admins) &&
    admins.some(a =>
      a.is_active === true &&
      normalizeEmail(a.email) === normalizeEmail(user.email) &&
      ['admin', 'super_admin'].includes(
        String(a.role || '').toLowerCase()
      )
    );

  if (!approved) {
    throw Object.assign(
      new Error('Access denied: active administrator required.'),
      { status: 403 }
    );
  }
}

function firstNumber(values, predicate) {
  for (const value of values) {
    if (
      typeof value !== 'number' &&
      typeof value !== 'string'
    ) continue;

    const n = num(
      typeof value === 'string'
        ? value.replace(/,/g, '')
        : value
    );

    if (n !== null && predicate(n)) return n;
  }

  return null;
}

function fountainHillsMatch(record) {
  const f = record.StandardFields || record;
  const city = String(f.City || '').trim().toLowerCase();
  const type = String(f.PropertyType || '').trim().toLowerCase();

  if (!city || !type) return 'review';

  return city === 'fountain hills' &&
    ['a', 'residential'].includes(type)
    ? 'match'
    : 'outside';
}

function mapRecord(record) {
  const f = record.StandardFields || record;
  const custom = record.CustomFields || f.CustomFields || {};

  const mls = textOrNull(f.ListingId || f.MlsId);

  if (!mls) return null;

  const addr =
    textOrNull(f.UnparsedAddress) ||
    textOrNull(
      [
        f.StreetNumber,
        f.StreetDirPrefix,
        f.StreetName,
        f.StreetSuffix
      ].filter(Boolean).join(' ')
    );

  const row = {
    listing_key: textOrNull(f.ListingKey || record.Id),

    mls_number: mls,

    property_address: addr,

    city: textOrNull(f.City),

    state: textOrNull(f.StateOrProvince),

    zip_code: textOrNull(f.PostalCode),

    parcel_number: textOrNull(
      f.ParcelNumber || f.TaxParcelId
    ),

    property_type: textOrNull(f.PropertyType),

    year_built: year(f.YearBuilt),

    living_area_sqft: firstNumber([
      f.LivingArea,
      f.LivingAreaSqFt,
      f.LivingAreaSquareFeet,
      deepFind(custom, 'Approx SQFT'),
      deepFind(custom, 'Approx SqFt'),
      deepFind(custom, 'Living SqFt'),
      deepFind(custom, 'Living Area'),
      f.BuildingAreaTotal
    ], n => n > 0 && n < 1000000),

    lot_sqft: firstNumber([
      f.LotSizeSquareFeet,
      deepFind(custom, 'Approx Lot SqFt'),
      /^(square feet|sq\.?\s*ft\.?|sqft)$/i.test(
        String(f.LotSizeUnits || '').trim()
      )
        ? f.LotSizeArea
        : null
    ], n => n > 0),

    bedrooms: firstNumber([
      f.BedsTotal,
      f.BedroomsTotal,
      deepFind(custom, '# Bedrooms')
    ], n => Number.isInteger(n) && n >= 0),

    bathrooms_total: firstNumber([
      f.BathsTotal,
      f.BathroomsTotalInteger,
      deepFind(custom, 'Total Bathrooms')
    ], n => n >= 0),

    sold_date:
      /^\d{4}-\d{2}-\d{2}/.test(String(f.CloseDate || ''))
        ? String(f.CloseDate).slice(0, 10)
        : null,

    sold_price: num(f.ClosePrice),

    listing_status: textOrNull(
      f.StandardStatus || f.MlsStatus
    ),

    updated_at: new Date().toISOString()
  };

  for (const [field, [yearLabel, scopeLabel]] of Object.entries(FIELDS)) {
    row[field] = textOrNull(
      deepFind(custom, scopeLabel)
    );

    row[`${field}_year`] = year(
      deepFind(custom, yearLabel)
    );
  }

  return row;
}

async function sparkPage(page) {
  if (!SPARK) {
    throw new Error('SPARK_ACCESS_TOKEN is missing.');
  }

  const filter =
    `StandardStatus Eq 'Closed' ` +
    `And PostalCode Eq '${ZIP}' ` +
    `And City Eq 'Fountain Hills' ` +
    `And PropertyType Eq 'A' ` +
    `And CloseDate Ge ${FROM} ` +
    `And CloseDate Le ${TO}`;

  const params = new URLSearchParams({
    _filter: filter,
    _limit: '100',
    _page: String(page),
    _expand: 'CustomFields',
    _pagination: '1',
    _orderby: '-CloseDate,+ListingId'
  });

  const reply = await fetch(
    `https://replication.sparkapi.com/v1/listings?${params}`,
    {
      headers: {
        Authorization: `Bearer ${SPARK}`,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(26000)
    }
  );

  const json = await reply.json().catch(() => null);

  if (
    !reply.ok ||
    json?.D?.Success === false ||
    !Array.isArray(json?.D?.Results)
  ) {
    throw new Error(
      `Spark lookup failed (${reply.status}): ` +
      `${json?.D?.Message || json?.message || 'Invalid response'}`
    );
  }

  return {
    results: json.D.Results,
    total: num(json.D.Pagination?.TotalRows),
    totalPages: num(json.D.Pagination?.TotalPages),
    pageSize: num(json.D.Pagination?.PageSize),
    currentPage: num(json.D.Pagination?.CurrentPage)
  };
}

async function supabaseUpsert(rows) {
  const response = await fetch(
    `${SB}/rest/v1/armls_sold_properties?on_conflict=mls_number`,
    {
      method: 'POST',
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=representation'
      },
      body: JSON.stringify(rows),
      signal: AbortSignal.timeout(25000)
    }
  );

  const data = await response.json().catch(() => null);

  if (!response.ok || !Array.isArray(data)) {
    throw new Error(
      `Supabase upsert failed (${response.status}): ` +
      `${JSON.stringify(data)?.slice(0, 600) || 'No response'}`
    );
  }

  return data;
}

async function countSaved(numbers) {
  let present = 0;

  for (let i = 0; i < numbers.length; i += 50) {
    const clause = numbers
      .slice(i, i + 50)
      .map(x =>
        `"${String(x).replace(/["\\]/g, '')}"`
      )
      .join(',');

    const params = new URLSearchParams({
      select: 'mls_number',
      mls_number: `in.(${clause})`,
      limit: '50'
    });

    const response = await fetch(
      `${SB}/rest/v1/armls_sold_properties?${params}`,
      {
        headers: {
          apikey: KEY,
          Authorization: `Bearer ${KEY}`
        },
        signal: AbortSignal.timeout(12000)
      }
    );

    if (!response.ok) {
      throw new Error(
        `Saved-record verification failed (${response.status})`
      );
    }

    const rows = await response.json();

    present += rows.length;
  }

  return present;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  if (req.method !== 'POST') {
    return encodeResponse(res, 405, {
      success: false,
      error: 'POST only.'
    });
  }

  try {
    await authenticatedAdmin(req);

    const page = Number(req.body?.page);

    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000
    ) {
      return encodeResponse(res, 400, {
        success: false,
        error: 'Page must be an integer from 1 to 10000.'
      });
    }

    const commit = req.body?.commit === true;

    const fetched = await sparkPage(page);

    const total = fetched.total;

    const pages =
      Number.isInteger(total) && total >= 0
        ? Math.ceil(total / 100)
        : null;

    const expectedRows =
      pages === null
        ? null
        : Math.max(
            0,
            Math.min(100, total - (page - 1) * 100)
          );

    if (total === 0 && fetched.results.length === 0) {
      throw new Error(
        'Spark returned zero residential sales for Fountain Hills 85268. ' +
        'Verify the MLS property-type and city filters; no records saved.'
      );
    }

    if (
      pages === null ||
      page > pages ||
      (
        fetched.pageSize !== null &&
        fetched.pageSize !== 100
      ) ||
      (
        fetched.currentPage !== null &&
        fetched.currentPage !== page
      ) ||
      fetched.results.length !== expectedRows
    ) {
      throw new Error(
        'Unexpected Spark pagination (requested page ' + page +
        ', total ' + total +
        ', reported pages ' + fetched.totalPages +
        ', page size ' + fetched.pageSize +
        ', returned page ' + fetched.currentPage +
        ', rows ' + fetched.results.length +
        '); no records saved.'
      );
    }

    fetched.totalPages = pages;

    if (
      commit &&
      (
        req.body?.expectedTotal !== fetched.total ||
        req.body?.expectedTotalPages !== fetched.totalPages
      )
    ) {
      throw new Error(
        'Spark count changed or preview totals missing; no records saved.'
      );
    }

    const matched = fetched.results.filter(
      r => fountainHillsMatch(r) === 'match'
    );

    const review = fetched.results.filter(
      r => fountainHillsMatch(r) === 'review'
    ).length;

    if (matched.length !== fetched.results.length) {
      throw new Error(
        'Unexpected city or property type (' +
        matched.length + ' of ' +
        fetched.results.length +
        ' records matched; ' +
        review +
        ' missing city/type); no records saved.'
      );
    }

    const mapped = matched.map(mapRecord);

    if (
      mapped.some(x =>
        !x ||
        !/^\d{5,12}$/.test(x.mls_number) ||
        !x.property_address ||
        x.zip_code !== ZIP ||
        String(x.listing_status || '').toLowerCase() !== 'closed' ||
        !x.sold_date ||
        x.sold_date < FROM ||
        x.sold_date > TO
      )
    ) {
      throw new Error(
        'Incomplete or out-of-scope matched listing; no records saved.'
      );
    }

    const keys = mapped.map(x => x.mls_number);

    if (new Set(keys).size !== keys.length) {
      throw new Error(
        'Duplicate MLS numbers; no records saved.'
      );
    }

    const coverage = {
      livingSqft: mapped.filter(
        r => r.living_area_sqft != null
      ).length,

      lotSqft: mapped.filter(
        r => r.lot_sqft != null
      ).length,

      bedrooms: mapped.filter(
        r => r.bedrooms != null
      ).length,

      bathrooms: mapped.filter(
        r => r.bathrooms_total != null
      ).length
    };

    if (!commit) {
      return encodeResponse(res, 200, {
        success: true,
        mode: 'preview',
        zip: ZIP,
        from: FROM,
        to: TO,
        page,
        total: fetched.total,
        totalPages: fetched.totalPages,
        scanned: fetched.results.length,
        matched: mapped.length,
        review,
        dimensionCoverage: coverage,
        mlsNumbers: keys
      });
    }

    if (
      !Array.isArray(req.body?.expectedMls) ||
      JSON.stringify([...req.body.expectedMls].sort()) !==
      JSON.stringify([...keys].sort())
    ) {
      throw new Error(
        'Preview MLS numbers do not match current page; no records saved.'
      );
    }

    // Preserve existing populated information when Spark omits fields.

    const groups = new Map();

    for (const row of mapped) {
      for (const key of Object.keys(row)) {
        if (row[key] === null) {
          delete row[key];
        }
      }

      const signature = Object.keys(row).sort().join(',');

      if (!groups.has(signature)) {
        groups.set(signature, []);
      }

      groups.get(signature).push(row);
    }

    const written = [];

    for (const group of groups.values()) {
      written.push(...await supabaseUpsert(group));
    }

    const verified = await countSaved(keys);

    if (verified !== keys.length) {
      throw new Error(
        `Database verification found ${verified} of ${keys.length} ` +
        `MLS numbers. Review before retrying.`
      );
    }

    return encodeResponse(res, 200, {
      success: true,

      zip: ZIP,

      page,

      mode: 'committed',

      matched: keys.length,

      review,

      fetched: fetched.results.length,

      upserted: written.length,

      verified,

      sparkReportedTotal: fetched.total,

      dimensionCoverage: {
        livingSqft: mapped.filter(
          r => r.living_area_sqft != null
        ).length,

        lotSqft: mapped.filter(
          r => r.lot_sqft != null
        ).length,

        bedrooms: mapped.filter(
          r => r.bedrooms != null
        ).length,

        bathrooms: mapped.filter(
          r => r.bathrooms_total != null
        ).length
      },

      listingsWithImprovements:
        mapped.filter(row =>
          Object.keys(FIELDS).some(
            k => row[k] || row[`${k}_year`]
          )
        ).length,

      note:
        'Batch stored in Supabase; rerunning this page ' +
        'updates matching MLS numbers.'
    });

  } catch (err) {
    console.error(
      'ARMLS Fountain Hills sold import failed:',
      err
    );

    return encodeResponse(
      res,
      err.status || 500,
      {
        success: false,
        error: err.message || 'Import failed.'
      }
    );
  }
}
