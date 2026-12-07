#!/usr/bin/env node
/**
 * This repository is public. This check fails when a file would publish
 * something it shouldn't: a credential, a non-public Hooper host, an email
 * address, a reference to private source code, or a file that only holds
 * secrets. It's an allowlist: only the public names below may appear.
 *
 *   node scripts/check-public.mjs                  every tracked file
 *   node scripts/check-public.mjs --staged         what the next commit would add
 *   node scripts/check-public.mjs --message FILE   a commit message
 *   node scripts/check-public.mjs --commits        every commit message on HEAD
 *
 * Runs in CI on every push and pull request, and as git hooks after
 * `yarn hooks`. A false positive is fixed by changing this file in a reviewed
 * pull request, never by skipping the check. See AGENTS.md.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** The only hooper.gg hosts that are public. */
const PUBLIC_HOOPER_HOSTS = new Set([
  "hooper.gg",
  "www.hooper.gg",
  "zeus.hooper.gg",
  "developer.hooper.gg",
  "mcp.hooper.gg",
]);

/**
 * The only email addresses this repository may contain. GitHub's own
 * addresses appear in trailers it writes (`Signed-off-by: dependabot[bot]
 * <support@github.com>`, `Co-authored-by` on a squash merge).
 */
const PUBLIC_EMAILS = new Set(["support@hooper.gg", "noreply@anthropic.com", "support@github.com", "noreply@github.com"]);
/** Reserved for examples (RFC 2606): any address or host on them is fine. */
const EXAMPLE_DOMAIN = /(^|\.)example\.(com|org|net)$/i;
/** GitHub no-reply addresses exist to be published. */
const GITHUB_NOREPLY = /@users\.noreply\.github\.com$/i;
/**
 * Bots such as Dependabot write commit messages from public upstream release
 * notes. Those aren't ours to leak, and once merged they can't be edited, so
 * an address in someone's changelog would fail every later build.
 */
const BOT_AUTHOR = /\[bot\]@users\.noreply\.github\.com$/i;

/** Files that only ever hold secrets. */
const FORBIDDEN_FILES = [
  /(^|\/)\.env$/,
  /(^|\/)\.env\.(?!example$)[^/]+$/,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /(^|\/)id_(rsa|ed25519|ecdsa)(\.pub)?$/,
  /(^|\/)[^/]*(service[-_]?account|credentials?|secrets?)[^/]*\.json$/i,
  /(^|\/)\.npmrc$/,
];

const BINARY = /\.(png|jpe?g|gif|webp|ico|svg|mp4|mov|woff2?|ttf|otf|pdf|zip|gz)$/i;

