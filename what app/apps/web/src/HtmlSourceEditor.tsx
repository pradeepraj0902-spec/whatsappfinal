import CodeMirror from "@uiw/react-codemirror";
import { html as htmlLanguage } from "@codemirror/lang-html";
import { EditorView } from "@codemirror/view";

type Props = {
  value: string;
  onChange: (value: string) => void;
  onCreateEditor: (editor: EditorView) => void;
};

export default function HtmlSourceEditor({ value, onChange, onCreateEditor }: Props) {
  return (
    <CodeMirror
      value={value}
      height="420px"
      theme="light"
      basicSetup={{ lineNumbers: true, foldGutter: true, highlightActiveLine: true, highlightSelectionMatches: true }}
      extensions={[htmlLanguage(), EditorView.lineWrapping]}
      onChange={onChange}
      onCreateEditor={onCreateEditor}
      aria-label="HTML source editor"
    />
  );
}
