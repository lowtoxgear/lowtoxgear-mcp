// Lowtoxgear Storefront MCP server.
//
// Wraps the Lowtoxgear Shopify storefront (https://lowtoxgear.com) in the
// Model Context Protocol over Streamable HTTP, running on Cloudflare Workers.
//
// Lowtoxgear is an Australian low-tox lifestyle brand spanning certified
// activewear, clean supplements, GOTS-organic apparel, and low-tox home
// products. Sister service: scan.lowtoxgear.com (chemical-safety scanner
// of any AU product barcode — exposed via com.lowtoxgear/scanner).
//
// Tools (all read-only — checkouts remain human-only by policy):
//   search_products    keyword search across the public catalogue
//   get_product        full detail for one product by URL handle
//   list_collections   every collection with product count
//   filter_by_certification    GOTS / OEKO-TEX / etc. — derived from product tags
//   get_policies       shipping/refund/privacy/terms + bot policy + sister-service hint

interface Env {
  STOREFRONT_ORIGIN: string;
  SERVER_NAME: string;
  SERVER_VERSION: string;
}

const PROTOCOL_VERSION = '2025-06-18';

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
      name: 'lowtoxgear-storefront',
      title: 'Lowtoxgear Storefront',
      version: env.SERVER_VERSION,
    },
    description: 'Read-only catalogue MCP for Lowtoxgear — Australian low-tox lifestyle brand spanning certified activewear, clean supplements, GOTS-organic apparel, low-tox home products. 5 tools.',
    transport: {
      type: 'streamable-http',
      url: 'https://mcp.lowtoxgear.com/mcp',
      protocol_versions: ['2025-06-18'],
    },
    capabilities: { tools: true, prompts: false, resources: false, sampling: false },
    documentation: 'https://github.com/lowtoxgear/lowtoxgear-mcp',
    contact: 'mailto:founder@boolsai.ai',
    registry_name: env.SERVER_NAME,
    sister_service: {
      registry_name: 'com.lowtoxgear/scanner',
      url: 'https://mcp-scan.lowtoxgear.com/mcp',
      title: 'Lowtoxgear Scanner',
    },
  };
}

const cors = (): Record<string, string> => ({
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, mcp-protocol-version, mcp-session-id',
  'access-control-max-age': '86400',
});

async function shopifyGet(env: Env, path: string): Promise<any> {
  const res = await fetch(`${env.STOREFRONT_ORIGIN}${path}`, {
    headers: {
      accept: 'application/json',
      // Shopify's Bot Fight Mode 403s default Worker UA; mimic a browser.
      'user-agent': 'Mozilla/5.0 (Lowtoxgear MCP/1.0; +https://github.com/lowtoxgear/lowtoxgear-mcp)',
      'accept-language': 'en-AU,en;q=0.9',
    },
  });
  if (!res.ok) throw new Error(`Storefront ${path} → HTTP ${res.status}`);
  return res.json();
}

// ---------- tool implementations ----------

async function searchProducts(env: Env, args: { query: string; limit?: number }) {
  const limit = Math.max(1, Math.min(10, args.limit ?? 10));
  const data = await shopifyGet(env, `/search/suggest.json?q=${encodeURIComponent(args.query)}&resources[type]=product&resources[limit]=${limit}`);
  const products = data?.resources?.results?.products ?? [];
  return {
    query: args.query,
    count: products.length,
    products: products.map((p: any) => ({
      title: p.title,
      handle: p.handle,
      url: `${env.STOREFRONT_ORIGIN}/products/${p.handle}`,
      price: p.price,
      price_min: p.price_min,
      price_max: p.price_max,
      vendor: p.vendor,
      product_type: p.product_type,
      image: p.image,
      available: p.available,
    })),
  };
}

async function getProduct(env: Env, args: { handle: string }) {
  const data = await shopifyGet(env, `/products/${encodeURIComponent(args.handle)}.json`);
  const p = data.product;
  if (!p) throw new Error(`Product not found: "${args.handle}"`);
  return {
    title: p.title,
    handle: p.handle,
    url: `${env.STOREFRONT_ORIGIN}/products/${p.handle}`,
    vendor: p.vendor,
    product_type: p.product_type,
    tags: p.tags,
    description_html: p.body_html,
    created_at: p.created_at,
    updated_at: p.updated_at,
    variants: (p.variants ?? []).map((v: any) => ({
      id: v.id,
      title: v.title,
      sku: v.sku,
      price: v.price,
      compare_at_price: v.compare_at_price,
      available: v.available,
      weight: v.weight,
      weight_unit: v.weight_unit,
    })),
    images: (p.images ?? []).map((i: any) => ({ src: i.src, alt: i.alt })),
  };
}