/** One rule per kind of leak: [name, pattern, why]. A match fails the check unless `allowed` says otherwise. */
const RULES = [
  {
    name: "Hooper credential",
    pattern: /\b(hk|hws)_([a-z]+)_([0-9A-Za-z]{43})\b/g,
    // Placeholders are one repeated character, or say they're fake.
    allowed: (m) => m[2] === "prod" && (/^(.)\1+$/.test(m[3]) || /mock|example|placeholder|dummy|fake/i.test(m[3])),
    why: "a key or webhook secret; use hk_prod_ + 43 copies of one character",
  },
  {
    name: "non-production key prefix",
    pattern: /\b(hk|hws)_(?!prod_)[a-z]+_/g,
    why: "only hk_prod_ / hws_prod_ are public; other environments aren't",
  },
  { name: "private key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g, why: "a private key" },
  { name: "service account", pattern: /"(type)"\s*:\s*"service_account"|"private_key(_id)?"\s*:/g, why: "a cloud service-account credential" },
  { name: "AWS key", pattern: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, why: "an AWS access key" },
  { name: "GitHub token", pattern: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{20,})\b/g, why: "a GitHub token" },
  { name: "Stripe key", pattern: /\b(sk|rk)_(live|test)_[0-9A-Za-z]{10,}\b/g, why: "a Stripe secret key" },
  { name: "Google API key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, why: "a Google API key" },
  { name: "Slack token or webhook", pattern: /\bxox[abprs]-[0-9A-Za-z-]+|hooks\.slack\.com\/services\//g, why: "a Slack credential" },
  { name: "bearer token", pattern: /Bearer\s+(?!\$|hk_prod_…|hk_…|\$\{)[A-Za-z0-9._~+/-]{24,}/g, why: "a literal bearer token" },
  {
    name: "Hooper host",
    pattern: /\b((?:[a-z0-9-]+\.)*hooper\.gg)\b/gi,
    allowed: (m) => PUBLIC_HOOPER_HOSTS.has(m[1].toLowerCase()),
    why: `only ${[...PUBLIC_HOOPER_HOSTS].join(", ")} are public`,
  },
  {
    name: "cloud resource",
    pattern: /\bgs:\/\/[^\s"'`)]+|\b[a-z0-9-]+\.(run\.app|cloudfunctions\.net|firebaseio\.com|firebaseapp\.com|modal\.run|appspot\.com)\b|storage\.googleapis\.com\/(?!upload\/storage\/v1\/b\/…)[a-z0-9._-]+\//gi,
    why: "an internal service, bucket or deployment",
  },
  {
    name: "email address",
    pattern: /\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g,
    allowed: (m) =>
      PUBLIC_EMAILS.has(m[0].toLowerCase()) || GITHUB_NOREPLY.test(m[0]) || EXAMPLE_DOMAIN.test(m[0].split("@")[1]),
    why: `only ${[...PUBLIC_EMAILS].join(", ")}, GitHub no-reply and example.com addresses`,
  },
  {
    name: "private source reference",
    // This repository has no Python, and links only to public pages: a .py
    // path or "monorepo" means a comment was copied from private code.
    pattern: /\b[\w./-]+\.py\b|\bmonorepo\b/gi,
    why: "describe the public behaviour and link developer.hooper.gg instead",
  },
];

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const problems = [];

/** Check one text against every rule; `where` names it in the report. */
function scan(where, text) {
  text.split("\n").forEach((line, index) => {
    for (const rule of RULES) {
      rule.pattern.lastIndex = 0;
      for (const match of line.matchAll(rule.pattern)) {
        if (rule.allowed?.(match)) continue;
        problems.push(`${where}:${index + 1}: ${rule.name} "${match[0].slice(0, 60)}" (${rule.why})`);
      }
    }
  });
}

const args = process.argv.slice(2);
let checked;

if (args[0] === "--message") {
  // commit-msg hook: the message being written.
  scan("commit message", readFileSync(args[1], "utf8"));
  checked = "the commit message";
} else if (args[0] === "--commits") {
  // CI: every commit message on this branch. They're as public as the files.
  const SEP = "\u001e";
  const log = git(["log", `--format=%H%x1f%ae%x1f%ce%x1f%B${SEP}`, "HEAD"]);
  const commits = log.split(SEP).map((c) => c.trim()).filter(Boolean);
  let fromBots = 0;
  for (const commit of commits) {
    const [sha, author, committer, body] = commit.split("\u001f");
    if (BOT_AUTHOR.test(author)) {
      fromBots += 1;
      continue;
    }
    scan(`commit ${sha.slice(0, 7)}`, body ?? "");
    // An author's own email is theirs to publish, so this only warns.
    for (const email of new Set([author, committer])) {
      if (!GITHUB_NOREPLY.test(email) && email.toLowerCase() !== "noreply@github.com") {
        console.warn(`::warning::commit ${sha.slice(0, 7)} carries the address ${email}; maintainers commit with their GitHub no-reply address (AGENTS.md)`);
      }
    }
  }
  checked = `${commits.length - fromBots} commit message(s) (skipped ${fromBots} written by bots)`;
} else {
  const staged = args[0] === "--staged";
  const files = (
    staged ? git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"]) : git(["ls-files", "-z"])
  )
    .split("\0")
    .filter(Boolean)
    .filter((f) => f !== "scripts/check-public.mjs");
  for (const file of files) {
    if (FORBIDDEN_FILES.some((pattern) => pattern.test(file))) {
      problems.push(`${file}: a file that holds secrets must never be committed`);
      continue;
    }
    if (BINARY.test(file) && !file.endsWith(".svg")) continue;
    let text;
    try {
      // --staged reads what the commit would contain; otherwise the file on disk.
      text = staged ? git(["show", `:${file}`]) : readFileSync(file, "utf8");
    } catch {
      continue; // deleted on disk but still tracked
    }
    scan(file, text);
  }
  checked = `${files.length} file(s)`;
}

if (problems.length) {
  console.error(`This repository is public, and ${problems.length} thing(s) here shouldn't be:\n`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error("\nRemove them before committing. A leaked credential must be revoked too: see SECURITY.md.");
  process.exit(1);
}
console.log(`Public check passed: ${checked}, nothing private.`);
