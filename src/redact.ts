/**
 * Redaction for command lines.
 *
 * A command line is the one place where another program's credentials leak into
 * a screenshot, a copied report, or a support paste. Values that sit behind a
 * known secret flag, or that match a well-known token shape, are replaced before
 * the sample ever leaves the collector; the raw argv is never stored.
 */

/** Flags whose following argument is a credential. */
const SECRET_FLAGS = new Set([
  '-a', '--app-id', '--appid', '--client-id',
  '-s', '--app-secret', '--appsecret', '--client-secret',
  '-k', '--key', '--api-key', '--apikey',
  '--token', '--access-token', '--accesstoken', '--refresh-token',
  '--secret', '--passphrase', '--passwd',
  '--authorization', '--cookie', '--signature', '--sig', '--ticket',
  '--session', '--credential', '--credentials',
])

/** `-a value` / `-s value`: short flags whose argument is a credential. */
const SHORT_SECRET = /(^|[\s"'])(-[ask])(\s+)([^\s"']+)/g

/** Flag names that imply the next argument is a credential, whatever their prefix. */
const SECRET_NAME = /(?:secret|token|key|passwd|passphrase|auth|credential|signature|sig|ticket|cookie)/i

/** `--flag value` in free text, when the flag names a credential. */
const INLINE_SECRET = /(^|[\s"'])(--?[A-Za-z0-9_-]*(?:secret|token|key|passwd|passphrase|auth|credential|signature|sig|ticket|cookie)[A-Za-z0-9_-]*)(\s+)([^\s"']+)/gi

/** `--flag=value` where the flag names a credential. */
const SECRET_ASSIGN = /(--?[A-Za-z0-9_-]*(?:token|secret|key|passwd|passphrase|auth|credential|signature|sig|ticket|cookie)[A-Za-z0-9_-]*)=(\S+)/gi

/** Well-known token shapes. */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
  /\bcli_[a-z0-9]{8,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
]

/** URL query parameters that carry credentials. */
const QUERY_SECRET =
  /([?&][A-Za-z0-9_.-]*(?:token|key|secret|signature|sig|passwd|credential|auth)[A-Za-z0-9_.-]*=)[^&#\s]+/gi

/** `NAME_TOKEN=value` style environment assignments. */
const ENV_SECRET = /\b([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|KEY|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*)=(\S+)/g

/** Marker written where a credential used to be. */
export const REDACTED = '***'

/** Replace credential-looking text inside one string. */
export function redactText(text: string): string {
  let out = text
    .replace(SHORT_SECRET, (_m, lead: string, flag: string) => `${lead}${flag} ${REDACTED}`)
    .replace(INLINE_SECRET, (_m, lead: string, flag: string) => `${lead}${flag} ${REDACTED}`)
    .replace(SECRET_ASSIGN, (_m, flag: string) => `${flag}=${REDACTED}`)
    .replace(QUERY_SECRET, (_m, prefix: string) => `${prefix}${REDACTED}`)
    .replace(ENV_SECRET, (_m, name: string) => `${name}=${REDACTED}`)
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, REDACTED)
  return out
}

/** Replace the value that follows a secret flag, keeping argv positions intact. */
export function redactArgv(argv: readonly string[]): string[] {
  const out: string[] = []
  let secretNext = false
  for (const arg of argv) {
    if (secretNext) {
      out.push(REDACTED)
      secretNext = false
      continue
    }
    const eq = arg.indexOf('=')
    const flag = eq > 0 ? arg.slice(0, eq).toLowerCase() : arg.toLowerCase()
    if (SECRET_FLAGS.has(flag) || (flag.startsWith('--') && SECRET_NAME.test(flag))) {
      if (eq > 0) out.push(`${arg.slice(0, eq)}=${REDACTED}`)
      else {
        out.push(arg)
        secretNext = true
      }
      continue
    }
    out.push(redactText(arg))
  }
  return out
}

/**
 * Render a redacted argv for display. A process that rewrote its title puts the
 * whole command line in `argv[0]`; that is shown as text instead of one quoted
 * blob.
 */
export function displayCommand(argv: readonly string[], maxLength = 240): string {
  const parts = redactArgv(argv)
  const text =
    parts.length === 1 && /\s/.test(parts[0] ?? '')
      ? redactText(parts[0] ?? '')
      : parts.map((part) => (/[\s"']/.test(part) ? JSON.stringify(part) : part)).join(' ')
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text
}
