# Publishing to the Anthropic MCP Registry

Both Lowtoxgear MCPs publish under the **DNS-verified `com.lowtoxgear/*` namespace** — the strongest authority signal in the registry. One DNS verification on `lowtoxgear.com` unlocks both manifests.

---

## One-time DNS authentication

### 1. Generate an Ed25519 keypair locally

```bash
openssl genpkey -algorithm Ed25519 -out key.pem
```

Keep `key.pem` private — it's in `.gitignore`. Stash at `~/.config/mcp-publisher/lowtoxgear.key.pem` or in a password manager.

> **Note (macOS):** the system `/usr/bin/openssl` is LibreSSL and does NOT support Ed25519. Use Homebrew OpenSSL:
> `/opt/homebrew/bin/openssl genpkey -algorithm Ed25519 -out key.pem`

### 2. Derive the public key and format the TXT record

```bash
PUBLIC_KEY=$(/opt/homebrew/bin/openssl pkey -in key.pem -pubout -outform DER | tail -c 32 | base64)
echo "lowtoxgear.com. IN TXT \"v=MCPv1; k=ed25519; p=${PUBLIC_KEY}\""
```

### 3. Add the TXT record at the lowtoxgear.com apex

Cloudflare dashboard → `lowtoxgear.com` zone → DNS → Records → **Add record**:

- Type: `TXT`
- Name: `@` (apex)
- Content: `v=MCPv1; k=ed25519; p=<your-pubkey>`
- TTL: Auto

Propagation is ~30 seconds. Verify:

```bash
dig +short TXT lowtoxgear.com | grep MCPv1
```

### 4. Authenticate `mcp-publisher` via DNS

```bash
PRIVATE_KEY=$(/opt/homebrew/bin/openssl pkey -in key.pem -noout -text | grep -A3 'priv:' | tail -n +2 | tr -d ' :\n')
mcp-publisher login dns --domain lowtoxgear.com --private-key "$PRIVATE_KEY"
```

You should see `✓ Successfully logged in`.

### 5. (Optional) Remove the TXT record

DNS verification is only needed at publish time. Once authenticated, the record can be removed. Or leave it for easy re-publishing later.

---

## Publishing each server

```bash
# Storefront
mcp-publisher publish -f lowtoxgear-storefront/server.json   # → com.lowtoxgear/storefront

# Scanner
mcp-publisher publish -f lowtoxgear-scanner/server.json      # → com.lowtoxgear/scanner
```

Each publish lands within seconds. Verify both:

```bash
curl 'https://registry.modelcontextprotocol.io/v0.1/servers?search=com.lowtoxgear'
```

---

## Updating after publish

Bump the `version` field in the relevant `server.json` and re-publish:

```bash
mcp-publisher publish -f lowtoxgear-scanner/server.json
```

All fields are mutable per-version EXCEPT `name` (`com.lowtoxgear/scanner` is permanent).

---

## Validating without publishing

```bash
mcp-publisher validate -f lowtoxgear-storefront/server.json
mcp-publisher validate -f lowtoxgear-scanner/server.json
```

Returns `✅ server.json is valid` on success.

---

## Deprecating a version

```bash
mcp-publisher status com.lowtoxgear/scanner --version 1.0.0 --status deprecated
```

Use to retire old versions; aggregators (Smithery, PulseMCP, MCP.so, GitHub MCP Registry) stop surfacing them in default lists.
