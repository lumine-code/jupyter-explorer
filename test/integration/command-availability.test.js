const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable } = require("lumine");
describe("explorer passive kernel availability", () => {
  it("reads the saved target through the passive kernel port without loading an explorer", (t) => {
    const main = require("../../lib/main");
    main.initialize();
    main.activate();
    const editor = lumine.workspace.buildTextEditor();
    const lookup = t.mock.fn();
    let state = null;
    const peek = t.mock.fn(() => state);
    const changed = t.mock.method(lumine.commands, "invalidateAvailability");
    let notify;
    const kernel = main.consumeJupyterKernel({
      peekKernelState: peek,
      getKernelForEditor: lookup,
      onDidRemoveKernel: () => new Disposable(),
      onDidChangeKernelState: (callback) => {
        notify = callback;
        return new Disposable();
      },
    });
    const context = main.consumeJupyterContext({ getExpressionAtCursor: lookup });
    const available = () => lumine.commands.canDispatch(editor.element, "jupyter-explorer:explore");
    try {
      assert.equal(available(), false);
      state = { language: "python", connectionState: "ready" };
      assert.equal(available(), true);
      assert.equal(peek.mock.calls.at(-1).arguments[0].editor, editor);
      assert.equal(lookup.mock.callCount(), 0);
      notify();
      assert.ok(changed.mock.callCount() > 0);
      state = { language: "python", connectionState: "unresponsive" };
      assert.equal(available(), false);
      state = { language: "julia" };
      assert.equal(available(), false);
      assert.equal(main.provideSearchAdapter().canReplaceItem({}), false);
    } finally {
      context.dispose();
      kernel.dispose();
      editor.destroy();
      main.deactivate();
    }
  });
  it("opens a data-file dialog for the saved window's kernel, without borrowing the main document", async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const main = require("../../lib/main");
    main.initialize();
    main.activate();
    const first = await lumine.workspace.open();
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const second = lumine.workspace.buildTextEditor();
    extra.getEditorContainer().getActivePane().activateItem(second, { activatePane: true });
    const targetKernel = { language: "python" };
    const lookup = t.mock.fn(() => targetKernel);
    const peek = t.mock.fn(({ item }) =>
      item === second ? { language: "python", connectionState: "ready" } : null,
    );
    const lease = main.consumeJupyterKernel({
      peekKernelState: peek,
      getKernelForItem: lookup,
      onDidRemoveKernel: () => new Disposable(),
    });
    const dialog = t.mock.method(
      extra,
      "showOpenDialog",
      (
        (value) => () =>
          Promise.resolve(value)
      )({ filePaths: [] }),
    );
    try {
      assert.equal(
        lumine.commands.canDispatch(second.getElement(), "jupyter-explorer:open-data-file"),
        true,
      );
      assert.equal(lookup.mock.callCount(), 0);
      await lumine.commands.dispatch(second.getElement(), "jupyter-explorer:open-data-file");
      assert.deepEqual(
        lookup.mock.calls.map((call) => call.arguments),
        [[second]],
      );
      assert.equal(dialog.mock.callCount(), 1);
      second.destroy();
      assert.equal(
        lumine.commands.canDispatch(extra.getElement(), "jupyter-explorer:open-data-file"),
        false,
      );
      assert.equal(first.isDestroyed(), false);
    } finally {
      lease.dispose();
      first.destroy();
      await lumine.workspace.discardEditorWindows();
      main.deactivate();
    }
  });
});
