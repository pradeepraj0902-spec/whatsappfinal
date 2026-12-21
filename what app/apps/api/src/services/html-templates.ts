import sanitizeHtml from "sanitize-html";
import { z } from "zod";

export const HTML_TEMPLATE_MAX_BYTES = 128 * 1024;

const htmlContentSchema = z.string()
  .trim()
  .min(1, "Enter HTML content.")
  .max(HTML_TEMPLATE_MAX_BYTES, "HTML must be 128 KiB or smaller.")
  .refine((content) => Buffer.byteLength(content, "utf8") <= HTML_TEMPLATE_MAX_BYTES, "HTML must be 128 KiB or smaller.");

const sourceFileNameSchema = z.string()
  .trim()
  .min(1)
  .max(255)
  .refine((name) => !/[\\/]/.test(name), "File name must not include a folder path.")
  .refine((name) => /\.(?:html|htm)$/i.test(name), "Uploaded file names must end in .html or .htm.");

export const createHtmlTemplateSchema = z.object({
  name: z.string().trim().min(1, "Enter a template name.").max(120, "Template name must be 120 characters or fewer."),
  description: z.string().trim().max(500, "Description must be 500 characters or fewer.").nullable().optional(),
  category: z.string().trim().min(1).max(60, "Category must be 60 characters or fewer.").default("General"),
  tags: z.array(z.string().trim().min(1).max(30)).max(20, "Add no more than 20 tags.").default([]),
  htmlContent: htmlContentSchema,
  sourceFileName: sourceFileNameSchema.nullable().optional()
});

export const updateHtmlTemplateSchema = z.object({
  name: z.string().trim().min(1, "Enter a template name.").max(120, "Template name must be 120 characters or fewer.").optional(),
  description: z.string().trim().max(500, "Description must be 500 characters or fewer.").nullable().optional(),
  category: z.string().trim().min(1).max(60, "Category must be 60 characters or fewer.").optional(),
  tags: z.array(z.string().trim().min(1).max(30)).max(20, "Add no more than 20 tags.").optional(),
  htmlContent: htmlContentSchema.optional(),
  sourceFileName: sourceFileNameSchema.nullable().optional(),
  status: z.enum(["ACTIVE", "ARCHIVED"]).optional()
}).refine((value) => Object.values(value).some((entry) => entry !== undefined), "Provide at least one field to update.");

export const listHtmlTemplatesSchema = z.object({
  q: z.string().trim().max(100).optional(),
  category: z.string().trim().max(60).optional(),
  status: z.enum(["ACTIVE", "ARCHIVED", "ALL"]).default("ACTIVE")
});

const safeStyleValue = /^(?:#[\da-f]{3,8}|rgba?\([\d.,%\s]+\)|[a-z\s-]+|(?:\d+(?:\.\d+)?)(?:px|em|rem|%)|(?:0|auto)(?:\s+(?:0|auto|\d+(?:\.\d+)?(?:px|em|rem|%))){0,3})$/i;

const sanitizerOptions: sanitizeHtml.IOptions = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, "style", "img"],
  // Keep uploaded template styles; previews are additionally isolated by a sandbox CSP.
  allowVulnerableTags: true,
  allowedAttributes: {
    "*": ["style", "class", "id", "title", "role", "width", "height", "align", "valign", "bgcolor"],
    a: ["href", "name", "target", "rel", "style", "class", "title"],
    img: ["src", "alt", "title", "width", "height", "style", "class"],
    table: ["width", "height", "align", "cellpadding", "cellspacing", "border", "bgcolor", "style", "class"],
    td: ["colspan", "rowspan", "width", "height", "align", "valign", "bgcolor", "style", "class"],
    th: ["colspan", "rowspan", "width", "height", "align", "valign", "bgcolor", "style", "class"]
  },
  allowedStyles: {
    "*": {
      color: [safeStyleValue],
      "background-color": [safeStyleValue],
      "font-size": [/^\d+(?:\.\d+)?(?:px|em|rem|%)$/i],
      "font-family": [/^[\w\s,"'-]+$/],
      "font-weight": [/^(?:normal|bold|[1-9]00)$/i],
      "font-style": [/^(?:normal|italic|oblique)$/i],
      "text-align": [/^(?:left|right|center|justify)$/i],
      "text-decoration": [/^(?:none|underline|line-through)$/i],
      "line-height": [/^(?:\d+(?:\.\d+)?(?:px|em|rem|%)?)$/i],
      margin: [safeStyleValue],
      "margin-top": [safeStyleValue],
      "margin-right": [safeStyleValue],
      "margin-bottom": [safeStyleValue],
      "margin-left": [safeStyleValue],
      padding: [safeStyleValue],
      "padding-top": [safeStyleValue],
      "padding-right": [safeStyleValue],
      "padding-bottom": [safeStyleValue],
      "padding-left": [safeStyleValue],
      width: [/^(?:\d+(?:\.\d+)?(?:px|em|rem|%)|auto)$/i],
      height: [/^(?:\d+(?:\.\d+)?(?:px|em|rem|%)|auto)$/i],
      display: [/^(?:block|inline|inline-block|table|table-cell|table-row|none)$/i]
    }
  },
  allowedSchemes: ["http", "https", "mailto", "tel", "data"],
  allowedSchemesByTag: {
    a: ["http", "https", "mailto", "tel"],
    img: ["data"]
  },
  allowProtocolRelative: false
};

export function sanitizeHtmlTemplate(htmlContent: string, preview = false): string {
  const options = preview
    ? {
      ...sanitizerOptions,
      allowedAttributes: {
        ...sanitizerOptions.allowedAttributes,
        a: ["name", "style", "class", "title"]
      }
    }
    : sanitizerOptions;
  return sanitizeHtml(htmlContent, options);
}
