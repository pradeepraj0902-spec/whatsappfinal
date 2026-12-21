import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { syntaxTree } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import DOMPurify from "dompurify";
import {
  Archive,
  Check,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode2,
  FileUp,
  Maximize2,
  Minimize2,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Tag,
  Trash2,
  Upload,
  X
} from "lucide-react";
import {
  DEFAULT_TEMPLATE_SAMPLE_DATA,
  getHtmlFileValidationMessage,
  HTML_TEMPLATE_MAX_BYTES,
  renderTemplateVariables,
  TEMPLATE_VARIABLES,
  type TemplateSampleData
} from "./html-template-utils.js";
import "./html-template-studio.css";

const HtmlSourceEditor = lazy(() => import("./HtmlSourceEditor.js"));

type Props = {
  user: { id: string; email: string };
  csrfToken: string;
};

type HtmlTemplate = {
  id: string;
  name: string;
  description: string | null;
  category: string;
  tags: string[];
  htmlContent?: string;
  sourceFileName: string | null;
  status: "ACTIVE" | "ARCHIVED";
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; email: string; displayName: string | null } | null;
};

type ApiResult<T> = T & { error?: { code?: string; message?: string } };
type CreationMethod = "manual" | "upload" | "paste";
type PreviewSize = "desktop" | "mobile";

const STARTER_HTML = `<!doctype html>
<html lang="en">
  <body style="font-family: Arial, sans-serif; color: #102a43; padding: 24px;">
    <h1>Hello, {{customer_name}}!</h1>
    <p>Thanks for choosing {{company_name}}.</p>
    <p>We look forward to discussing {{project_name}} with you on {{appointment_date}}.</p>
    <p>Contact us at {{phone_number}} if you have any questions.</p>
  </body>
</html>`;

const dateLabel = (value: string) => new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric"
}).format(new Date(value));

async function responseJson<T>(response: Response): Promise<ApiResult<T>> {
  return await response.json() as ApiResult<T>;
}

