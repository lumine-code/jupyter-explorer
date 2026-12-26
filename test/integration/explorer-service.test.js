const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { recordRequest, settle } = require("../helpers/request-fixture");
let main;
let explorerStore;

// The Variables panel lives in another package and hands a name over through
// `jupyter.explorer`. These pin the shape that seam depends on.

function fakeKernel(language = "python") {
  return {
    displayName: "Python 3",
    language,
    grammar: {
      name: "Python",
      scopeName: "source.python",
    },
    executed: [],
    request(specification) {
      return recordRequest(this, specification);
    },
    generation: 0,
    onDidChangeGeneration: () => ({
      dispose() {},
    }),
  };
}
function fakeProvider(kernel) {
  return {
    removed: [],
    getActiveKernel: () => kernel,
    getKernelForEditor: () => kernel,
    onDidRemoveKernel(callback) {
      this.removed.push(callback);
      return {
        dispose: () => {},
      };
    },
  };
}
describe("jupyter.explorer", () => {
  let kernel;
  beforeEach(async () => {
    main = require("../../lib/main");
    explorerStore = require("../../lib/explorer-store").explorerStore;
    main.activate();
    await settle();
    kernel = fakeKernel();
  });
  afterEach(async () => {
    main.deactivate();
    await settle();
    explorerStore.reset();
    for (const item of lumine.workspace.getPaneItems()) {
      if (item.getURI?.() === main.EXPLORER_URI) {
        item.destroy();
      }
    }
  });
  it("shows what a consumer hands over", async () => {
    const item = await main.provideExplorer().explore(kernel, "df.head()");
    assert.equal(explorerStore.kernel, kernel);
    assert.equal(explorerStore.expression, "df.head()");
    assert.equal(item.getURI(), main.EXPLORER_URI);
  });
  it("open picks up the cursor context the old command used to", async () => {
    main.consumeJupyterKernel(fakeProvider(kernel));
    main.consumeJupyterContext({
      getFocusedEditor: () => null,
      getExpressionAtCursor: () => "df.head()",
    });
    await settle();
    await lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "jupyter-explorer:open");
    assert.equal(explorerStore.kernel, kernel);
    assert.equal(explorerStore.expression, "df.head()");
  });
  it("open with no expression still binds the kernel, so the editor works", async () => {
    main.consumeJupyterKernel(fakeProvider(kernel));
    await settle();
    await lumine.commands.dispatch(lumine.views.getView(lumine.workspace), "jupyter-explorer:open");
    assert.equal(explorerStore.kernel, kernel);
    assert.equal(explorerStore.expression, "");
  });
  it("reports the kernel it is showing to whoever asks the pane item", async () => {
    const item = await main.provideExplorer().explore(kernel, "df");
    assert.equal(item.getJupyterKernel(), kernel);
  });
  it("empties itself when the kernel it was showing goes away", async () => {
    const provider = fakeProvider(kernel);
    main.consumeJupyterKernel(provider);
    await settle();
    await main.provideExplorer().explore(kernel, "df");
    assert.equal(explorerStore.kernel, kernel);
    provider.removed[0](kernel);
    await settle();
    assert.equal(explorerStore.kernel, null);
  });
  it("refuses a kernel that is not Python rather than running code on it", async (t) => {
    kernel = fakeKernel("julia");
    const editor = lumine.workspace.buildTextEditor();
    globalThis.attachToDOM(editor.element);
    main.consumeJupyterKernel(fakeProvider(kernel));
    await settle();
    t.mock.method(lumine.notifications, "addWarning", () => {});
    await settle();
    await lumine.commands.dispatch(editor.element, "jupyter-explorer:explore");
    assert.equal(lumine.commands.canDispatch(editor.element, "jupyter-explorer:explore"), false);
    assert.equal(lumine.notifications.addWarning.mock.callCount(), 0);
    assert.deepEqual(kernel.executed, []);
    editor.destroy();
  });
});
