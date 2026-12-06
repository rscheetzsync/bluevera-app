
import { createHash } from 'node:crypto';

// BlueVera Coronado Historical MLS Import
// First 30 batches only.
// ZIP 85006 | January 1, 2011 – December 5, 2026
// Administrator access required.

const SB = String(
  process.env.SUPABASE_URL || ''
).replace(/\/$/, '');

const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SPARK = process.env.SPARK_ACCESS_TOKEN;

const ZIP = '85006';
const FROM = '2011-01-01';
const TO = '2026-12-05';

const MAX_PAGES = 30;
const EXPECTED_TOTAL = 6687;
const PAGE_SIZE = 100;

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

function year(x) {
  const n = num(x);

  return Number.isInteger(n) &&
    n >= 1800 &&
    n <= 2027
      ? n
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

    if (n !== null && predicate(n)) {
      return n;
    }
  }

  return null;
}


// ==========================================
// ADMIN AUTHENTICATION
// ==========================================

async function authenticatedAdmin(req) {

  const bearer = /^Bearer\s+(.+)$/i.exec(
    String(req.headers.authorization || '')
  );

  if (!bearer) {
    throw Object.assign(
      new Error('BlueVera admin login required.'),
      { status: 401 }
    );
  }

  if (!SB || !KEY) {
    throw Object.assign(
      new Error('Supabase environment is missing.'),
      { status: 503 }
    );
  }

  const identity = await fetch(
    `${SB}/auth/v1/user`,
    {
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${bearer[1]}`
      },

      signal: AbortSignal.timeout(10000)
    }
  );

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

  const adminsResponse = await fetch(
    `${SB}/rest/v1/admin_users?select=email,role,is_active&is_active=eq.true&limit=100`,
    {
      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`
      },

      signal: AbortSignal.timeout(10000)
    }
  );

  if (!adminsResponse.ok) {
    throw new Error(
      'Admin lookup failed.'
    );
  }

  const admins = await adminsResponse.json();

  const approved =
    Array.isArray(admins) &&
    admins.some(a =>
      a.is_active === true &&
      normalizeEmail(a.email) === normalizeEmail(user.email) &&
      ['admin', 'super_admin'].includes(
        String(a.role || '').trim().toLowerCase()
      )
    );

  if (!approved) {
    throw Object.assign(
      new Error('Active BlueVera administrator required.'),
      { status: 403 }
    );
  }

  return user;
}


// ==========================================
// CORONADO NEIGHBORHOOD FILTER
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


// ==========================================
// MLS DATABASE FIELD MAPPING
// ==========================================

function mapRecord(record) {

  const f = record.StandardFields || record;

  const custom =
    record.CustomFields ||
    f.CustomFields ||
    {};

  const mls = textOrNull(
    f.ListingId || f.MlsId
  );

  if (!mls) return null;

  const addr =
    textOrNull(f.UnparsedAddress) ||
    textOrNull([
      f.StreetNumber,
      f.StreetDirPrefix,
      f.StreetName,
      f.StreetSuffix
    ].filter(Boolean).join(' '));

  const row = {

    listing_key:
      textOrNull(f.ListingKey || record.Id),

    mls_number:
      mls,

    property_address:
      addr,

    city:
      textOrNull(f.City),

    state:
      textOrNull(f.StateOrProvince),

    zip_code:
      textOrNull(f.PostalCode),

    parcel_number:
      textOrNull(f.ParcelNumber || f.TaxParcelId),

    property_type:
      textOrNull(f.PropertyType),

    year_built:
      year(f.YearBuilt),

    living_area_sqft:
      firstNumber([
        f.LivingArea,
        f.LivingAreaSqFt,
        f.LivingAreaSquareFeet,
        deepFind(custom, 'Approx SQFT'),
        deepFind(custom, 'Approx SqFt'),
        deepFind(custom, 'Living SqFt'),
        deepFind(custom, 'Living Area'),
        f.BuildingAreaTotal
      ], n => n > 0 && n < 1000000),

    lot_sqft:
      firstNumber([
        f.LotSizeSquareFeet,
        deepFind(custom, 'Approx Lot SqFt'),
        /^(square feet|sq\.?\s*ft\.?|sqft)$/i.test(
          String(f.LotSizeUnits || '').trim()
        )
          ? f.LotSizeArea
          : null
      ], n => n > 0),

    bedrooms:
      firstNumber([
        f.BedsTotal,
        f.BedroomsTotal,
        deepFind(custom, '# Bedrooms')
      ], n => Number.isInteger(n) && n >= 0),

    bathrooms_total:
      firstNumber([
        f.BathsTotal,
        f.BathroomsTotalInteger,
        deepFind(custom, 'Total Bathrooms')
      ], n => n >= 0),

    sold_date:
      /^\d{4}-\d{2}-\d{2}/.test(
        String(f.CloseDate || '')
      )
        ? String(f.CloseDate).slice(0, 10)
        : null,

    sold_price:
      num(f.ClosePrice),

    listing_status:
      textOrNull(f.StandardStatus || f.MlsStatus),

    updated_at:
      new Date().toISOString()
  };

  for (
    const [field, [yearLabel, scopeLabel]]
    of Object.entries(FIELDS)
  ) {

    row[field] = textOrNull(
      deepFind(custom, scopeLabel)
    );

    row[`${field}_year`] = year(
      deepFind(custom, yearLabel)
    );
  }

  return row;
}