export default function HtmlTemplateStudio({ user, csrfToken }: Props) {
  const [templates, setTemplates] = useState<HtmlTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [selectedDetails, setSelectedDetails] = useState<HtmlTemplate | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("General");
  const [tagsText, setTagsText] = useState("");
  const [htmlContent, setHtmlContent] = useState(STARTER_HTML);
  const [sourceFileName, setSourceFileName] = useState<string | null>(null);
  const [sourceFileSize, setSourceFileSize] = useState<number | null>(null);
  const [creationMethod, setCreationMethod] = useState<CreationMethod>("manual");
  const [pasteBuffer, setPasteBuffer] = useState("");
  const [sampleData, setSampleData] = useState<TemplateSampleData>(DEFAULT_TEMPLATE_SAMPLE_DATA);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState<"ACTIVE" | "ARCHIVED" | "ALL">("ACTIVE");
  const [previewSize, setPreviewSize] = useState<PreviewSize>("desktop");
  const [previewVersion, setPreviewVersion] = useState(0);
  const [fullScreen, setFullScreen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<EditorView | null>(null);

  const loadTemplates = useCallback(async () => {
    const query = new URLSearchParams({ status: statusFilter });
    const response = await fetch(`/api/admin/html-templates?${query.toString()}`);
    const result = await responseJson<{ templates?: HtmlTemplate[] }>(response);
    if (!response.ok) throw new Error(result.error?.message ?? "Could not load HTML templates.");
    const nextTemplates = result.templates ?? [];
    setTemplates(nextTemplates);
    setSelectedDetails((current) => {
      if (!current) return current;
      const summary = nextTemplates.find((template) => template.id === current.id);
      return summary ? { ...current, ...summary } : current;
    });
  }, [statusFilter]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(timeout);
  }, [search]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void loadTemplates()
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Could not load HTML templates.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [loadTemplates]);

  const categories = useMemo(
    () => [...new Set(templates.map((template) => template.category))].sort((a, b) => a.localeCompare(b)),
    [templates]
  );
  const visibleTemplates = useMemo(() => {
    const term = debouncedSearch.toLocaleLowerCase();
    return templates.filter((template) => {
      if (categoryFilter !== "ALL" && template.category !== categoryFilter) return false;
      if (!term) return true;
      return [
        template.name,
        template.description,
        template.category,
        ...template.tags
      ].some((value) => value?.toLocaleLowerCase().includes(term));
    });
  }, [categoryFilter, debouncedSearch, templates]);
  const previewDocument = useMemo(() => {
    const resolved = renderTemplateVariables(htmlContent, sampleData);
    const safeHtml = DOMPurify.sanitize(resolved, {
      FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "base", "meta", "link"],
      FORBID_ATTR: ["srcdoc", "href", "target", "action", "formaction"],
      ALLOW_DATA_ATTR: false
    });
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'"></head><body>${safeHtml}</body></html>`;
  }, [htmlContent, sampleData, previewVersion]);

  function startNewTemplate() {
    setSelectedTemplateId(null);
    setSelectedDetails(null);
    setName("");
    setDescription("");
    setCategory("General");
    setTagsText("");
    setHtmlContent(STARTER_HTML);
    setSourceFileName(null);
    setSourceFileSize(null);
    setCreationMethod("manual");
    setPasteBuffer("");
    setError(null);
    setNotice(null);
  }

  async function editTemplate(templateId: string) {
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/html-templates/${templateId}`);
      const result = await responseJson<{ template?: HtmlTemplate }>(response);
      if (!response.ok || !result.template) throw new Error(result.error?.message ?? "Could not open this HTML template.");
      const template = result.template;
      setSelectedTemplateId(template.id);
      setSelectedDetails(template);
      setName(template.name);
      setDescription(template.description ?? "");
      setCategory(template.category);
      setTagsText(template.tags.join(", "));
      setHtmlContent(template.htmlContent ?? "");
      setSourceFileName(template.sourceFileName);
      setSourceFileSize(template.htmlContent ? new TextEncoder().encode(template.htmlContent).byteLength : null);
      setCreationMethod("manual");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not open this HTML template.");
    }
  }

  async function readHtmlFile(file: File) {
    const validationMessage = getHtmlFileValidationMessage(file.name, file.size);
    if (validationMessage) {
      setError(validationMessage);
      return;
    }
    try {
      const content = await file.text();
      if (new TextEncoder().encode(content).byteLength > HTML_TEMPLATE_MAX_BYTES) {
        setError("The decoded HTML content is larger than 128 KiB.");
        return;
      }
      setHtmlContent(content);
      setSourceFileName(file.name);
      setSourceFileSize(file.size);
      if (!name.trim()) setName(file.name.replace(/\.(?:html|htm)$/i, ""));
      setNotice(`${file.name} loaded (${formatBytes(file.size)}). Review and edit the HTML before saving.`);
      setError(null);
    } catch (readError) {
      setError(readError instanceof Error ? `Could not read the selected file: ${readError.message}` : "Could not read the selected file.");
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    if (file) void readHtmlFile(file);
    event.currentTarget.value = "";
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void readHtmlFile(file);
  }

  function loadPastedHtml() {
    if (!pasteBuffer.trim()) {
      setError("Paste HTML code before loading it into the editor.");
      return;
    }
    const size = new TextEncoder().encode(pasteBuffer).byteLength;
    if (size > HTML_TEMPLATE_MAX_BYTES) {
      setError("Pasted HTML must be 128 KiB or smaller.");
      return;
    }
    setHtmlContent(pasteBuffer);
    setSourceFileName(null);
    setSourceFileSize(size);
    setNotice("Pasted HTML loaded into the editor. Review it before saving.");
    setError(null);
  }

  async function formatHtml() {
    try {
      const [prettier, prettierHtmlPlugin] = await Promise.all([
        import("prettier/standalone"),
        import("prettier/plugins/html")
      ]);
      const formatted = await prettier.format(htmlContent, {
        parser: "html",
        plugins: [prettierHtmlPlugin],
        tabWidth: 2
      });
      setHtmlContent(formatted);
      setNotice("HTML formatted.");
      setError(null);
    } catch (formatError) {
      setError(formatError instanceof Error ? `Could not format HTML: ${formatError.message}` : "Could not format HTML.");
    }
  }

  async function copyHtml() {
    try {
      await navigator.clipboard.writeText(htmlContent);
      setNotice("HTML copied to the clipboard.");
      setError(null);
    } catch (copyError) {
      setError(copyError instanceof Error ? `Clipboard access failed: ${copyError.message}` : "Clipboard access failed.");
    }
  }

  function insertVariable(token: string) {
    const editor = editorRef.current;
    if (!editor) return;
    const { from, to } = editor.state.selection.main;
    editor.dispatch({
      changes: { from, to, insert: token },
      selection: { anchor: from + token.length }
    });
    editor.focus();
  }

  function validateHtml() {
    const editor = editorRef.current;
    if (!editor) return;
    let firstErrorLine: number | null = null;
    syntaxTree(editor.state).iterate({
      enter(node) {
        if (firstErrorLine === null && node.type.isError) {
          firstErrorLine = editor.state.doc.lineAt(node.from).number;
        }
      }
    });
    if (firstErrorLine !== null) {
      setError(`HTML syntax issue near line ${firstErrorLine}. Check the tag name, closing tag, or attribute quotes.`);
      setNotice(null);
      return;
    }
    setNotice("No HTML parser errors detected. Active content is removed when the template is saved and previewed.");
    setError(null);
  }

  async function saveTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const body = {
        name,
        description: description.trim() || null,
        category,
        tags: [...new Set(tagsText.split(",").map((tag) => tag.trim()).filter(Boolean))],
        htmlContent,
        sourceFileName
      };
      const response = await fetch(
        `/api/admin/html-templates${selectedTemplateId ? `/${selectedTemplateId}` : ""}`,
        {
          method: selectedTemplateId ? "PATCH" : "POST",
          headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
          body: JSON.stringify(body)
        }
      );
      const result = await responseJson<{ template?: HtmlTemplate }>(response);
      if (!response.ok || !result.template) throw new Error(result.error?.message ?? "Could not save HTML template.");
      const saved = result.template;
      setSelectedTemplateId(saved.id);
      setSelectedDetails(saved);
      setHtmlContent(saved.htmlContent ?? htmlContent);
      setSourceFileName(saved.sourceFileName);
      setNotice("HTML template saved. Unsafe scripts, embeds, and event handlers are removed.");
      await loadTemplates();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save HTML template.");
    } finally {
      setSaving(false);
    }
  }

  async function duplicateTemplate(template: HtmlTemplate) {
    setError(null);
    setNotice(null);
    try {
      const detailResponse = await fetch(`/api/admin/html-templates/${template.id}`);
      const detail = await responseJson<{ template?: HtmlTemplate }>(detailResponse);
      if (!detailResponse.ok || !detail.template) throw new Error(detail.error?.message ?? "Could not load the template to duplicate.");
      const response = await fetch("/api/admin/html-templates", {
        method: "POST",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({
          name: `${template.name} copy`,
          description: detail.template.description,
          category: detail.template.category,
          tags: detail.template.tags,
          htmlContent: detail.template.htmlContent,
          sourceFileName: detail.template.sourceFileName
        })
      });
      const result = await responseJson<{ template?: HtmlTemplate }>(response);
      if (!response.ok || !result.template) throw new Error(result.error?.message ?? "Could not duplicate HTML template.");
      await loadTemplates();
      await editTemplate(result.template.id);
      setNotice("HTML template duplicated.");
    } catch (duplicateError) {
      setError(duplicateError instanceof Error ? duplicateError.message : "Could not duplicate HTML template.");
    }
  }

  async function setTemplateStatus(template: HtmlTemplate) {
    const nextStatus = template.status === "ACTIVE" ? "ARCHIVED" : "ACTIVE";
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/html-templates/${template.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-csrf-token": csrfToken },
        body: JSON.stringify({ status: nextStatus })
      });
      const result = await responseJson<{ template?: HtmlTemplate }>(response);
      if (!response.ok) throw new Error(result.error?.message ?? "Could not update template status.");
      if (selectedTemplateId === template.id && nextStatus === "ARCHIVED") startNewTemplate();
      setNotice(nextStatus === "ARCHIVED" ? "HTML template archived." : "HTML template restored.");
      await loadTemplates();
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : "Could not update template status.");
    }
  }

  async function deleteTemplate(template: HtmlTemplate) {
    if (!window.confirm(`Permanently delete "${template.name}"?`)) return;
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/html-templates/${template.id}`, {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken }
      });
      if (!response.ok) {
        const result = await responseJson<unknown>(response);
        throw new Error(result.error?.message ?? "Could not delete HTML template.");
      }
      if (selectedTemplateId === template.id) startNewTemplate();
      setNotice("HTML template deleted.");
      await loadTemplates();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete HTML template.");
    }
  }

  function downloadHtml() {
    const safeHtml = DOMPurify.sanitize(htmlContent, {
      FORBID_TAGS: ["script", "iframe", "object", "embed", "form", "base", "meta", "link"],
      FORBID_ATTR: ["srcdoc"],
      ALLOW_DATA_ATTR: false
    });
    const blob = new Blob([safeHtml], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${name.trim() || "html-template"}.html`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  }

  async function pasteFromClipboard() {
    try {
      setPasteBuffer(await navigator.clipboard.readText());
      setError(null);
    } catch (pasteError) {
      setError(pasteError instanceof Error ? `Clipboard access failed: ${pasteError.message}` : "Clipboard access failed.");
    }
  }

  function renderPreview(fullscreen = false) {
    return (
      <div className={`html-studio-preview-frame${previewSize === "mobile" ? " mobile" : ""}${fullscreen ? " fullscreen" : ""}`}>
        <iframe
          key={previewVersion}
          title="Sanitized HTML template preview"
          sandbox=""
          srcDoc={previewDocument}
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }

  return (
    <section className="html-studio">
      <header className="html-studio-heading">
        <div>
          <p className="admin-eyebrow">MESSAGE DESIGN</p>
          <h2>HTML Template Studio</h2>
          <p>Create, edit, preview, and organize reusable HTML templates. These are separate from company quick replies and Meta-approved templates.</p>
        </div>
        <button className="admin-primary-button" type="button" onClick={startNewTemplate}><Plus size={16} />New HTML Template</button>
      </header>

      <div className="html-studio-alerts" aria-live="polite">
        {error && <p className="html-studio-alert error" role="alert">{error}<button type="button" aria-label="Dismiss error" onClick={() => setError(null)}><X size={15} /></button></p>}
        {notice && <p className="html-studio-alert success" role="status">{notice}<button type="button" aria-label="Dismiss message" onClick={() => setNotice(null)}><X size={15} /></button></p>}
      </div>

      <form className="html-studio-editor-panel admin-panel" onSubmit={(event) => void saveTemplate(event)}>
        <div className="html-studio-form-heading">
          <div className="html-studio-form-title">
            <span className="html-studio-icon"><FileCode2 size={19} /></span>
            <div>
              <h3>{selectedTemplateId ? "Edit HTML template" : "Create HTML template"}</h3>
              <p>{selectedTemplateId ? "Update template details, content, and preview." : "Choose how to start, then edit the HTML before saving."}</p>
            </div>
          </div>
          {selectedTemplateId && <span className="html-studio-type-pill"><Code2 size={13} />HTML Template</span>}
        </div>

        <div className="html-studio-metadata">
          <label>
            Template name <span aria-hidden="true">*</span>
            <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required placeholder="e.g. Appointment reminder" />
          </label>
          <label>
            Description
            <input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} placeholder="What is this template for?" />
          </label>
          <label>
            Category
            <input value={category} onChange={(event) => setCategory(event.target.value)} maxLength={60} required placeholder="General" />
          </label>
          <label>
            Tags <span className="html-studio-label-hint">comma separated</span>
            <input value={tagsText} onChange={(event) => setTagsText(event.target.value)} placeholder="welcome, onboarding" />
          </label>
        </div>

        <div className="html-studio-creation-tabs" role="tablist" aria-label="HTML template creation method">
          <button type="button" role="tab" aria-selected={creationMethod === "manual"} className={creationMethod === "manual" ? "active" : ""} onClick={() => setCreationMethod("manual")}><Code2 size={15} />Manual creation</button>
          <button type="button" role="tab" aria-selected={creationMethod === "upload"} className={creationMethod === "upload" ? "active" : ""} onClick={() => setCreationMethod("upload")}><FileUp size={15} />Upload HTML file</button>
          <button type="button" role="tab" aria-selected={creationMethod === "paste"} className={creationMethod === "paste" ? "active" : ""} onClick={() => setCreationMethod("paste")}><Upload size={15} />Paste HTML code</button>
        </div>

        {creationMethod === "upload" && (
          <div
            className={`html-studio-dropzone${dragging ? " dragging" : ""}`}
            onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
          >
            <input ref={fileInputRef} type="file" accept=".html,.htm,text/html" hidden onChange={handleFileChange} />
            <span className="html-studio-drop-icon"><FileUp size={21} /></span>
            <strong>Drop an HTML file here</strong>
            <span>or choose a file from your device · .html or .htm · up to 128 KiB</span>
            <button type="button" className="admin-secondary-button" onClick={() => fileInputRef.current?.click()}><Upload size={14} />Browse files</button>
            {sourceFileName && <small><Check size={14} />{sourceFileName} <span>({formatBytes(sourceFileSize ?? new Blob([htmlContent]).size)})</span></small>}
          </div>
        )}

        {creationMethod === "paste" && (
          <div className="html-studio-paste-panel">
            <div className="html-studio-paste-heading"><strong>Paste your HTML source</strong><button type="button" className="html-studio-text-button" onClick={() => void pasteFromClipboard()}>Paste from clipboard</button></div>
            <textarea value={pasteBuffer} onChange={(event) => setPasteBuffer(event.target.value)} rows={5} maxLength={HTML_TEMPLATE_MAX_BYTES} placeholder="<!doctype html>&#10;<html>...</html>" aria-label="HTML code to paste" />
            <div><span>{new TextEncoder().encode(pasteBuffer).byteLength.toLocaleString()} / 131,072 bytes</span><button type="button" className="admin-secondary-button" onClick={loadPastedHtml}>Load into editor</button></div>
          </div>
        )}

        <div className="html-studio-workbench">
          <section className="html-studio-code-panel">
            <div className="html-studio-toolbar">
              <div><strong>HTML source</strong><span>{formatBytes(new Blob([htmlContent]).size)}</span></div>
              <div className="html-studio-toolbar-actions">
                <label className="html-studio-variable-select">
                  Insert variable
                  <select value="" onChange={(event) => { if (event.target.value) insertVariable(event.target.value); }}>
                    <option value="">Choose…</option>
                    {TEMPLATE_VARIABLES.map(({ token, label }) => <option value={token} key={token}>{label}</option>)}
                  </select>
                </label>
                <button type="button" title="Format HTML" onClick={() => void formatHtml()}>Format</button>
                <button type="button" title="Validate HTML" onClick={validateHtml}>Validate</button>
                <button type="button" title="Copy HTML" onClick={() => void copyHtml()}><Copy size={14} /></button>
                <button type="button" title="Clear editor" onClick={() => { setHtmlContent(""); setSourceFileName(null); setSourceFileSize(null); }}><Trash2 size={14} /></button>
              </div>
            </div>
            <Suspense fallback={<p className="html-studio-library-empty">Loading HTML editor…</p>}>
              <HtmlSourceEditor
                value={htmlContent}
                onChange={setHtmlContent}
                onCreateEditor={(editor) => { editorRef.current = editor; }}
              />
            </Suspense>
            <p className="html-studio-editor-hint">Syntax highlighting · line numbers · Ctrl/Cmd+F to search · use the editor's native copy and paste shortcuts.</p>
          </section>

          <section className="html-studio-preview-panel">
            <div className="html-studio-preview-heading">
              <div><Eye size={16} /><strong>Live preview</strong></div>
              <div className="html-studio-preview-actions">
                <button type="button" title="Desktop preview" aria-label="Desktop preview" className={previewSize === "desktop" ? "active" : ""} onClick={() => setPreviewSize("desktop")}><Monitor size={15} /></button>
                <button type="button" title="Mobile preview" aria-label="Mobile preview" className={previewSize === "mobile" ? "active" : ""} onClick={() => setPreviewSize("mobile")}><Smartphone size={15} /></button>
                <button type="button" title="Refresh preview" aria-label="Refresh preview" onClick={() => setPreviewVersion((version) => version + 1)}><RefreshCw size={15} /></button>
                <button type="button" title="Full-screen preview" aria-label="Full-screen preview" onClick={() => setFullScreen(true)}><Maximize2 size={15} /></button>
              </div>
            </div>
            <div className="html-studio-preview-canvas">{renderPreview()}</div>
            <div className="html-studio-sample-data">
              <div><strong>Sample data</strong><span>Preview only</span></div>
              {TEMPLATE_VARIABLES.map(({ token, label }) => (
                <label key={token}>
                  <span>{label}</span>
                  <input value={sampleData[token]} onChange={(event) => setSampleData((current) => ({ ...current, [token]: event.target.value }))} />
                </label>
              ))}
            </div>
            <div className="html-studio-preview-footnote"><Check size={13} />Sandboxed preview · scripts and external resources are blocked</div>
          </section>
        </div>

        {selectedTemplateId && (
          <div className="html-studio-details">
            <span>Type: HTML Template</span>
            <span>Created by: {selectedDetails?.createdBy?.displayName || selectedDetails?.createdBy?.email || user.email}</span>
            {selectedDetails && <span>Created: {dateLabel(selectedDetails.createdAt)}</span>}
            <span>Updated: {selectedDetails ? dateLabel(selectedDetails.updatedAt) : "after save"}</span>
            {sourceFileName && <span>Source: {sourceFileName}</span>}
          </div>
        )}

        <div className="html-studio-form-actions">
          <button type="button" className="admin-secondary-button" onClick={downloadHtml}><Download size={14} />Download HTML</button>
          <span>Maximum source size: 128 KiB</span>
          <button type="submit" className="admin-primary-button" disabled={saving || !name.trim() || !htmlContent.trim()}><Check size={15} />{saving ? "Saving…" : selectedTemplateId ? "Save changes" : "Create HTML template"}</button>
        </div>
      </form>

      <section className="html-studio-library admin-panel">
        <div className="html-studio-library-heading">
          <div><h3>Template library</h3><p>Manage HTML templates saved for your company. They are never inserted as chat quick replies.</p></div>
          <span className="admin-count-badge">{visibleTemplates.length}</span>
        </div>
        <div className="html-studio-filters">
          <label className="html-studio-search"><Search size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search templates, descriptions, or tags" /></label>
          <label><Tag size={15} /><select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="ALL">All categories</option>{categories.map((value) => <option value={value} key={value}>{value}</option>)}</select></label>
          <label><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as "ACTIVE" | "ARCHIVED" | "ALL")}><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option><option value="ALL">All statuses</option></select></label>
        </div>
        {loading
          ? <p className="html-studio-library-empty">Loading HTML templates…</p>
          : visibleTemplates.length === 0
            ? <p className="html-studio-library-empty">{search || categoryFilter !== "ALL" ? "No templates match these filters." : "No HTML templates yet. Create one above to get started."}</p>
            : <div className="html-studio-template-list">
                {visibleTemplates.map((template) => (
                  <article className={`html-studio-template-card${selectedTemplateId === template.id ? " selected" : ""}`} key={template.id}>
                    <div className="html-studio-template-main">
                      <span className="html-studio-template-icon"><FileCode2 size={18} /></span>
                      <div>
                        <div className="html-studio-template-title"><strong>{template.name}</strong><span className={`html-studio-status ${template.status.toLowerCase()}`}>{template.status.toLowerCase()}</span></div>
                        <p>{template.description || "No description"} · {template.category}</p>
                        <div className="html-studio-template-meta">
                          <span>Updated {dateLabel(template.updatedAt)}</span>
                          {template.sourceFileName && <span>{template.sourceFileName}</span>}
                          {template.tags.map((tag) => <span className="html-studio-tag" key={tag}>{tag}</span>)}
                        </div>
                      </div>
                    </div>
                    <div className="html-studio-template-actions">
                      <button type="button" className="admin-secondary-button" onClick={() => void editTemplate(template.id)}>Edit</button>
                      <button type="button" aria-label={`Duplicate ${template.name}`} title="Duplicate" onClick={() => void duplicateTemplate(template)}><Copy size={15} /></button>
                      <button type="button" aria-label={`${template.status === "ACTIVE" ? "Archive" : "Restore"} ${template.name}`} title={template.status === "ACTIVE" ? "Archive" : "Restore"} onClick={() => void setTemplateStatus(template)}><Archive size={15} /></button>
                      <button type="button" className="danger" aria-label={`Delete ${template.name}`} title="Delete" onClick={() => void deleteTemplate(template)}><Trash2 size={15} /></button>
                    </div>
                  </article>
                ))}
              </div>}
      </section>

      {fullScreen && (
        <div className="html-studio-fullscreen" role="dialog" aria-modal="true" aria-label="Full-screen HTML preview">
          <div className="html-studio-fullscreen-toolbar">
            <div><Eye size={17} /><strong>{name || "HTML template preview"}</strong></div>
            <div>
              <button type="button" aria-label="Desktop preview" className={previewSize === "desktop" ? "active" : ""} onClick={() => setPreviewSize("desktop")}><Monitor size={16} /></button>
              <button type="button" aria-label="Mobile preview" className={previewSize === "mobile" ? "active" : ""} onClick={() => setPreviewSize("mobile")}><Smartphone size={16} /></button>
              <button type="button" aria-label="Close full-screen preview" onClick={() => setFullScreen(false)}><Minimize2 size={16} /></button>
            </div>
          </div>
          {renderPreview(true)}
        </div>
      )}
    </section>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KiB`;
}
