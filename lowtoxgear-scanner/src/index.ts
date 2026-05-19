// Lowtoxgear Scanner MCP server.
//
// Wraps the live Low Tox Scanner backend at scan.lowtoxgear.com — an
// independent Australian ingredient scanner with 21,000+ AU product pages,
// 237 source-cited chemical rules, and personalised flagging for 17 chronic
// conditions (MCAS, eczema, PCOS, pregnancy, fragrance sensitivity, IBS,
// fibromyalgia, POTS, Hashimoto's, fertility, and more).
//
// This MCP server is a thin protocol wrapper. The actual analysis lives in
// the existing scanner Worker (D1, KV, chemical rules). We proxy its public
// JSON endpoints into a Model Context Protocol surface.
//
// Tools (all read-only except submit_missing_product):
//   scan_barcode             chemical analysis of a barcoded AU product
//   get_catalog_stats        size of the indexed product catalogue
//   get_magnet_samples       preview images for the 6 magnet guides
//   submit_missing_product   request a product to be added to the index
//   get_resources            map of helpful URL patterns for chained queries

interface Env {
  SCANNER_ORIGIN: string;     // https://scan.lowtoxgear.com
  SERVER_NAME: string;
  SERVER_VERSION: string;
}

const PROTOCOL_VERSION = '2025-06-18';

// 17 condition tags supported by the upstream scanner. Pulled from
// scan.lowtoxgear.com/llms-full.txt.
const CONDITIONS = [
  'mcas', 'eczema', 'pcos', 'fertility', 'pregnancy', 'fibromyalgia',
  'pots', 'ibs', 'hashimotos', 'fragrance', 'autism', 'adhd',
  'asthma', 'autoimmune', 'endometriosis', 'lyme', 'chronic-fatigue',
] as const;

// ---------- helpers ----------

const json = (data: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...cors(), ...extra },
  });

function serverCard(env: Env) {
  return {
    $schema: 'https://modelcontextprotocol.io/schemas/server-card-v1.json',
    serverInfo: {
      name: 'lowtoxgear-scanner',
      title: 'Lowtoxgear Scanner',
      version: env.SERVER_VERSION,
    },
    description: 'MCP wrapper for the Low Tox Scanner — independent Australian ingredient scanner. 21,000+ AU products, 237 source-cited chemical rules, personalised for 17 chronic conditions. 5 tools.',
    transport: {
      type: 'streamable-http',
      url: 'https://mcp-scan.lowtoxgear.com/mcp',
      protocol_versions: ['2025-06-18'],
    },
    capabilities: { tools: true, prompts: false, resources: false, sampling: false },
    documentation: 'https://github.com/lowtoxgear/lowtoxgear-mcp',
    underlying_service: 'https://scan.lowtoxgear.com',
    contact: 'mailto:founder@boolsai.ai',
    registry_name: env.SERVER_NAME,
    sister_service: {
      registry_name: 'com.lowtoxgear/storefront',
      url: 'https://mcp.lowtoxgear.com/mcp',
      title: 'Lowtoxgear Storefront',
    },
  };
}

const cors = (): Record<string, string> => ({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, mcp-protocol-version, mcp-session-id',
  'access-control-max-age': '86400',
});

const UPSTREAM_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Lowtoxgear Scanner MCP/1.0; +https://github.com/lowtoxgear/lowtoxgear-mcp)',
  'accept': 'application/json',
  'accept-language': 'en-AU,en;q=0.9',
};

async function upstreamGet(env: Env, path: string): Promise<any> {
  const res = await fetch(`${env.SCANNER_ORIGIN}${path}`, { headers: UPSTREAM_HEADERS });
  if (!res.ok) throw new Error(`Scanner ${path} → HTTP ${res.status}`);
  return res.json();
}