// ==========================================
// RETRIEVE SPARK PAGE
// ==========================================

async function sparkPage(page) {

  if (!SPARK) {
    throw new Error(
      'SPARK_ACCESS_TOKEN is missing.'
    );
  }

  const filter =
    `StandardStatus Eq 'Closed' ` +
    `And PostalCode Eq '${ZIP}' ` +
    `And CloseDate Ge ${FROM} ` +
    `And CloseDate Le ${TO}`;

  const params = new URLSearchParams({
    _filter: filter,
    _limit: String(PAGE_SIZE),
    _page: String(page),
    _expand: 'CustomFields',
    _pagination: '1',
    _orderby: 'ListingId'
  });

  const response = await fetch(
    `https://replication.sparkapi.com/v1/listings?${params}`,
    {
      headers: {
        Authorization: `Bearer ${SPARK}`,
        Accept: 'application/json'
      },

      signal: AbortSignal.timeout(26000)
    }
  );

  const json = await response.json()
    .catch(() => null);

  if (
    !response.ok ||
    json?.D?.Success === false ||
    !Array.isArray(json?.D?.Results)
  ) {

    throw new Error(
      `Spark lookup failed (${response.status}): ` +
      `${json?.D?.Message || json?.message || 'Invalid response'}`
    );
  }

  return {
    results: json.D.Results,
    total: num(json.D.Pagination?.TotalRows),
    totalPages: num(json.D.Pagination?.TotalPages)
  };
}


// ==========================================
// PROTECT AND VERIFY EXISTING RECORDS
// ==========================================

