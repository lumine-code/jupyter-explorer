const { Disposable } = require("lumine");

// Which providers serve a watched editor: "workspace-center" matches the
// kernel-backed provider (and any provider without explicit labels), "default"
// matches the editor's own word provider.
const LABELS = ["default", "workspace-center"];

/**
 * Completion for the panel's expression editor. Optional — without the service
 * the field is still a real editor, it just offers no suggestions.
 *
 * The expression editor is built when the panel opens, which can be either side
 * of the service arriving, so an editor registered early is remembered and
 * wired up as soon as the service turns up.
 */
class AutocompleteWatchEditor {
  constructor() {
    this.edges = [];
    this.binding = null;
    // editor -> Disposable | null, where null marks one still waiting.
    this.editors = new Map();
  }

  consume(watchEditor) {
    const edges = this.edges;
    const edge = { watchEditor };
    edges.push(edge);
    const lease = new Disposable(() => {
      const index = edges.indexOf(edge);
      if (index >= 0) edges.splice(index, 1);
      if (this.edges === edges) this.select(edges.at(-1)?.watchEditor ?? null);
    });
    try {
      this.select(watchEditor);
    } catch (error) {
      try {
        lease.dispose();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Unable to connect explorer autocomplete", {
          cause: cleanupError,
        });
      }
      throw error;
    }
    return lease;
  }

  revoke() {
    this.edges = [];
    this.select(null);
  }

  select(watchEditor) {
    if ((this.binding?.watchEditor ?? null) === watchEditor) return;
    const binding = { watchEditor };
    this.binding = binding;
    for (const editor of [...this.editors.keys()]) {
      if (!this.editors.has(editor)) continue;
      const registration = this.editors.get(editor);
      this.editors.set(editor, null);
      registration?.dispose();
      if (this.binding !== binding) return;
      this.connect(editor);
    }
  }

  connect(editor) {
    const binding = this.binding;
    if (!binding?.watchEditor || this.editors.get(editor) !== null) return;
    const registration = binding.watchEditor(editor, LABELS);
    if (this.binding === binding && this.editors.get(editor) === null) {
      this.editors.set(editor, registration ?? null);
    } else {
      registration?.dispose();
    }
  }

  /**
   * Offer completions in this editor, now or as soon as the service arrives.
   * @param {TextEditor} editor
   */
  watchPanelEditor(editor) {
    if (!editor || this.editors.has(editor)) {
      return;
    }
    this.editors.set(editor, null);
    editor.onDidDestroy?.(() => this.forget(editor));
    this.connect(editor);
  }

  forget(editor) {
    const registration = this.editors.get(editor);
    this.editors.delete(editor);
    registration?.dispose();
  }
}

const autocompleteConsumer = new AutocompleteWatchEditor();

module.exports = { autocompleteConsumer, AutocompleteWatchEditor };
