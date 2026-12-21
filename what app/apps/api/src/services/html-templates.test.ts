import assert from "node:assert/strict";
import test from "node:test";
import {
  HTML_TEMPLATE_MAX_BYTES,
  createHtmlTemplateSchema,
  sanitizeHtmlTemplate,
  updateHtmlTemplateSchema
} from "./html-templates.js";

test("HTML template creation validates metadata, source filenames, and UTF-8 byte size", () => {
  const valid = createHtmlTemplateSchema.safeParse({
    name: "Welcome",
    htmlContent: "<p>Hello</p>",
    sourceFileName: "welcome.htm"
  });
  assert.equal(valid.success, true);

  const pathLikeFileName = createHtmlTemplateSchema.safeParse({
    name: "Welcome",
    htmlContent: "<p>Hello</p>",
    sourceFileName: "..\\welcome.html"
  });
  assert.equal(pathLikeFileName.success, false);

  const unsupportedFileName = createHtmlTemplateSchema.safeParse({
    name: "Welcome",
    htmlContent: "<p>Hello</p>",
    sourceFileName: "welcome.txt"
  });
  assert.equal(unsupportedFileName.success, false);

  const oversizedHtml = createHtmlTemplateSchema.safeParse({
    name: "Welcome",
    htmlContent: "é".repeat(Math.ceil(HTML_TEMPLATE_MAX_BYTES / 2) + 1)
  });
  assert.equal(oversizedHtml.success, false);
});

test("HTML template updates require a field and accept status-only archive changes", () => {
  assert.equal(updateHtmlTemplateSchema.safeParse({}).success, false);
  assert.equal(updateHtmlTemplateSchema.safeParse({ status: "ARCHIVED" }).success, true);
});

test("HTML sanitization removes executable markup and unsafe attributes while preserving safe content", () => {
  const sanitized = sanitizeHtmlTemplate(
    '<h1 style="color:#123">Hello</h1><script>alert(1)</script><img src="https://example.test/a.png" onerror="alert(1)"><a href="javascript:alert(1)">link</a><iframe src="https://example.test"></iframe>'
  );

  assert.match(sanitized, /<h1/);
  assert.match(sanitized, /Hello/);
  assert.doesNotMatch(sanitized, /<script|<iframe|onerror|javascript:/i);
});

test("preview sanitization removes clickable navigation targets", () => {
  const preview = sanitizeHtmlTemplate('<a href="https://example.test">link</a>', true);
  assert.match(preview, /<a/);
  assert.doesNotMatch(preview, /href=/i);
});