async function countSaved(numbers) {

  let present = 0;

  for (let i = 0; i < numbers.length; i += 50) {

    const clause = numbers
      .slice(i, i + 50)
      .map(x => `"${String(x).replace(/["\\]/g, '')}"`)
      .join(',');

    const params = new URLSearchParams({
      select: 'mls_number,zip_code',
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

    if (!Array.isArray(rows)) {
      throw new Error('Invalid database response.');
    }

    if (rows.some(row => row.zip_code !== ZIP)) {
      throw new Error(
        'Existing MLS number belongs to another ZIP. Import stopped.'
      );
    }

    present += rows.length;
  }

  return present;
}


// ==========================================
// SUPABASE UPSERT
// ==========================================

async function supabaseUpsert(rows) {

  if (!rows.length) return [];

  const response = await fetch(
    `${SB}/rest/v1/armls_sold_properties?on_conflict=mls_number`,
    {
      method: 'POST',

      headers: {
        apikey: KEY,
        Authorization: `Bearer ${KEY}`,
        'Content-Type': 'application/json',
        Prefer:
          'resolution=merge-duplicates,return=representation'
      },

      body: JSON.stringify(rows),

      signal: AbortSignal.timeout(25000)
    }
  );

  const data = await response.json()
    .catch(() => null);

  if (!response.ok || !Array.isArray(data)) {

    throw new Error(
      `Supabase upsert failed (${response.status}): ` +
      `${JSON.stringify(data)?.slice(0, 600) || 'No response'}`
    );
  }

  return data;
}


// ==========================================
// MAIN CORONADO IMPORT HANDLER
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

  if (req.method !== 'POST') {

    return res.status(405).json({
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
      page > MAX_PAGES
    ) {

      return res.status(400).json({
        success: false,
        error: 'Allowed Coronado candidate pages: 1–30.'
      });
    }

    const commit =
      req.body?.commit === true;

    const fetched =
      await sparkPage(page);

    // Confirm original search candidate count.

    if (
      fetched.total !== EXPECTED_TOTAL ||
      fetched.results.length !== PAGE_SIZE
    ) {

      throw new Error(
        'Spark candidate count changed. Repeat the read-only search before importing.'
      );
    }

    const matched = fetched.results.filter(
      r => coronadoMatch(r) === 'match'
    );

    const review = fetched.results.filter(
      r => coronadoMatch(r) === 'review'
    ).length;

    const mapped = matched.map(mapRecord);

    // Validate every property before allowing writes.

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
        'Incomplete or out-of-scope listing. No records saved.'
      );
    }

    const keys =
      mapped.map(x => x.mls_number);

    if (new Set(keys).size !== keys.length) {

      throw new Error(
        'Duplicate MLS numbers found. No records saved.'
      );
    }

    const dimensionCoverage = {

      livingSqft:
        mapped.filter(r => r.living_area_sqft != null).length,

      lotSqft:
        mapped.filter(r => r.lot_sqft != null).length,

      bedrooms:
        mapped.filter(r => r.bedrooms != null).length,

      bathrooms:
        mapped.filter(r => r.bathrooms_total != null).length
    };

    // ==========================================
    // READ-ONLY PREVIEW
    // ==========================================

    if (!commit) {

      return res.status(200).json({

        success: true,

        mode: 'preview',

        neighborhood: 'Coronado',

        zip: ZIP,

        page,

        scanned: fetched.results.length,

        matched: mapped.length,

        review,

        dimensionCoverage,

        mlsNumbers: keys
      });
    }

    // Require the previewed MLS numbers to match.

    if (
      !Array.isArray(req.body?.expectedMls) ||
      JSON.stringify([...req.body.expectedMls].sort()) !==
      JSON.stringify([...keys].sort())
    ) {

      throw new Error(
        'Preview MLS numbers do not match current page. No records saved.'
      );
    }

    // Protect existing records assigned to another ZIP.

    await countSaved(keys);

    // Preserve populated database fields when the
    // incoming MLS record contains missing values.

    const groups = new Map();

    for (const row of mapped) {

      for (const key of Object.keys(row)) {

        if (row[key] === null) {
          delete row[key];
        }
      }

      const signature =
        Object.keys(row).sort().join(',');

      if (!groups.has(signature)) {
        groups.set(signature, []);
      }

      groups.get(signature).push(row);
    }

    const written = [];

    for (const group of groups.values()) {

      written.push(
        ...await supabaseUpsert(group)
      );
    }

    const verified =
      await countSaved(keys);

    if (verified !== keys.length) {

      throw new Error(
        `Database verification found ${verified} of ${keys.length} MLS numbers. Review before retrying.`
      );
    }

    const listingsWithImprovements =
      mapped.filter(row =>
        Object.keys(FIELDS).some(k =>
          row[k] || row[`${k}_year`]
        )
      ).length;

    return res.status(200).json({

      success: true,

      mode: 'committed',

      neighborhood: 'Coronado',

      zip: ZIP,

      page,

      matched: keys.length,

      review,

      fetched: fetched.results.length,

      upserted: written.length,

      verified,

      sparkReportedTotal: fetched.total,

      dimensionCoverage,

      listingsWithImprovements,

      note:
        'Coronado history stored in Supabase. Existing Willo records are unchanged.'
    });

  } catch (err) {

    console.error(
      'Coronado historical import failed:',
      err?.message
    );

    return res.status(err.status || 500).json({

      success: false,

      error:
        err?.message || 'Coronado import failed.'
    });
  }
}