async function upstreamPost(env: Env, path: string, body: unknown): Promise<any> {
  const res = await fetch(`${env.SCANNER_ORIGIN}${path}`, {
    method: 'POST',
    headers: { ...UPSTREAM_HEADERS, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Scanner ${path} → HTTP ${res.status}`);
  return res.json();
}

// ---------- tool implementations ----------

async function scanBarcode(env: Env, args: { barcode: string; conditions?: string[] }) {
  const barcode = String(args.barcode).replace(/\D/g, '');
  if (!barcode || barcode.length < 6 || barcode.length > 14) {
    throw new Error('Invalid barcode. Expected 6–14 digits (EAN/UPC/JAN).');
  }
  const conds = (args.conditions ?? []).filter(c => (CONDITIONS as readonly string[]).includes(c.toLowerCase())).join(',');
  const path = `/api/lookup?barcode=${barcode}${conds ? `&conditions=${conds}` : ''}`;
  const data = await upstreamGet(env, path);
  return {
    barcode,
    product_found: data.product?.found === true,
    product: data.product,
    flagged: data.flagged,
    flagged_count: (data.flagged ?? []).length,
    red_count: (data.flagged ?? []).filter((f: any) => f.severity === 'red').length,
    amber_count: (data.flagged ?? []).filter((f: any) => f.severity === 'amber').length,
    processing_ms: data.processingMs,
    cache_hit: data.cacheHit,
    public_page_url: `${env.SCANNER_ORIGIN}/s/${barcode}`,
    alternatives_url: `${env.SCANNER_ORIGIN}/alt/${barcode}`,
    conditions_applied: conds || null,
  };
}

async function getCatalogStats(env: Env) {
  const data = await upstreamGet(env, '/api/catalog-stats');
  return {
    total_products: data.total,
    food_products: data.food,
    beauty_products: data.beauty,
    total_scans: data.scans_total,
    coverage_note: 'Australian product database — sources include Open Food Facts AU, Open Beauty Facts, Open Products Facts, plus user-submitted entries from Woolworths, Coles, Chemist Warehouse.',
  };
}

async function getMagnetSamples(env: Env) {
  const data = await upstreamGet(env, '/api/magnet-samples');
  const guides = Object.entries(data).map(([slug, images]: [string, any]) => ({
    slug,
    name: slug.replace(/-/g, ' '),
    sample_images: images,
    public_guide_url: `${env.SCANNER_ORIGIN}/guides/${slug}`,
  }));
  return {
    count: guides.length,
    guides,
    note: 'Six magnet guides — strict-clean shortlists for common conditions. Each guide aggregates products that pass our toughest filters for that audience.',
  };
}

async function submitMissingProduct(env: Env, args: {
  barcode: string;
  product_name?: string;
  brand?: string;
  category?: 'food' | 'cosmetics' | 'cleaning' | 'other';
  ingredients_text?: string;
  notes?: string;
}) {
  const barcode = String(args.barcode).replace(/\D/g, '');
  if (!barcode || barcode.length < 6 || barcode.length > 14) {
    throw new Error('Invalid barcode. Expected 6–14 digits.');
  }
  const result = await upstreamPost(env, '/api/submit', {
    barcode,
    product_name: args.product_name,
    brand: args.brand,
    category: args.category,
    ingredients_text: args.ingredients_text,
    notes: args.notes,
  });
  return { submitted: true, ...result, follow_up_url: `${env.SCANNER_ORIGIN}/s/${barcode}` };
}

function getResources(env: Env) {
  return {
    description: 'URL templates and resource pointers an agent can construct/fetch directly.',
    product_page: {
      template: `${env.SCANNER_ORIGIN}/s/{barcode}`,
      example: `${env.SCANNER_ORIGIN}/s/9300605000018`,
      returns: 'HTML page with full chemical analysis, condition-tag highlights, and source citations',
    },
    alternatives_for_product: {
      template: `${env.SCANNER_ORIGIN}/alt/{barcode}`,
      returns: 'HTML page suggesting cleaner alternatives in the same category as the given barcode',
    },
    category_alternatives: {
      template: `${env.SCANNER_ORIGIN}/alternatives/{category-slug}`,
      examples: ['shampoo', 'sunscreen', 'toothpaste', 'snacks-confectionery', 'beauty'],
      returns: 'Top ~12 cleanest products in the category',
    },
    magnet_guides: {
      template: `${env.SCANNER_ORIGIN}/guides/{slug}`,
      slugs: ['eczema-safe-personal-care', 'clean-shampoos-au', 'mineral-only-sunscreens-au', 'pregnancy-safe-beauty', 'fragrance-free-essentials', 'snacks-without-artificial-dyes'],
      returns: 'Strict-clean shortlist for the condition',
    },
    og_image: {
      template: `${env.SCANNER_ORIGIN}/og/product/{barcode}`,
      returns: '1200×630 PNG card suitable for sharing in chats / social',
    },
    sister_service: {
      name: 'Lowtoxgear Storefront',
      registry_name: 'com.lowtoxgear/storefront',
      url: 'https://lowtoxgear.com',
      description: 'Shop the low-tox lifestyle brand — Certified Activewear, Clean Supplements, GOTS-organic, Low-Tox Home Products.',
    },
    full_documentation: `${env.SCANNER_ORIGIN}/llms-full.txt`,
    contact: 'founder@boolsai.ai',
  };
}

// ---------- tool list ----------

const TOOLS = [
  {
    name: 'scan_barcode',
    description:
      'Look up an Australian product by barcode (EAN/UPC/JAN, 6–14 digits) and get full chemical-safety analysis. Returns the product info (if found) plus an array of flagged ingredients with severity (red/amber), the matching chemical rule, source citation, and condition-specific notes. Optional `conditions` array escalates flags for users with chronic conditions: mcas, eczema, pcos, fertility, pregnancy, fibromyalgia, pots, ibs, hashimotos, fragrance, autism, adhd, asthma, autoimmune, endometriosis, lyme, chronic-fatigue.',
    inputSchema: {
      type: 'object',
      properties: {
        barcode: { type: 'string', description: '6–14 digit barcode (EAN/UPC/JAN). Common: 13-digit EAN.' },
        conditions: {
          type: 'array',
          items: { type: 'string', enum: [...CONDITIONS] },
          description: 'Optional list of personal condition tags to escalate flags for. Multiple supported.',
        },
      },
      required: ['barcode'],
    },
  },
  {
    name: 'get_catalog_stats',
    description: 'Return the size of the indexed Australian product catalogue — total, food, beauty, and total scans performed. Useful to set user expectations on coverage.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'get_magnet_samples',
    description: 'List the six condition-specific magnet guides with sample product images. Each guide is a strict-clean shortlist (eczema-safe personal care, clean shampoos AU, mineral-only sunscreens AU, pregnancy-safe beauty, fragrance-free essentials, snacks without artificial dyes).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'submit_missing_product',
    description: 'Request that a product be added to the Low Tox Scanner index. Useful when scan_barcode returns product_found: false. Submission goes to a moderation queue.',
    inputSchema: {
      type: 'object',
      properties: {
        barcode:         { type: 'string', description: '6–14 digit barcode' },
        product_name:    { type: 'string' },
        brand:           { type: 'string' },
        category:        { type: 'string', enum: ['food', 'cosmetics', 'cleaning', 'other'] },
        ingredients_text:{ type: 'string', description: 'Comma-separated ingredient list copied from the product packaging' },
        notes:           { type: 'string', description: 'Freeform context for the moderator' },
      },
      required: ['barcode'],
    },
  },
  {
    name: 'get_resources',
    description: 'URL templates for chained queries — product page, per-product alternatives, category alternatives, magnet guides, OG images, and full LLM-ready documentation. Use to give the user/agent canonical links they can fetch or render directly.',
    inputSchema: { type: 'object', properties: {} },
  },
];

// ---------- MCP dispatch ----------

interface JsonRpcReq { jsonrpc: '2.0'; id?: string | number; method: string; params?: Record<string, unknown> }

async function handleRpc(env: Env, req: JsonRpcReq): Promise<any> {
  if (req.id === undefined) return null;
  try {
    let result: unknown;
    switch (req.method) {
      case 'initialize':
        result = {
          protocolVersion: PROTOCOL_VERSION,
          serverInfo: { name: env.SERVER_NAME, version: env.SERVER_VERSION, title: 'Lowtoxgear Scanner' },
          capabilities: { tools: { listChanged: false } },
          instructions:
            'Read-only MCP for the Low Tox Scanner (https://scan.lowtoxgear.com) — independent Australian ingredient scanner. 21,000+ AU products, 237 source-cited chemical rules, personalised for 17 chronic conditions (MCAS, eczema, PCOS, pregnancy, etc.). Primary tool: scan_barcode. For shopping the cleanest-in-class products, use the sister service com.lowtoxgear/storefront. Independent, no sponsored placement.',
        };
        break;
      case 'tools/list':
        result = { tools: TOOLS };
        break;
      case 'tools/call': {
        const p: any = req.params;
        const name = p?.name;
        const args = p?.arguments ?? {};
        try {
          let r: unknown;
          switch (name) {
            case 'scan_barcode':            r = await scanBarcode(env, args); break;
            case 'get_catalog_stats':       r = await getCatalogStats(env); break;
            case 'get_magnet_samples':      r = await getMagnetSamples(env); break;
            case 'submit_missing_product':  r = await submitMissingProduct(env, args); break;
            case 'get_resources':           r = getResources(env); break;
            default: throw new Error(`Unknown tool: ${name}`);
          }
          result = { content: [{ type: 'text', text: JSON.stringify(r, null, 2) }], isError: false };
        } catch (e: any) {
          result = { content: [{ type: 'text', text: `Error: ${e?.message ?? String(e)}` }], isError: true };
        }
        break;
      }
      case 'ping': result = {}; break;
      default:
        return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Method not found: ${req.method}` } };
    }
    return { jsonrpc: '2.0', id: req.id, result };
  } catch (e: any) {
    return { jsonrpc: '2.0', id: req.id, error: { code: -32603, message: e?.message ?? String(e) } };
  }
}

