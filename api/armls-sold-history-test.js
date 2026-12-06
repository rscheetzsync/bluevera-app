// BlueVera ARMLS Sold Property History
// Willo + Coronado + ZIP + Individual MLS Search
// Deploy to: api/armls-sold-history-test.js
// Authenticated administrator access only.
// No database writes.

const BASE = 'https://replication.sparkapi.com/v1';

const START_DATE = '2021-10-15';
const END_DATE = '2026-10-15';

const CATEGORIES = {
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

const normalizeEmail = v =>
  String(v ?? '').trim().toLowerCase();

const stringOrNull = v =>
  v == null || String(v).trim() === ''
    ? null
    : String(v).trim();

function numberOrNull(v) {
  return v == null ||
    v === '' ||
    !Number.isFinite(Number(v))
      ? null
      : Number(v);
}

function yearOrNull(v) {
  const n = numberOrNull(v);

  return Number.isInteger(n) &&
    n >= 1800 &&
    n <= 2027
      ? n
      : null;
}

function dateOrNull(v) {
  const s = stringOrNull(v);

  return s && /^\d{4}-\d{2}-\d{2}/.test(s)
    ? s.slice(0, 10)
    : null;
}

function deepFind(obj, key) {
  if (!obj || typeof obj !== 'object') {
    return null;
  }

  if (Object.prototype.hasOwnProperty.call(obj, key)) {
    return obj[key];
  }

  for (const value of Object.values(obj)) {
    const hit = deepFind(value, key);

    if (hit != null) return hit;
  }

  return null;
}

function address(f) {
  return stringOrNull(f.UnparsedAddress) ||
    stringOrNull([
      f.StreetNumber,
      f.StreetDirPrefix,
      f.StreetName,
      f.StreetSuffix
    ].filter(Boolean).join(' '));
}

function normalize(record) {
  const f = record.StandardFields || record;

  const custom =
    record.CustomFields ||
    f.CustomFields ||
    {};

  const updates = {};

  for (const [name, [yearLabel, scopeLabel]]
    of Object.entries(CATEGORIES)) {

    const year = yearOrNull(
      deepFind(custom, yearLabel)
    );

    const scope = stringOrNull(
      deepFind(custom, scopeLabel)
    );

    if (year != null || scope != null) {
      updates[name] = { year, scope };
    }
  }

  return {
    mls: stringOrNull(f.ListingId || f.MlsId),

    listingKey:
      stringOrNull(f.ListingKey || record.Id),

    address: address(f),

    city: stringOrNull(f.City),

    state: stringOrNull(f.StateOrProvince),

    zip: stringOrNull(f.PostalCode),

    parcel:
      stringOrNull(f.ParcelNumber || f.TaxParcelId),

    propertyType:
      stringOrNull(f.PropertyType),

    propertySubType:
      stringOrNull(f.PropertySubType),

    yearBuilt:
      yearOrNull(f.YearBuilt),

    sqft:
      numberOrNull(f.LivingArea) ??
      numberOrNull(f.BuildingAreaTotal) ??
      numberOrNull(deepFind(custom, 'Approx SQFT')),

    lotSqft:
      numberOrNull(f.LotSizeSquareFeet) ??
      numberOrNull(deepFind(custom, 'Approx Lot SqFt')),

    bedrooms:
      numberOrNull(f.BedsTotal) ??
      numberOrNull(f.BedroomsTotal) ??
      numberOrNull(deepFind(custom, '# Bedrooms')),

    bathrooms:
      numberOrNull(f.BathsTotal) ??
      numberOrNull(f.BathroomsTotalInteger) ??
      numberOrNull(deepFind(custom, 'Total Bathrooms')),

    status:
      stringOrNull(f.StandardStatus || f.MlsStatus),

    closeDate:
      dateOrNull(f.CloseDate),

    closePrice:
      numberOrNull(f.ClosePrice),

    remarks:
      stringOrNull(f.PublicRemarks),

    updates,

    updateCount:
      Object.keys(updates).length
  };
}


// ==========================================
// WILLO NEIGHBORHOOD
// Thomas to McDowell
// 7th Avenue to Central Avenue
// ZIP 85003
// ==========================================

function willoMatch(record) {

  const f = record.StandardFields || record;

  const sub = String(
    f.PropertySubType || ''
  ).trim().toLowerCase();

  if (sub && sub !== 'single family residence') {
    return 'outside';
  }

  if (!sub) return 'review';

  if (String(f.City || '').toLowerCase() !== 'phoenix') {
    return 'review';
  }

  const n = Number(
    f.StreetNumberInteger || f.StreetNumber
  );

  const dir = String(
    f.StreetDirPrefix || ''
  ).toUpperCase();

  const street = String(
    f.StreetName || ''
  ).trim().toUpperCase();

  const suffix = String(
    f.StreetSuffix || ''
  ).toUpperCase();

  if (!Number.isInteger(n) || n <= 0 || !street) {
    return 'review';
  }

  if (dir === 'W') {

    if (n >= 700) return 'outside';

    if (['THOMAS', 'MCDOWELL'].includes(street)) {
      return 'review';
    }

    const cross = [
      'EDGEMONT',
      'WINDSOR',
      'CAMBRIDGE',
      'WILSHIRE',
      'LEWIS',
      'VERNON',
      'MONTE VISTA',
      'CYPRESS',
      'HOLLY',
      'PALM',
      'GRANADA',
      'CORONADO',
      'ALMERIA',
      'ENCANTO',
      'VIRGINIA'
    ];

    return cross.includes(street)
      ? 'match'
      : 'review';
  }

  if (dir === 'N') {

    if (n < 1600 || n >= 2900) {
      return 'outside';
    }

    if (
      street === 'CENTRAL' ||
      /^7(?:TH)?$/.test(street)
    ) {
      return 'review';
    }

    if (
      /^[1-6](?:ST|ND|RD|TH)?$/.test(street) &&
      ['AVE', 'AVENUE'].includes(suffix)
    ) {
      return 'match';
    }

    if (['ST', 'STREET'].includes(suffix)) {
      return 'outside';
    }

    return 'review';
  }

  return ['E', 'S'].includes(dir)
    ? 'outside'
    : 'review';
}


// ==========================================
// CORONADO NEIGHBORHOOD PILOT
// Thomas to McDowell
// 7th Street to 16th Street
// ZIP 85006
// Address-grid screening, not official polygon.
// ==========================================

function coronadoMatch(record) {

  const f = record.StandardFields || record;

  const sub = String(
    f.PropertySubType || ''
  ).trim().toLowerCase();

  if (sub && sub !== 'single family residence') {
    return 'outside';
  }

  if (
    !sub ||
    String(f.City || '').trim().toLowerCase() !== 'phoenix'
  ) {
    return 'review';
  }

  const n = Number(
    f.StreetNumberInteger || f.StreetNumber
  );

  const dir = String(
    f.StreetDirPrefix || ''
  ).trim().toUpperCase();

  const street = String(
    f.StreetName || ''
  ).trim().toUpperCase();

  const suffix = String(
    f.StreetSuffix || ''
  ).trim().toUpperCase();

  if (!Number.isInteger(n) || n <= 0 || !street) {
    return 'review';
  }

  if (dir === 'E') {

    if (n < 700 || n >= 1600) {
      return 'outside';
    }

    if (
      ['THOMAS', 'MCDOWELL'].includes(street) ||
      n === 700
    ) {
      return 'review';
    }

    const cross = [
      'VIRGINIA',
      'CAMBRIDGE',
      'WINDSOR',
      'WILSHIRE',
      'LEWIS',
      'VERNON',
      'YALE',
      'OAK',
      'SHERIDAN',
      'ROANOKE',
      'MONTE VISTA',
      'CYPRESS',
      'HOLLY',
      'PALM',
      'GRANADA',
      'CORONADO',
      'ALMERIA',
      'ENCANTO',
      'EDGEMONT'
    ];

    return cross.includes(street)
      ? 'match'
      : 'review';
  }

  if (dir === 'N') {

    if (n < 1600 || n >= 2900) {
      return 'outside';
    }

    const numbered =
      /^(\d+)(?:ST|ND|RD|TH)?$/.exec(street);

    if (
      !numbered ||
      !['ST', 'STREET'].includes(suffix)
    ) {
      return 'review';
    }

    const k = Number(numbered[1]);

    if (k === 7 || k === 16 || n === 1600) {
      return 'review';
    }

    return k >= 8 && k <= 15
      ? 'match'
      : 'outside';
  }

  return ['W', 'S'].includes(dir)
    ? 'outside'
    : 'review';
}


function validDate(s) {

  return /^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !Number.isNaN(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
}


// ==========================================
// ADMIN AUTHORIZATION
// ==========================================

async function requireAdmin(req) {

  const bearer = /^Bearer\s+(.+)$/i.exec(
    String(req.headers.authorization || '')
  );

  if (!bearer) {
    return {
      status: 401,
      error: 'Missing Supabase admin access token.'
    };
  }

  const base = String(
    process.env.SUPABASE_URL || ''
  ).replace(/\/$/, '');

  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!base || !serviceKey) {
    return {
      status: 503,
      error: 'Supabase environment variables are missing.'
    };
  }

  const identity = await fetch(
    `${base}/auth/v1/user`,
    {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${bearer[1]}`
      },

      signal: AbortSignal.timeout(10000)
    }
  );

  if (!identity.ok) {
    return {
      status: 401,
      error: 'Admin session invalid or expired.'
    };
  }

  const user = await identity.json();

  if (!user?.id || !normalizeEmail(user.email)) {
    return {
      status: 401,
      error: 'Invalid Supabase user identity.'
    };
  }

  const query = new URLSearchParams({
    select: 'email,role,is_active',
    is_active: 'eq.true',
    limit: '100'
  });

  const response = await fetch(
    `${base}/rest/v1/admin_users?${query}`,
    {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`
      },

      signal: AbortSignal.timeout(10000)
    }
  );

  if (!response.ok) {
    return {
      status: 503,
      error: `Admin lookup failed (${response.status}).`
    };
  }

  const admins = await response.json();

  if (!Array.isArray(admins)) {
    return {
      status: 503,
      error: 'Unexpected admin lookup response.'
    };
  }

  const approved = admins.some(a =>
    a.is_active === true &&
    normalizeEmail(a.email) === normalizeEmail(user.email) &&
    ['admin', 'super_admin'].includes(
      String(a.role || '').trim().toLowerCase()
    )
  );

  if (!approved) {
    return {
      status: 403,
      error: 'Active BlueVera administrator required.'
    };
  }

  return { ok: true };
}