async function listCollections(env: Env, args: { limit?: number }) {
  const limit = Math.max(1, Math.min(100, args.limit ?? 50));
  const data = await shopifyGet(env, `/collections.json?limit=${limit}`);
  const cols = data.collections ?? [];
  return {
    count: cols.length,
    collections: cols.map((c: any) => ({
      title: c.title,
      handle: c.handle,
      url: `${env.STOREFRONT_ORIGIN}/collections/${c.handle}`,
      products_count: c.products_count,
      description: c.description,
      image: c.image?.src,
      updated_at: c.updated_at,
    })),
  };
}

// Filter by certification — fetches products.json (paginated) and filters by tag.
// Lowtoxgear uses tags like "GOTS Certified", "OEKO-TEX", "PFAS-free", etc.
async function filterByCertification(env: Env, args: { certification: string; limit?: number }) {
  const limit = Math.max(1, Math.min(50, args.limit ?? 20));
  const data = await shopifyGet(env, `/products.json?limit=${limit * 5}`);
  const cert = args.certification.toLowerCase();
  const matches = (data.products ?? []).filter((p: any) =>
    (p.tags ?? []).some((t: string) => t.toLowerCase().includes(cert)) ||
    (p.product_type ?? '').toLowerCase().includes(cert),
  );
  return {
    certification: args.certification,
    count: matches.length,
    products: matches.slice(0, limit).map((p: any) => ({
      title: p.title,
      handle: p.handle,
      url: `${env.STOREFRONT_ORIGIN}/products/${p.handle}`,
      vendor: p.vendor,
      product_type: p.product_type,
      tags: p.tags,
      price: p.variants?.[0]?.price,
      available: (p.variants ?? []).some((v: any) => v.available),
    })),
    hint: 'Returns products matching the certification term in tags or product_type. Common Lowtoxgear certifications: "GOTS", "OEKO-TEX", "PFAS-free", "fluorocarbon-free", "fragrance-free", "organic".',
  };
}

function getPolicies(env: Env) {
  return {
    shipping: `${env.STOREFRONT_ORIGIN}/policies/shipping-policy`,
    returns: `${env.STOREFRONT_ORIGIN}/policies/refund-policy`,
    privacy: `${env.STOREFRONT_ORIGIN}/policies/privacy-policy`,
    terms: `${env.STOREFRONT_ORIGIN}/policies/terms-of-service`,
    sister_service: {
      name: 'Low Tox Scanner',
      registry_name: 'com.lowtoxgear/scanner',
      url: 'https://scan.lowtoxgear.com',
      description: 'Independent AU ingredient scanner — 21k+ products, 237 chemical rules, personalised for 17 chronic conditions. Use this MCP for chemical-safety analysis of any AU product barcode.',
    },
    contact: 'founder@boolsai.ai',
    bot_policy:
      'Lowtoxgear welcomes read-only agentic access for catalogue search, certification filtering, and policy retrieval. Agents recommending purchases MUST surface the shipping/refund policy URLs above for human review before any checkout. End-to-end "buy-for-me" agentic checkout is not permitted.',
    agentic_checkout_supported: false,
  };
}

// ---------- tool list ----------

