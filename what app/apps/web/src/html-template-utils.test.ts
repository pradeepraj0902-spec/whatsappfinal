import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_TEMPLATE_SAMPLE_DATA,
  HTML_TEMPLATE_MAX_BYTES,
  getHtmlFileValidationMessage,
  renderTemplateVariables
} from "./html-template-utils.js";

test("HTML upload validation accepts supported extensions at the size limit", () => {
  assert.equal(getHtmlFileValidationMessage("welcome.HTM", HTML_TEMPLATE_MAX_BYTES), null);
  assert.match(getHtmlFileValidationMessage("welcome.txt", 1) ?? "", /\.html or \.htm/);
  assert.match(getHtmlFileValidationMessage("welcome.html", HTML_TEMPLATE_MAX_BYTES + 1) ?? "", /128 KiB/);
});

test("dynamic template variables use sample values and replace every occurrence", () => {
  const rendered = renderTemplateVariables(
    "<p>{{customer_name}}</p><p>{{customer_name}} · {{company_name}}</p>",
    DEFAULT_TEMPLATE_SAMPLE_DATA
  );
  assert.equal(rendered, "<p>Jordan Lee</p><p>Jordan Lee · Northstar Studio</p>");

  const escaped = renderTemplateVariables(
    "<p>{{customer_name}}</p>",
    { ...DEFAULT_TEMPLATE_SAMPLE_DATA, "{{customer_name}}": '<img src=x onerror="alert(1)">' }
  );
  assert.equal(escaped, "<p>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;</p>");
});
