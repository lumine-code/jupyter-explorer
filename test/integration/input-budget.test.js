const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { TextBuffer } = require("lumine");
const etch = require("@lumine-code/etch");
function hugeSource() {
  let source = TextBuffer.createTextSnapshot("x".repeat(65536));
  while (source.length < 1024 * 1024 * 1024)
    source = source.replace(source.length, source.length, source);
  return source;
}
const Explorer = require("../../lib/explorer");
const { ExplorerStore } = require("../../lib/explorer-store");
describe("explorer expression input budget", () => {
  let store, view;
  beforeEach(() => {
    store = new ExplorerStore();
    view = new Explorer({ store });
  });
  afterEach(() => {
    view?.destroy();
    store.reset();
  });
  it("retains a beyond-string-limit draft through rerender and remount without reading text", (t) => {
    const source = hugeSource();
    const editor = view.refs.expression.editor;
    const read = t.mock.method(editor, "getText", () => {
      throw new Error("whole input read");
    });
    editor.setText(source);
    etch.updateSync(view);
    assert.ok(store.expressionError.includes("65,536"));
    assert.equal(store.expressionSource.length, source.length);
    assert.equal(editor.getBuffer().getLength(), source.length);
    const confirm = t.mock.method(store, "loadExpression", () => {});
    lumine.commands.dispatch(editor.element, "core:confirm");
    store.refresh();
    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(read.mock.callCount(), 0);
    read.mock.restore();
    view.destroy();
    view = new Explorer({ store });
    assert.equal(view.refs.expression.editor.getBuffer().getLength(), source.length);
    view.refs.expression.editor.setText("recovered");
    etch.updateSync(view);
    assert.equal(store.expression, "recovered");
    assert.equal(store.expressionError, null);
    assert.equal(view.element.querySelector(".input-budget-error").hidden, true);
  });
  it("cancels pending evaluation and blocks refresh of the old expression until recovery", (t) => {
    store.expression = "old";
    store.fetchController = new AbortController();
    store.loading = true;
    store.setExpression("x".repeat(65537));
    assert.equal(store.fetchController.signal.aborted, true);
    assert.equal(store.loading, false);
    const build = t.mock.method(store, "setError", () => {});
    store.refresh();
    assert.ok(
      ((calls, expected) => calls.some((call) => isDeepStrictEqual(call.arguments, expected)))(
        build.mock.calls,
        [store.expressionError],
      ),
    );
    assert.equal(store.setExpression("x".repeat(65536)), true);
    assert.equal(store.expression.length, 65536);
  });
});
