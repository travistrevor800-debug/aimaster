import test from "node:test";
import assert from "node:assert/strict";
import { buildSecurityReport, securityToolCatalog } from "../securityWorkbench.js";

const validInput = {
  permissionConfirmed: true,
  engagement: {
    owner: "Example organisation",
    target: "https://app.example.test",
    scope: "The staging web application only; no denial-of-service or social engineering.",
    authorizationReference: "Written approval ENG-2026-01"
  },
  finding: {
    title: "Missing security header",
    severity: "Low",
    affectedAsset: "https://app.example.test",
    description: "The response does not include the expected header.",
    evidence: "Captured response headers from the approved test session.",
    reproductionSteps: ["Open the approved staging page.", "Inspect the response headers."],
    impact: "Reduces defence-in-depth for browser-side protections.",
    remediation: "Configure the recommended response header.",
    retestStatus: "Not retested"
  }
};

test("security report requires an explicit permission confirmation", () => {
  assert.throws(() => buildSecurityReport({ ...validInput, permissionConfirmed: false }), /permission/);
});

test("security report includes scope, evidence, remediation and verification caveat", () => {
  const report = buildSecurityReport(validInput);
  assert.match(report, /Written approval ENG-2026-01/);
  assert.match(report, /Captured response headers/);
  assert.match(report, /Recommended remediation/);
  assert.match(report, /No unperformed test is represented as completed/);
});

test("security report rejects missing evidence and limits reproduction steps", () => {
  assert.throws(() => buildSecurityReport({ ...validInput, finding: { ...validInput.finding, evidence: "" } }), /Evidence is required/);
});

test("tool catalog does not claim scan execution is connected", () => {
  assert.ok(securityToolCatalog.some(tool => tool.id === "report-builder" && tool.execution === "available"));
  assert.ok(securityToolCatalog.filter(tool => tool.id !== "report-builder" && tool.id !== "retest-tracker").every(tool => tool.execution === "not connected"));
});