function landing(env: Env) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Lowtoxgear Scanner MCP</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px/1.55 -apple-system,system-ui,sans-serif;max-width:680px;margin:40px auto;padding:0 16px;color:#222}h1{font-size:22px;margin:0 0 8px}code{background:#f4f4f4;padding:2px 6px;border-radius:4px;font-size:13px}pre{background:#f4f4f4;padding:12px;border-radius:6px;font-size:13px;overflow:auto}a{color:#075}</style>
</head><body>
<h1>Lowtoxgear Scanner MCP</h1>
<p><strong>${env.SERVER_NAME}</strong> v${env.SERVER_VERSION} — read-only MCP for the <a href="${env.SCANNER_ORIGIN}">Low Tox Scanner</a>. Australian ingredient analysis: 21k+ products, 237 chemical rules, 17 condition tags.</p>
<h2>Endpoint</h2>
<p><code>POST /mcp</code> &nbsp; — JSON-RPC 2.0 (MCP protocol ${PROTOCOL_VERSION})</p>
<h2>Tools (5)</h2>
<ul>
<li><code>scan_barcode</code> — barcode → chemical analysis with optional condition flagging</li>
<li><code>get_catalog_stats</code> — catalogue size + sources</li>
<li><code>get_magnet_samples</code> — six magnet guides preview</li>
<li><code>submit_missing_product</code> — request a product be added</li>
<li><code>get_resources</code> — URL templates for chained queries</li>
</ul>
<h2>Sister service</h2>
<p><a href="https://lowtoxgear.com">lowtoxgear.com</a> — shop the cleanest-in-class. Registered as <code>com.lowtoxgear/storefront</code>.</p>
<h2>Add to Claude / Cursor / ChatGPT</h2>
<pre>{
  "mcpServers": {
    "lowtoxgear-scanner": { "url": "https://mcp-scan.lowtoxgear.com/mcp" }
  }
}</pre>
<p>Source: <a href="https://github.com/lowtoxgear/lowtoxgear-mcp">github.com/lowtoxgear/lowtoxgear-mcp</a> · MIT</p>
</body></html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });

    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/') {
      const html = landing(env);
      return new Response(request.method === 'HEAD' ? null : html, {
        headers: { 'content-type': 'text/html; charset=utf-8', ...cors() },
      });
    }

    if (request.method === 'GET' && (
      url.pathname === '/.well-known/mcp/server-card.json' ||
      url.pathname === '/.well-known/mcp/server-cards.json' ||
      url.pathname === '/.well-known/mcp.json'
    )) {
      return json(serverCard(env), 200, { 'cache-control': 'public, max-age=300' });
    }

    if (url.pathname === '/health' || url.pathname === '/healthz') return json({ ok: true, server: env.SERVER_NAME, version: env.SERVER_VERSION });

    const isMcpPath = url.pathname === '/mcp' || url.pathname === '/';
    if (request.method === 'POST' && isMcpPath) {
      let body: any;
      try { body = await request.json(); } catch {
        return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400);
      }
      if (Array.isArray(body)) {
        const responses = (await Promise.all(body.map((r: JsonRpcReq) => handleRpc(env, r)))).filter(r => r !== null);
        return responses.length
          ? json(responses, 200, { 'cache-control': 'no-store' })
          : new Response(null, { status: 202, headers: cors() });
      }
      const r = await handleRpc(env, body);
      return r === null
        ? new Response(null, { status: 202, headers: cors() })
        : json(r, 200, { 'cache-control': 'no-store' });
    }

    return new Response('Not found', { status: 404, headers: cors() });
  },
};