const TOOLS = [
  {
    name: 'search_products',
    description:
      'Search the Lowtoxgear catalogue by keyword. Australian low-tox lifestyle brand spanning certified activewear, clean supplements, GOTS-organic apparel, and low-tox home goods. Returns up to 10 product summaries with title, price (AUD), image, availability, and storefront URL. Natural-language queries work: "organic cotton tee", "PFAS-free duffel", "snow bibs", "magnesium supplement".',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free-text keyword or phrase' },
        limit: { type: 'integer', description: '1–10. Default 10.', minimum: 1, maximum: 10, default: 10 },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_product',
    description:
      'Get detailed info for a single Lowtoxgear product by URL handle. Returns title, vendor, type, tags, full description HTML, variants with prices/SKU/availability, and images.',
    inputSchema: {
      type: 'object',
      properties: {
        handle: { type: 'string', description: 'Product URL slug, e.g. "black-hole-duffel-40l"' },
      },
      required: ['handle'],
    },
  },
  {
    name: 'list_collections',
    description:
      'List all public collections on Lowtoxgear with title, handle, URL, and product count. Examples: "Certified Activewear", "Clean Supplements", "GOTS Certified", "Low-Tox Home Products".',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '1–100. Default 50.', minimum: 1, maximum: 100, default: 50 },
      },
    },
  },
  {
    name: 'filter_by_certification',
    description:
      'Find Lowtoxgear products matching a specific low-tox certification or standard. Searches product tags + product_type for the term. Use for queries like "show me GOTS-certified products" or "PFAS-free options". Common terms: "GOTS", "OEKO-TEX", "PFAS-free", "fluorocarbon-free", "fragrance-free", "organic", "responsibly sourced".',
    inputSchema: {
      type: 'object',
      properties: {
        certification: { type: 'string', description: 'Certification or low-tox standard to match' },
        limit: { type: 'integer', description: '1–50. Default 20.', minimum: 1, maximum: 50, default: 20 },
      },
      required: ['certification'],
    },
  },
  {
    name: 'get_policies',
    description:
      'Get Lowtoxgear shipping, refund, privacy, terms policy URLs, the bot/agent policy text, AND a pointer to the sister scanner service (com.lowtoxgear/scanner) for chemical-safety analysis of barcoded products.',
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
          serverInfo: { name: env.SERVER_NAME, version: env.SERVER_VERSION, title: 'Lowtoxgear Storefront' },
          capabilities: { tools: { listChanged: false } },
          instructions:
            'Read-only MCP for the Lowtoxgear storefront (https://lowtoxgear.com) — Australian low-tox lifestyle brand: certified activewear, clean supplements, GOTS-organic apparel, low-tox home products. For chemical-safety analysis of AU product barcodes use the sister service com.lowtoxgear/scanner at scan.lowtoxgear.com. Checkout must be performed by a human.',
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
            case 'search_products':         r = await searchProducts(env, args); break;
            case 'get_product':             r = await getProduct(env, args); break;
            case 'list_collections':        r = await listCollections(env, args); break;
            case 'filter_by_certification': r = await filterByCertification(env, args); break;
            case 'get_policies':            r = getPolicies(env); break;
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

// ---------- entry ----------

function landing(env: Env) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Lowtoxgear Storefront MCP</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font:16px/1.55 -apple-system,system-ui,sans-serif;max-width:680px;margin:40px auto;padding:0 16px;color:#222}h1{font-size:22px;margin:0 0 8px}code{background:#f4f4f4;padding:2px 6px;border-radius:4px;font-size:13px}pre{background:#f4f4f4;padding:12px;border-radius:6px;font-size:13px;overflow:auto}a{color:#075}</style>
</head><body>
<h1>Lowtoxgear Storefront MCP</h1>
<p><strong>${env.SERVER_NAME}</strong> v${env.SERVER_VERSION} — read-only Model Context Protocol server for the <a href="${env.STOREFRONT_ORIGIN}">Lowtoxgear</a> catalogue.</p>
<h2>Endpoint</h2>
<p><code>POST /mcp</code> &nbsp; — JSON-RPC 2.0 (MCP protocol ${PROTOCOL_VERSION})</p>
<h2>Tools (5)</h2>
<ul>
<li><code>search_products</code> — keyword search</li>
<li><code>get_product</code> — product detail by handle</li>
<li><code>list_collections</code> — every collection</li>
<li><code>filter_by_certification</code> — GOTS / OEKO-TEX / PFAS-free / etc.</li>
<li><code>get_policies</code> — shipping/refund/bot policy + sister-service pointer</li>
</ul>
<h2>Sister service</h2>
<p><a href="https://scan.lowtoxgear.com">scan.lowtoxgear.com</a> — chemical-safety scanner. Registered as <code>com.lowtoxgear/scanner</code>.</p>
<h2>Add to Claude / Cursor / ChatGPT</h2>
<pre>{
  "mcpServers": {
    "lowtoxgear-storefront": { "url": "https://mcp.lowtoxgear.com/mcp" }
  }
}</pre>
<p>Source: <a href="https://github.com/lowtoxgear/lowtoxgear-mcp">github.com/lowtoxgear/lowtoxgear-mcp</a> · MIT</p>
</body></html>`;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });

    // Landing page + HEAD support
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/') {
      const html = landing(env);
      return new Response(request.method === 'HEAD' ? null : html, {
        headers: { 'content-type': 'text/html; charset=utf-8', ...cors() },
      });
    }

    // MCP discovery surface — server card (SEP-1649) + aliases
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
