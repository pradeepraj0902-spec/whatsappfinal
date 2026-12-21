export const HTML_TEMPLATE_MAX_BYTES = 128 * 1024;

export const TEMPLATE_VARIABLES = [
  { token: "{{customer_name}}", label: "Customer name" },
  { token: "{{phone_number}}", label: "Phone number" },
  { token: "{{company_name}}", label: "Company name" },
  { token: "{{project_name}}", label: "Project name" },
  { token: "{{appointment_date}}", label: "Appointment date" }
] as const;

export type TemplateSampleData = Record<(typeof TEMPLATE_VARIABLES)[number]["token"], string>;

export const DEFAULT_TEMPLATE_SAMPLE_DATA = {
  "{{customer_name}}": "Jordan Lee",
  "{{phone_number}}": "+1 555 010 2048",
  "{{company_name}}": "Northstar Studio",
  "{{project_name}}": "Spring launch",
  "{{appointment_date}}": "April 18, 2026"
} satisfies TemplateSampleData;

export function getHtmlFileValidationMessage(fileName: string, fileSize: number): string | null {
  if (!/\.(?:html|htm)$/i.test(fileName)) return "Choose an .html or .htm file.";
  if (!Number.isFinite(fileSize) || fileSize < 0) return "The selected file size is invalid.";
  if (fileSize > HTML_TEMPLATE_MAX_BYTES) return "HTML files must be 128 KiB or smaller.";
  return null;
}

export function renderTemplateVariables(html: string, sampleData: TemplateSampleData): string {
  const escapeValue = (value: string) => value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
  return TEMPLATE_VARIABLES.reduce(
    (result, { token }) => result.split(token).join(escapeValue(sampleData[token])),
    html
  );
}
