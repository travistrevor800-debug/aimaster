const MAX_FIELD = 6000;
const SEVERITIES = new Set(["Informational", "Low", "Medium", "High", "Critical", "Unrated"]);
const RETEST = new Set(["Not retested", "Fixed", "Partially fixed", "Not fixed", "Unable to verify"]);

function field(value, name, { required = false, max = MAX_FIELD } = {}) {
  if (value == null || value === "") {
    if (required) throw new Error(name + " is required.");
    return "";
  }
  if (typeof value !== "string" || value.length > max) throw new Error(name + " must be text no longer than " + max + " characters.");
  return value.trim();
}

function md(value) {
  return String(value || "").replace(/\\r/g, "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export const securityToolCatalog = Object.freeze([
  { id: "asset-inventory", name: "Asset inventory", mode: "passive", purpose: "Organise assets explicitly supplied by the system owner.", execution: "not connected" },
  { id: "tls-review", name: "TLS configuration review", mode: "read-only", purpose: "Review TLS configuration evidence supplied by an authorised assessment.", execution: "not connected" },
  { id: "security-headers", name: "HTTP security-header review", mode: "read-only", purpose: "Review response headers and explain missing or weak browser protections.", execution: "not connected" },
  { id: "dependency-audit", name: "Dependency audit", mode: "read-only", purpose: "Review dependency manifests and audit output supplied by the owner.", execution: "not connected" },
  { id: "report-builder", name: "Finding and report builder", mode: "offline", purpose: "Turn verified evidence into a structured vulnerability report.", execution: "available" },
  { id: "retest-tracker", name: "Remediation retest tracker", mode: "offline", purpose: "Record owner fixes and retest outcomes without claiming unperformed checks.", execution: "available" }
]);

export function buildSecurityReport(input = {}) {
  const engagement = input.engagement || {};
  const finding = input.finding || {};
  const permissionConfirmed = input.permissionConfirmed === true;
  const owner = field(engagement.owner, "System owner", { required: true, max: 200 });
  const target = field(engagement.target, "In-scope target", { required: true, max: 500 });
  const scope = field(engagement.scope, "Approved scope", { required: true, max: 2000 });
  const authorization = field(engagement.authorizationReference, "Permission reference", { required: true, max: 500 });
  if (!permissionConfirmed) throw new Error("Confirm that you have the system owner's permission before preparing an assessment report.");
  const title = field(finding.title, "Finding title", { required: true, max: 240 });
  const severity = SEVERITIES.has(finding.severity) ? finding.severity : "Unrated";
  const asset = field(finding.affectedAsset, "Affected asset", { required: true, max: 500 });
  const description = field(finding.description, "Finding description", { required: true, max: 3000 });
  const evidence = field(finding.evidence, "Evidence", { required: true, max: 3000 });
  const impact = field(finding.impact, "Potential impact", { required: true, max: 2000 });
  const remediation = field(finding.remediation, "Remediation", { required: true, max: 3000 });
  const retest = RETEST.has(finding.retestStatus) ? finding.retestStatus : "Not retested";
  const steps = Array.isArray(finding.reproductionSteps) ? finding.reproductionSteps.slice(0, 12).map((step, i) => field(step, "Reproduction step " + (i + 1), { required: true, max: 500 })) : [];
  const date = new Date().toISOString().slice(0, 10);
  return [
    "# Security Assessment Finding",
    "",
    "**Report date:** " + date,
    "**System owner:** " + md(owner),
    "**In-scope target:** " + md(target),
    "**Permission reference:** " + md(authorization),
    "**Approved scope:** " + md(scope),
    "",
    "## Finding",
    "**Title:** " + md(title),
    "**Severity:** " + severity,
    "**Affected asset:** " + md(asset),
    "**Retest status:** " + retest,
    "",
    "## Description",
    md(description),
    "",
    "## Evidence",
    md(evidence),
    "",
    "## Reproduction steps",
    ...(steps.length ? steps.map((step, i) => (i + 1) + ". " + md(step)) : ["Not supplied."]),
    "",
    "## Potential impact",
    md(impact),
    "",
    "## Recommended remediation",
    md(remediation),
    "",
    "## Verification statement",
    "This report records information supplied by the assessor. Severity and impact should be reviewed by the system owner. Only checks actually performed within the approved scope should be represented as verified. No unperformed test is represented as completed.",
    "",
    "## Disclosure",
    "Share this report privately with the authorised system owner through the agreed disclosure channel. Remove secrets, personal data, and unrelated user information from evidence before sharing.",
    ""
  ].join("\n");
}
