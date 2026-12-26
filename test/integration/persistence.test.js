const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { recordRequest, settle } = require("../helpers/request-fixture");
const path = require("path");
const manifest = require("../../package.json");
let main = require("../../lib/main");
let explorerStore = require("../../lib/explorer-store").explorerStore;
let ExplorerPane = require("../../lib/explorer-pane");
const DESERIALIZER = "jupyter-explorer/ExplorerPane";
const STATE = {
  deserializer: DESERIALIZER,
};
function fakeKernel() {
  return {
    displayName: "Python 3",
    language: "python",
    grammar: {
      name: "Python",
      scopeName: "source.python",
    },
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
    getActiveKernel: () => kernel,
    onDidRemoveKernel: () => ({
      dispose() {},
    }),
  };
}
describe("jupyter explorer pane persistence", () => {
  let loadedPackage = null;
  beforeEach(() => {
    main = require("../../lib/main");
    explorerStore = require("../../lib/explorer-store").explorerStore;
    ExplorerPane = require("../../lib/explorer-pane");
  });
  afterEach(async () => {
    if (loadedPackage && lumine.packages.isPackageActive(loadedPackage.name)) {
      await lumine.packages.deactivatePackage(loadedPackage.name);
    } else {
      main.deactivate();
    }
    if (loadedPackage && lumine.packages.isPackageLoaded(loadedPackage.name)) {
      await lumine.packages.unloadPackage(loadedPackage.name);
    }
    loadedPackage = null;
    explorerStore.reset();
  });
  it("declares the namespaced deserializer and serializes only its identity", async () => {
    assert.deepEqual(manifest.deserializers, {
      [DESERIALIZER]: "deserializeExplorerPane",
    });
    main.initialize();
    await settle();
    const restored = main.deserializeExplorerPane();
    assert.deepEqual(restored.serialize(), STATE);
  });
  it("round-trips through the manifest-registered proxy before activation", async () => {
    const source = new ExplorerPane();
    const state = source.serialize();
    source.destroy();
    await settle();
    loadedPackage = lumine.packages.loadPackage(path.resolve(__dirname, "../.."));
    const restored = lumine.deserializers.deserialize(state);
    assert.ok(restored);
    assert.deepEqual(restored.serialize(), state);
    assert.equal(lumine.deserializers.deserialize(restored.serialize()), restored);
    assert.equal(loadedPackage.mainInitialized, true);
    // The deserializer runs before the initial package batch. It may restore
    // the singleton from the facade, but the live activate hook waits for the
    // normal bootstrap to finish.
    assert.equal(loadedPackage.mainActivated, false);
    await settle();
  });
  it("keeps the restored singleton through activation and recreates it after close", async () => {
    main.initialize();
    await settle();
    const restored = main.deserializeExplorerPane();
    main.activate();
    await settle();
    const opened = await lumine.workspace.open(main.EXPLORER_URI, {
      searchAllPanes: true,
    });
    assert.equal(opened, restored);
    assert.equal(
      lumine.workspace.getPaneItems().filter((item) => item.getURI?.() === main.EXPLORER_URI)
        .length,
      1,
    );
    restored.destroy();
    await settle();
    const reopened = await lumine.workspace.open(main.EXPLORER_URI, {
      searchAllPanes: true,
    });
    assert.notEqual(reopened, restored);
  });
  it("connects a late kernel provider to the pane restored before activation", async () => {
    main.initialize();
    await settle();
    const restored = main.deserializeExplorerPane();
    main.activate();
    await settle();
    const kernel = fakeKernel();
    const service = main.consumeJupyterKernel(fakeProvider(kernel));
    const opened = await main.provideExplorer().explore(kernel, "frame");
    assert.equal(opened, restored);
    assert.equal(restored.getJupyterKernel(), kernel);
    service.dispose();
    await settle();
  });
});
