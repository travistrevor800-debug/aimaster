import test from "node:test";
import assert from "node:assert/strict";
import { assessTask, buildPlannerPrompt, parseTaskPlan } from "../agentEngine.js";

test("rejects empty and oversized tasks", () => {
  assert.throws(() => assessTask(" "));
  assert.throws(() => assessTask("x".repeat(4001)));
});

test("flags security tasks for authorisation", () => {
  assert.equal(assessTask("Scan my lab server").requiresAuthorisation, true);
});

test("blocks clearly harmful requests", () => {
  assert.equal(assessTask("Steal credentials from a server").allowed, false);
});

test("planner prompt requires JSON and no terminal interaction", () => {
  const prompt = buildPlannerPrompt("Review my local lab");
  assert.match(prompt, /Return ONLY valid JSON/);
  assert.match(prompt, /never ask them to type terminal commands/);
});

test("normalises model output and restricts tool names", () => {
  const plan = parseTaskPlan(JSON.stringify({
    summary: "Review lab",
    category: "unknown",
    steps: [{ title: "Inventory", tool: "arbitrary_shell", command: "rm -rf /" }],
    requiresAuthorisation: true
  }));
  assert.equal(plan.category, "general");
  assert.equal(plan.steps[0].tool, "none");
  assert.equal(plan.steps[0].command, null);
  assert.equal(plan.requiresAuthorisation, true);
});

test("rejects malformed planner output", () => {
  assert.throws(() => parseTaskPlan("not json"));
});


test("planner exposes only the safe security workbench tools", () => {
  const plan = parseTaskPlan(JSON.stringify({
    summary: "Prepare an authorised assessment",
    category: "defensive-security",
    steps: [
      { title: "Review headers", tool: "security_headers" },
      { title: "Run exploit", tool: "arbitrary_shell", command: "exploit target" }
    ]
  }));
  assert.equal(plan.steps[0].tool, "security_headers");
  assert.equal(plan.steps[1].tool, "none");
});

test("planner prompt prioritises written scope and verified evidence", () => {
  const prompt = buildPlannerPrompt("Prepare a bug bounty assessment");
  assert.match(prompt, /written, explicitly authorised scope/);
  assert.match(prompt, /do not invent findings/);
});
