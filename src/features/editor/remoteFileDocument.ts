import type { editor } from "monaco-editor";

// This object follows one open tab across view remounts and path changes.
// Only RemoteFileEditor imports Monaco at runtime.
export class RemoteFileDocument {
  readonly resourceId = crypto.randomUUID();
  model: editor.ITextModel | null = null;
  editor: editor.IStandaloneCodeEditor | null = null;
  savedContent: string;
  private savedVersion?: number;
  private pending?: { content: string; version: number };
  private comparison?: ReturnType<typeof setTimeout>;
  private dirty = false;

  constructor(content = "") {
    this.savedContent = content;
  }

  getOrCreateModel(create: (value: string) => editor.ITextModel) {
    if (!this.model) {
      this.model = create(this.savedContent);
      this.savedVersion = this.model.getAlternativeVersionId();
    }
    return this.model;
  }

  onEdit(notify: (dirty: boolean) => void) {
    const model = this.model;
    if (!model) return;
    clearTimeout(this.comparison);
    const version = model.getAlternativeVersionId();
    // Undoing to the old baseline during a write still requires close protection.
    const dirty = Boolean(this.pending) || version !== this.savedVersion;
    if (dirty !== this.dirty) {
      this.dirty = dirty;
      notify(dirty);
    }

    // Retyping the original text is not an undo. Compare only after a pause
    // when lengths match, never copy the entire buffer on each keystroke.
    if (dirty && !this.pending && model.getValueLength(undefined, true) === this.savedContent.length) {
      this.comparison = setTimeout(() => {
        if (model.getValue(undefined, true) === this.savedContent) {
          this.savedVersion = version;
          this.dirty = false;
          notify(false);
        }
      }, 300);
    }
  }

  beginSave(overwrite: boolean) {
    const model = this.model;
    if (!model || this.pending || (!this.dirty && !overwrite)) return;
    clearTimeout(this.comparison);
    const content = model.getValue(undefined, true);
    const version = model.getAlternativeVersionId();
    // A save shortcut can arrive before the deferred equality check runs.
    if (!overwrite && content === this.savedContent) {
      this.savedVersion = version;
      this.dirty = false;
      return null;
    }
    model.pushStackElement();
    this.pending = { content, version };
    return this.pending;
  }

  finishSave(success: boolean) {
    const snapshot = this.pending;
    this.pending = undefined;
    const model = this.model;
    if (!snapshot || !model) return;
    if (success) {
      this.savedContent = snapshot.content;
      this.savedVersion = snapshot.version;
    }
    const version = model.getAlternativeVersionId();
    this.dirty = version !== this.savedVersion && (
      model.getValueLength(undefined, true) !== this.savedContent.length ||
      model.getValue(undefined, true) !== this.savedContent
    );
    if (!this.dirty) this.savedVersion = version;
    return this.dirty;
  }

  dispose() {
    this.pending = undefined;
    clearTimeout(this.comparison);
    const { editor, model } = this;
    this.editor = null;
    this.model = null;
    if (!editor) {
      model?.dispose();
      return;
    }
    // Monaco 0.55 schedules word highlighting 50 ms after focus/cursor changes.
    // Disposing its Delayer while pending rejects an unobserved promise. The host
    // and input listeners are already detached, so let that task finish first.
    setTimeout(() => {
      editor.dispose();
      model?.dispose();
    }, 60);
  }
}
