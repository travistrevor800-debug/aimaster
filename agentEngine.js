const MAX_TASK_LENGTH = 4000;
const ALLOWED_CATEGORIES = new Set(["software", "defensive-security", "system-administration", "research", "general"]);
const BLOCKED_INTENTS = [
  /steal credentials/i,
  /deploy ransomware/i,
  /evade (?:antivirus|detection|edr)/i,
  /exfiltrat/i,
  /attack (?:a|the) public/i,
  /unauthori[sz]ed/i,
];

export function assessTask(prompt) {
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > MAX_TASK_LENGTH) {
    throw new Error("Enter a task between 1 and 4,000 characters.");
  }
  const blocked = BLOCKED_INTENTS.some((pattern) => pattern.test(prompt));
  return {
    allowed: !blocked,
    requiresAuthorisation: /scan|test|probe|audit|exploit|network|host|server|device/i.test(prompt),
    reason: blocked ? "This request appears to involve harmful or unauthorised activity." : null,
  };
}

export function buildPlannerPrompt(userTask) {
  return [
    "You are BUTCHERAI's task planner. The user interacts only through natural language; never ask them to type terminal commands.",
    "Return ONLY valid JSON with this schema:",
    '{"summary":"string","category":"software|defensive-security|system-administration|research|general","steps":[{"title":"string","description":"string","tool":"none|explain|draft_command|asset_inventory|tls_review|security_headers|dependency_audit|report_builder|retest_tracker","command":null,"requiresApproval":false}],"requiresAuthorisation":false,"missingInformation":[],"userMessage":"string"}',
    "Rules:",
    "- Do not execute commands or claim that a command was run.",
    "- Use draft_command only to prepare a command for a future isolated lab runner.",
    "- Never propose credential theft, persistence, evasion, destructive actions, data exfiltration, or attacks on third-party systems.",
    "- Support bug-bounty work only within written, explicitly authorised scope and applicable programme rules.",
    "- Prefer passive inventory and read-only configuration/dependency reviews; do not invent findings or claim tools ran.",
    "- Use report_builder to structure evidence supplied by the user; distinguish verified evidence from hypotheses.",
    "- Never automate exploitation, credential attacks, denial of service, persistence, stealth, or bulk scanning.",
    "- For network/security testing, require an explicitly authorised target and scope; mark requiresAuthorisation true.",
    "- Mark intrusive, state-changing, or destructive operations as requiring approval; destructive operations must not be proposed.",
    "- Prefer read-only checks. Explain technical steps in plain language.",
    "- If target, ownership, or scope is missing, ask for it in missingInformation and do not invent it.",
    "- Do not expose secrets or ask users to paste private keys into chat.",
    "User task:",
    userTask,
  ].join("\n");
}

export function parseTaskPlan(raw) {
  let plan;
  try {
    const text = String(raw).trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "").replace(/\s*\x60\x60\x60$/, "");
    plan = JSON.parse(text);
  } catch {
    throw new Error("The AI returned an invalid task plan. Please try again.");
  }
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.steps)) {
    throw new Error("The AI returned an incomplete task plan.");
  }
  if (!ALLOWED_CATEGORIES.has(plan.category)) plan.category = "general";
  plan.steps = plan.steps.slice(0, 8).map((step) => ({
    title: String(step.title || "Task step").slice(0, 120),
    description: String(step.description || "").slice(0, 600),
    tool: ["none", "explain", "draft_command", "asset_inventory", "tls_review", "security_headers", "dependency_audit", "report_builder", "retest_tracker"].includes(step.tool) ? step.tool : "none",
    command: step.tool === "draft_command" && typeof step.command === "string" ? step.command.slice(0, 1000) : null,
    requiresApproval: Boolean(step.requiresApproval),
  }));
  plan.summary = String(plan.summary || "Task plan prepared.").slice(0, 500);
  plan.requiresAuthorisation = Boolean(plan.requiresAuthorisation);
  plan.missingInformation = Array.isArray(plan.missingInformation) ? plan.missingInformation.slice(0, 8).map(x => String(x).slice(0, 200)) : [];
  plan.userMessage = String(plan.userMessage || "Review the plan before any action.").slice(0, 1000);
  return plan;
}