// ==========================================
// SPARK ARMLS CONNECTION
// ==========================================

async function fetchSpark(
  params,
  includePagination = false
) {

  const token = process.env.SPARK_ACCESS_TOKEN;

  if (!token) {
    throw new Error(
      'SPARK_ACCESS_TOKEN is missing in Vercel.'
    );
  }

  const response = await fetch(
    `${BASE}/listings?${params}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json'
      },

      signal: AbortSignal.timeout(24000)
    }
  );

  const json = await response.json()
    .catch(() => null);

  if (!json) {
    throw new Error(
      `Spark returned invalid JSON (${response.status}).`
    );
  }

  if (!response.ok || json?.D?.Success === false) {

    throw new Error(
      json?.D?.Message ||
      json?.message ||
      `Spark query rejected (${response.status}).`
    );
  }

  const results =
    Array.isArray(json?.D?.Results)
      ? json.D.Results
      : [];

  if (includePagination) {
    return {
      results,
      pagination: json?.D?.Pagination || null
    };
  }

  return results;
}


// ==========================================
// MAIN API HANDLER
// ==========================================

export default async function handler(req, res) {

  res.setHeader(
    'Cache-Control',
    'private, no-store'
  );

  res.setHeader(
    'Content-Type',
    'application/json; charset=utf-8'
  );

  if (req.method !== 'GET') {
    return res.status(405).json({
      success: false,
      error: 'Read-only: GET only.'
    });
  }

  try {

    const admin = await requireAdmin(req);

    if (!admin.ok) {
      return res.status(admin.status).json({
        success: false,
        error: admin.error
      });
    }

  } catch (err) {

    console.error(
      'Sold history authorization failed:',
      err?.message
    );

    return res.status(503).json({
      success: false,
      error: 'Admin verification failed.'
    });
  }

  try {

    const mls = String(
      req.query?.mls || ''
    ).trim();

    // INDIVIDUAL MLS LOOKUP

    if (mls) {

      if (!/^\d{5,12}$/.test(mls)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid MLS number.'
        });
      }

      const params = new URLSearchParams({
        _filter: `ListingId Eq '${mls}'`,
        _limit: '1',
        _expand: 'CustomFields'
      });

      const result = (
        await fetchSpark(params)
      )[0];

      if (!result) {
        return res.status(404).json({
          success: false,
          error: `MLS ${mls} not returned by Spark.`
        });
      }

      const row = normalize(result);

      const isClosed =
        String(row.status || '').toLowerCase() === 'closed';

      return res.status(200).json({
        success: true,
        mode: 'SOLD_SINGLE_READ_ONLY',
        mls,
        isClosed,
        status: row.status,
        saved: false,
        row: isClosed ? row : null
      });
    }


    // ZIP AND NEIGHBORHOOD SEARCH

    const zip = String(
      req.query?.zip || ''
    ).trim();

    const limit = Number(
      req.query?.limit ?? 25
    );

    const page = Number(
      req.query?.page ?? 1
    );

    if (!/^\d{5}$/.test(zip)) {
      return res.status(400).json({
        success: false,
        error: 'Enter a five-digit ZIP code.'
      });
    }

    if (
      ![25, 50, 100].includes(limit) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 1000
    ) {
      return res.status(400).json({
        success: false,
        error: 'Invalid batch size or page.'
      });
    }

    const willo =
      req.query?.neighborhood === 'willo';

    const coronado =
      req.query?.neighborhood === 'coronado';

    const neighborhood =
      willo || coronado;

    const classify =
      coronado ? coronadoMatch : willoMatch;

    if (req.query?.neighborhood && !neighborhood) {
      return res.status(400).json({
        success: false,
        error: 'Unknown neighborhood.'
      });
    }

    const from = neighborhood
      ? String(req.query?.from || '2011-01-01')
      : START_DATE;

    const today = new Intl.DateTimeFormat(
      'en-CA',
      {
        timeZone: 'America/Phoenix',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }
    ).format(new Date());

    const to = neighborhood
      ? String(req.query?.to || today)
      : END_DATE;

    if (
      neighborhood &&
      (
        zip !== (coronado ? '85006' : '85003') ||
        !validDate(from) ||
        !validDate(to) ||
        from > to ||
        to > today
      )
    ) {
      return res.status(400).json({
        success: false,
        error:
          'Neighborhood requires its configured ZIP and valid dates.'
      });
    }

    const filter =
      `StandardStatus Eq 'Closed' ` +
      `And PostalCode Eq '${zip}' ` +
      `And CloseDate Ge ${from} ` +
      `And CloseDate Le ${to}`;

    const params = new URLSearchParams({
      _filter: filter,
      _limit: String(limit),
      _page: String(page),
      _expand: 'CustomFields',
      _pagination: '1',
      ...(neighborhood ? { _orderby: 'ListingId' } : {})
    });

    const spark = await fetchSpark(params, true);

    const candidates = spark.results;

    const rows = (
      neighborhood
        ? candidates.filter(
            r => classify(r) === 'match'
          )
        : candidates
    ).map(normalize);

    const review = neighborhood
      ? candidates
          .filter(r => classify(r) === 'review')
          .map(normalize)
          .map(({
            mls,
            address,
            propertySubType,
            closeDate
          }) => ({
            mls,
            address,
            propertySubType,
            closeDate
          }))
      : [];

    const rawTotal =
      spark.pagination?.TotalRows;

    const totalSold =
      rawTotal != null &&
      Number.isSafeInteger(Number(rawTotal))
        ? Number(rawTotal)
        : null;

    const totalPages =
      spark.pagination?.TotalPages != null &&
      Number.isSafeInteger(
        Number(spark.pagination.TotalPages)
      )
        ? Number(spark.pagination.TotalPages)
        : null;

    return res.status(200).json({

      success: true,

      mode: coronado
        ? 'SOLD_CORONADO_HISTORY_READ_ONLY'
        : willo
          ? 'SOLD_WILLO_HISTORY_READ_ONLY'
          : 'SOLD_ZIP_HISTORY_READ_ONLY',

      zip,

      page,

      limit,

      from,

      to,

      fetched: rows.length,

      scanned: candidates.length,

      review,

      candidateTotal: totalSold,

      matchedUpdates:
        rows.filter(
          row => row.updateCount > 0
        ).length,

      categoryCounts:
        Object.fromEntries(
          Object.keys(CATEGORIES).map(k => [
            k,
            rows.filter(
              row => row.updates[k]
            ).length
          ])
        ),

      totalSold:
        neighborhood ? null : totalSold,

      totalPages,

      hasNextPage:
        totalPages !== null
          ? page < totalPages
          : candidates.length === limit,

      rows
    });

  } catch (err) {

    console.error(
      'Sold history Spark lookup failed:',
      err?.message
    );

    return res.status(502).json({
      success: false,
      error: err?.message || 'Spark lookup failed.'
    });
  }
}
