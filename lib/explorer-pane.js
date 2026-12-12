const { AnimationFrame, CompositeDisposable, Disposable, Emitter } = require("lumine");
const Explorer = require("./explorer");
const { explorerStore } = require("./explorer-store");

const EXPLORER_URI = "lumine://jupyter-explorer";

class ExplorerPane {
  constructor() {
    this.emitter = new Emitter();
    this.destroyed = false;
    this.element = document.createElement("div");
    this.element.classList.add("jupyter-explorer");
    this.element.tabIndex = -1;
    this.element.setAttribute("data-scrollbar-kind", "panel");

    this.component = new Explorer({ store: explorerStore });
    this.element.appendChild(this.component.element);

    this.focusFrame = new AnimationFrame();
    this.element.addEventListener("focus", this.redirectFocus);
    // Remember the last element focused inside the pane, so re-focusing it
    // (e.g. window:focus-pane-right) restores where the user was instead of
    // always jumping back to the expression editor.
    this.element.addEventListener("focusin", this.rememberFocus);
    this.disposer = new CompositeDisposable(
      new Disposable(() => explorerStore.reset()),
      this.focusFrame,
      new Disposable(() => {
        this.element.removeEventListener("focus", this.redirectFocus);
        this.element.removeEventListener("focusin", this.rememberFocus);
      }),
      new Disposable(() => this.component.destroy()),
      new Disposable(() => this.element.remove()),
      new Disposable(() => this.emitter.emit("did-destroy")),
      this.emitter,
    );
  }

  getTitle = () => "Explorer";
  getIconName = () => "graph";
  getURI = () => EXPLORER_URI;
  getDefaultLocation = () => "center";
  getAllowedLocations = () => ["center"];
  canCopy = () => false;
  getSingletonKey = () => "jupyter-explorer:main";
  isDestroyed = () => this.destroyed;

  // The data on screen came from one particular kernel, not necessarily the
  // last focused editor's, so `jupyter-repl` asks this pane which one it shows.
  getJupyterKernel() {
    return explorerStore.kernel || null;
  }

  onDidChangeJupyterKernel(callback) {
    return explorerStore.onDidUpdate(callback);
  }

  rememberFocus = (event) => {
    const target = event.target;
    if (target && target !== this.element && this.element.contains(target)) {
      this._lastFocused = target;
    }
  };

  // The element to focus on the first focus, before the user has interacted.
  getDefaultFocusTarget() {
    return (
      this.element.querySelector("lumine-text-editor.explorer-expression") ||
      this.element.querySelector(".explorer-grid-view:not(.is-hidden) .explorer-canvas-wrap") ||
      this.element.querySelector(".explorer-grid-view:not(.is-hidden) .explorer-scalar") ||
      this.element.querySelector(".explorer-table-wrapper") ||
      this.element.querySelector(".explorer-plot") ||
      this.element.querySelector(".explorer-body") ||
      this.element
    );
  }

  // Prefer the last focused inner element, if it is still there and visible, so
  // the pane restores where the user was; otherwise fall back to the default.
  getFocusTarget() {
    const last = this._lastFocused;
    if (last && this.element.contains(last) && last.offsetParent !== null) {
      return last;
    }
    return this.getDefaultFocusTarget();
  }

  didAttachToWindow() {
    if (this.focusFrame.pending) this.redirectFocus();
    this.component.cancelDrillFocus();
  }

  redirectFocus = () => {
    const document = this.element.ownerDocument;
    if (document.activeElement !== this.element) return this.focusFrame.cancel();
    this.focusFrame.schedule(document.defaultView, () => {
      // Re-resolve the target after any render or provider replacement.
      if (
        this.element.ownerDocument === document &&
        document.activeElement === this.element &&
        document.hasFocus()
      )
        this.focus();
    });
  };

  focus = () => {
    this.getFocusTarget().focus?.({ preventScroll: true });
  };

  // Explicitly focus the expression editor. The explore command uses this, so
  // running it always lands ready to type, even if the grid had the focus.
  focusExpression = () => {
    const editor = this.element.querySelector("lumine-text-editor.explorer-expression");
    (editor || this.getDefaultFocusTarget())?.focus?.({ preventScroll: true });
  };

  // The data in the grid belongs to a live kernel and cannot survive a window
  // reload. Persist only the pane's presence so it comes back as an empty shell.
  serialize() {
    return { deserializer: "jupyter-explorer/ExplorerPane" };
  }

  /**
   * A pane only drops an item it is told about. Destroying the item directly —
   * which is what happens when the kernel service goes away — leaves the tab
   * behind without this.
   *
   * @param {Function} callback
   * @returns {Disposable}
   */
  onDidDestroy(callback) {
    return this.emitter.on("did-destroy", callback);
  }

  destroy() {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    this.disposer.dispose();
  }
}

module.exports = ExplorerPane;
module.exports.EXPLORER_URI = EXPLORER_URI;
